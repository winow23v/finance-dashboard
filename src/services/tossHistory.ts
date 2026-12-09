import type { DailyOhlcvBar, MarketDailyHistory } from '../types/marketDataProvider'
import { exponentialAverage, macdSeriesFor, rsiSeries, simpleMovingAverage } from './technicalIndicators.ts'

// Provider-neutral adapter: Toss Open API candles -> MarketDailyHistory / intraday indicators.
// Adjusted and unadjusted series are never blended. Only the adjusted series feeds the indicator engine;
// the unadjusted series is used as evidence for price-basis changes and for checking volume adjustment.
export type TossCandle = { time: string; tradingDate?: string; open: number | null; high: number | null; low: number | null; close: number | null; volume: number | null; currency?: string | null }
export type TossCandleResponse = { symbol?: string; interval?: string; adjusted?: boolean; bars: TossCandle[]; complete?: boolean }

export type BasisChange = { tradingDate: string; factor: number; kind: 'split' | 'reverse-split' | 'cash-dividend-or-small-adjustment' }
export type TossHistoryResult = {
  history: MarketDailyHistory | null
  requested: number
  received: number
  shortfall: boolean
  gaps: { from: string; to: string; days: number }[]
  basisChanges: BasisChange[]
  volumeAdjustment: 'verified-split-adjusted' | 'unknown'
  notes: string[]
}

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toISOString().slice(0, 10) === value
const dayMs = 86_400_000
const maxCalendarGap = 10 // KR holiday clusters (Chuseok/Lunar New Year) stay below this; a longer gap is reported, not repaired.

// Trading dates are the provider's exchange-local dates. The UTC `time` of a KST-midnight bar is the previous day and
// must never be used as the date. Today's KR bar can still move until the after-market closes (20:00 KST), so it is
// left out until 20:05; this margin is this project's conservative rule, not a documented provider guarantee.
export function confirmedDailyBars<T extends { tradingDate?: string }>(bars: readonly T[], now = Date.now()): T[] {
  const local = new Date(now + 9 * 3_600_000).toISOString()
  const today = local.slice(0, 10), settled = local.slice(11, 16) >= '20:05'
  return bars.filter(bar => isDay(bar.tradingDate) && (bar.tradingDate < today || bar.tradingDate === today && settled))
    .sort((a, b) => a.tradingDate!.localeCompare(b.tradingDate!))
}

function clean(response: TossCandleResponse | null | undefined) {
  const byDate = new Map<string, DailyOhlcvBar>()
  let rejected = 0
  for (const bar of response?.bars ?? []) {
    const { open, high, low, close, volume } = bar
    const date = bar.tradingDate
    if (!isDay(date) || [open, high, low, close].some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
        !Number.isSafeInteger(volume) || (volume as number) < 0) { rejected++; continue }
    byDate.set(date, { tradingDate: date, open: open!, high: high!, low: low!, close: close!, volume: volume! })
  }
  return { bars: [...byDate.values()].sort((a, b) => a.tradingDate.localeCompare(b.tradingDate)), rejected }
}

export function buildTossHistory(adjustedResponse: TossCandleResponse | null | undefined, rawResponse: TossCandleResponse | null | undefined,
  { currency = 'KRW', timeZone = 'Asia/Seoul', requested = 800, now = Date.now() }: { currency?: 'KRW' | 'USD'; timeZone?: string; requested?: number; now?: number } = {}): TossHistoryResult {
  const notes: string[] = []
  const settled = (response: TossCandleResponse | null | undefined) => response && timeZone === 'Asia/Seoul'
    ? { ...response, bars: [...confirmedDailyBars(response.bars ?? [], now), ...(response.bars ?? []).filter(bar => !isDay(bar.tradingDate))] } : response
  const adjusted = clean(settled(adjustedResponse))
  const raw = clean(settled(rawResponse))
  if (adjustedResponse?.adjusted === false) notes.push('adjusted-flag-mismatch')
  if (rawResponse && rawResponse.adjusted === true) notes.push('raw-flag-mismatch')
  if (adjusted.rejected) notes.push(`rejected-bars:${adjusted.rejected}`)
  const base: TossHistoryResult = { history: null, requested, received: adjusted.bars.length, shortfall: adjusted.bars.length < requested,
    gaps: [], basisChanges: [], volumeAdjustment: 'unknown', notes }
  if (adjusted.bars.length < 2 || notes.includes('adjusted-flag-mismatch')) return { ...base, notes: [...notes, 'insufficient-bars'] }

  const gaps: TossHistoryResult['gaps'] = []
  for (let i = 1; i < adjusted.bars.length; i++) {
    const days = (Date.parse(adjusted.bars[i].tradingDate) - Date.parse(adjusted.bars[i - 1].tradingDate)) / dayMs
    if (days > maxCalendarGap) gaps.push({ from: adjusted.bars[i - 1].tradingDate, to: adjusted.bars[i].tradingDate, days })
  }

  const basisChanges: BasisChange[] = []
  let volumeAdjustment: TossHistoryResult['volumeAdjustment'] = 'unknown'
  let datesMatch = true
  if (raw.bars.length) {
    const rawByDate = new Map(raw.bars.map(bar => [bar.tradingDate, bar]))
    const overlap = adjusted.bars.filter(bar => rawByDate.has(bar.tradingDate))
    datesMatch = overlap.length === adjusted.bars.length && raw.bars.length === adjusted.bars.length
    if (!datesMatch) notes.push('adjusted-and-unadjusted-dates-differ')
    let previousRatio: number | null = null
    let volumeChecks = 0, volumeAgree = 0
    for (const bar of overlap) {
      const original = rawByDate.get(bar.tradingDate)!
      const ratio = bar.close / original.close
      if (previousRatio !== null && Math.abs(ratio / previousRatio - 1) > 0.005) {
        const factor = ratio / previousRatio // >1: older prices were divided by the factor (split)
        basisChanges.push({ tradingDate: bar.tradingDate, factor,
          kind: Math.abs(factor - 1) < 0.2 ? 'cash-dividend-or-small-adjustment' : factor > 1 ? 'split' : 'reverse-split' })
      }
      previousRatio = ratio
      if (Math.abs(ratio - 1) > 0.005 && original.volume > 0) {
        // Split adjustment scales volume inversely to price: adjusted volume ~ raw volume / ratio.
        volumeChecks++
        if (Math.abs(bar.volume * ratio / original.volume - 1) <= 0.02) volumeAgree++
      }
    }
    volumeAdjustment = volumeChecks === 0 ? 'verified-split-adjusted' : volumeAgree === volumeChecks ? 'verified-split-adjusted' : 'unknown'
    if (volumeChecks === 0) notes.push('volume-adjustment-not-observable-in-range')
    if (Math.abs((overlap.at(-1) ? overlap.at(-1)!.close / rawByDate.get(overlap.at(-1)!.tradingDate)!.close : 1) - 1) > 0.005) notes.push('latest-bars-differ-from-unadjusted')
  } else notes.push('unadjusted-series-not-supplied')

  const complete = datesMatch && gaps.length === 0
  const history: MarketDailyHistory = {
    currency, timeZone,
    // Toss documents adjusted=true as 수정주가. Dividend treatment is not documented, so the basis stays provider-declared, never "verified".
    adjustment: 'split-adjusted', adjustmentVerification: 'provider-declared',
    volumeAdjustment: volumeAdjustment === 'verified-split-adjusted' ? 'split-adjusted' : 'unknown',
    volumeAdjustmentVerification: volumeAdjustment === 'verified-split-adjusted' && raw.bars.length ? 'verified' : 'unknown',
    completeness: complete ? 'complete' : 'missing-observations', bars: adjusted.bars,
  }
  return { history, requested, received: adjusted.bars.length, shortfall: adjusted.bars.length < requested, gaps, basisChanges, volumeAdjustment, notes }
}

export type IntradayIndicators = {
  interval: string; observations: number; confirmedObservations: number; unconfirmedAt: string | null
  sma: Record<number, number | null>; ema: Record<number, number | null>
  rsi14: number | null; macd: { line: number | null; signal: number | null; histogram: number | null }
  obv: number | null; notes: string[]
}

// Intraday bars: the last bar is "unconfirmed" while its window has not ended. Indicators use confirmed bars only.
export function intradayIndicators(bars: readonly TossCandle[], minutes: number, now = Date.now()): IntradayIndicators {
  const notes: string[] = []
  const usable = bars.filter(bar => [bar.open, bar.high, bar.low, bar.close].every(value => typeof value === 'number' && Number.isFinite(value)) &&
    Number.isFinite(Date.parse(bar.time))).sort((a, b) => a.time.localeCompare(b.time))
  const last = usable.at(-1)
  const unconfirmed = last && Date.parse(last.time) + minutes * 60_000 > now ? last : null
  const confirmed = unconfirmed ? usable.slice(0, -1) : usable
  if (unconfirmed) notes.push('last-bar-unconfirmed-excluded')
  const closes = confirmed.map(bar => bar.close as number)
  const volumeKnown = confirmed.every(bar => Number.isFinite(bar.volume))
  const sma = Object.fromEntries([5, 20, 60, 120].map(period => [period, simpleMovingAverage(closes, period)]))
  const ema = Object.fromEntries([20, 50, 100, 200].map(period => [period, exponentialAverage(closes, period).at(-1) ?? null]))
  const rsi = rsiSeries(closes.slice(1).map((close, index) => close - closes[index])).at(-1) ?? null
  const macd = macdSeriesFor(closes)
  const line = macd.line.at(-1) ?? null, signal = macd.signal.at(-1) ?? null
  let obv: number | null = null
  if (volumeKnown && confirmed.length > 1) { obv = 0; for (let i = 1; i < confirmed.length; i++) obv += Math.sign(closes[i] - closes[i - 1]) * (confirmed[i].volume as number) }
  else if (!volumeKnown) notes.push('volume-missing')
  // Session boundaries are not adjusted for: overnight gaps enter RSI/MACD. State it rather than hide it.
  notes.push('session-gaps-included')
  return { interval: `${minutes}m`, observations: usable.length, confirmedObservations: confirmed.length, unconfirmedAt: unconfirmed?.time ?? null,
    sma, ema, rsi14: rsi, macd: { line, signal, histogram: line === null || signal === null ? null : line - signal }, obv, notes }
}
