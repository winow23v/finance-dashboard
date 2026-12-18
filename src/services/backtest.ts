import { alignBenchmark, backtestConfig, compareStrategies, curveInWon, koreanTaxSchedule, runBacktest, splitBacktest, taxScheduleFor, wonSummary,
  type BacktestInput, type BacktestOk, type Comparison, type SplitResult, type TaxEntry } from '../../vps-api/backtest-engine-provider.mjs'
import { discoveryConfig } from '../../vps-api/discovery-signals-provider.mjs'
import { benchmarkSeries } from './benchmarkHistory'
import { getJson } from './apiFinanceService'
import { historyCache, historyPath, parseHistory } from './fxRates'
import { readKrxStockHistory, readUsStockHistory } from './stockHistoryCache'
import { memberDataEpoch } from './memberTransport'
import { onMemberDataReset } from './requestCache'
import { usOwner } from './usOwnerData'

export { backtestConfig, defaultCapital, koreanTaxSchedule, normalizeParams, type BacktestInput, type BacktestOk, type BacktestResult, type BacktestTrade, type Comparison } from '../../vps-api/backtest-engine-provider.mjs'

export type BacktestMarket = 'KR' | 'US'
/** What the person chose for costs. A blank field is "not applied", never a guess. */
export type CostChoice = { feeBuy: number | null; feeSell: number | null; slipBuy: number | null; slipSell: number | null
  tax: { mode: 'auto' } | { mode: 'manual'; percent: number } | { mode: 'none' } }
export type RunRequest = { strategy: string; period: keyof typeof backtestConfig.periods; capital: number; costs: CostChoice
  stopLossPercent: number | null; takeProfitPercent: number | null; maxHoldDays: number | null; entryMode: 'new' | 'met'; exitOnRelease: boolean
  validationPercent: number | null; inWon: boolean }

export type BenchmarkView = { label: string; returnPercent: number; maxDrawdownPercent: number; curve: { date: string; equity: number }[]
  /** The index is a price index; a total-return adjusted stock is not on the same basis. */ basis: 'price' } | { reason: 'owner-only' | 'unavailable' | 'period' }
export type WonView = { status: 'ok'; summary: ReturnType<typeof wonSummary>; curve: { date: string; equity: number }[]; hold: { date: string; equity: number }[]
  benchmark: { returnPercent: number; maxDrawdownPercent: number; curve: { date: string; equity: number }[] } | null; source: string }
  | { status: 'unavailable'; reason: 'not-covered' | 'failed' }
/** What was and was not reflected in the figures; shown in the ⓘ. */
export type Assumptions = {
  basis: string
  tax: { kind: 'schedule' | 'manual' | 'none' | 'unknown-board'; board: string | null; source: string | null; status: 'none' | 'partial' | 'applied' }
  dividends: 'included-in-prices' | 'not-applied'
  split: 'cut-at-break' | 'adjusted-by-provider'
  currency: 'KRW' | 'USD'
  usFees: 'not-modelled'
}
type Ok = Extract<BacktestOutcome, { status: 'ok' }>
export type BacktestOutcome =
  | { status: 'unavailable'; reason: string; detail?: unknown }
  | { status: 'ok'; result: BacktestOk; comparison: Comparison; split: SplitResult | null; name: string; basis: string; assumptions: Assumptions
    benchmark: BenchmarkView; won: WonView | null; ms: number }

const unavailableText: Record<string, string> = {
  'insufficient-history': '일봉 이력이 부족해 분석할 수 없습니다.',
  'price-basis-break': '분할·병합 등으로 가격 기준이 끊겨 분석할 수 없습니다.',
  'invalid-bars': '일봉 데이터에 이상이 있어 분석할 수 없습니다.',
  'invalid-params': '설정 값이 올바르지 않습니다.',
  'incomplete-history': '일봉에 빠진 거래일이 있어 분석할 수 없습니다.',
  'not-found': '종목을 찾을 수 없거나 일봉이 수집되지 않았습니다.',
  'not-published': '아직 일봉이 수집되지 않았습니다.',
  collecting: '일봉을 수집하는 중입니다. 잠시 후 다시 시도해 주세요.',
  'rate-limited': '요청이 많아 잠시 후 다시 시도해 주세요.',
  'provider-error': '데이터 공급처 오류로 불러오지 못했습니다.',
  failed: '데이터를 불러오지 못했습니다.',
}
export const unavailableMessage = (reason: string) => unavailableText[reason] ?? unavailableText.failed

type Bars = { date: string; open: number; high: number; low: number; close: number; volume: number }[]
type Loaded = { name: string; bars: Bars; basis: string; board: string | null; kind: 'kr' | 'us-total-return' | 'us-split' } | { reason: string }
const toBars = (bars: readonly { tradingDate: string; open: number; high: number; low: number; close: number; volume: number }[]): Bars =>
  bars.map(({ tradingDate, open, high, low, close, volume }) => ({ date: tradingDate, open, high, low, close, volume }))

/** One stock's confirmed daily bars through the same readers, caches and owner/member sources as the analysis screens. */
async function loadBars(market: BacktestMarket, symbol: string): Promise<Loaded> {
  try {
    if (market === 'KR') {
      const data = await readKrxStockHistory(symbol)
      // The reader stops at the first missing day, so a halt or a recent listing shortens the history instead of leaving a hole:
      // say why it is short when it is too short to use.
      if (data.history.completeness !== 'complete') return { reason: 'incomplete-history' }
      return { name: data.name, bars: toBars(data.history.bars), basis: '수정 전 종가(분할·병합 미반영)', board: data.market, kind: 'kr' }
    }
    const data = await readUsStockHistory(symbol)
    if (data.status === 'unavailable') return { reason: data.reason }
    // Bars are read as consecutive sessions: a history with missing days would be skipped over, not refused by the engine.
    if (data.history.completeness !== 'complete') return { reason: 'incomplete-history' }
    const split = data.history.adjustment === 'split-adjusted'
    return { name: symbol, bars: toBars(data.history.bars), board: null, kind: split ? 'us-split' : 'us-total-return',
      basis: split ? '분할 수정 종가(토스, 소유자)' : '분할·배당 수정 종가(Yahoo)' }
  } catch (error) {
    const status = (error as { status?: number })?.status
    return { reason: status === 404 ? 'not-found' : status === 429 ? 'rate-limited' : 'failed' }
  }
}

/** The tax schedule the choice and the board give, with a note of where it comes from. */
function taxFor(market: BacktestMarket, board: string | null, choice: CostChoice['tax']): { schedule: TaxEntry[] | undefined; info: Assumptions['tax'] } {
  if (choice.mode === 'manual') return { schedule: [{ from: '0000-01-01', percent: choice.percent }], info: { kind: 'manual', board, source: null, status: 'applied' } }
  if (choice.mode === 'none' || market === 'US') return { schedule: undefined, info: { kind: 'none', board, source: null, status: 'none' } }
  const schedule = board ? taxScheduleFor(board) : null
  if (!schedule) return { schedule: undefined, info: { kind: 'unknown-board', board, source: null, status: 'none' } }
  return { schedule, info: { kind: 'schedule', board, source: koreanSource, status: 'applied' } }
}
const koreanSource = koreanTaxSchedule.source

/** USD/KRW reference rates; the same request and cache the exchange-rate screens use, so a repeat costs nothing. */
async function loadRates(): Promise<{ at: string; value: number }[] | null> {
  try {
    const path = historyPath('USD/KRW', '1Y')
    const data = await historyCache.load(JSON.stringify([memberDataEpoch(), path, 0]), () => getJson(path, false, undefined, 15_000).then(parseHistory))
    return data.points.map(point => ({ at: point.observationDate, value: point.rate }))
  } catch { return null }
}

/** A digest of every price in the series: a corrected bar or another provider gives another key, whatever the dates and length. */
function fingerprint(bars: Bars, basis: string) {
  let hash = 2166136261
  const mix = (text: string) => { for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0 }
  mix(basis)
  for (const bar of bars) mix(`${bar.date}|${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.volume};`)
  return hash.toString(36)
}

// Same stock, same settings, same data day and versions give the same result: kept for the session, so a repeated run costs nothing.
const runs = new Map<string, BacktestOutcome>()
onMemberDataReset(() => runs.clear())
const runLimit = 12

export async function runStockBacktest(market: BacktestMarket, symbol: string, request: RunRequest): Promise<BacktestOutcome> {
  const loaded = await loadBars(market, symbol)
  if ('reason' in loaded) return { status: 'unavailable', reason: loaded.reason }
  const last = loaded.bars.at(-1)
  const key = JSON.stringify([memberDataEpoch(), market === 'US' && usOwner(), market, symbol, request, last?.date, loaded.bars.length, fingerprint(loaded.bars, loaded.basis),
    backtestConfig.version, discoveryConfig.version])
  const hit = runs.get(key)
  if (hit) { runs.delete(key); runs.set(key, hit); return hit.status === 'ok' ? withWon(hit, market, request.inWon) : hit }
  const started = performance.now()
  const { costs } = request
  const { schedule, info } = taxFor(market, loaded.board, costs.tax)
  const input: BacktestInput = { market, strategy: request.strategy, period: request.period, capital: request.capital,
    feeBuyPercent: costs.feeBuy ?? 0, feeSellPercent: costs.feeSell ?? 0, slipBuyPercent: costs.slipBuy ?? 0, slipSellPercent: costs.slipSell ?? 0,
    ...(schedule && { taxSchedule: schedule }), stopLossPercent: request.stopLossPercent, takeProfitPercent: request.takeProfitPercent,
    maxHoldDays: request.maxHoldDays, entryMode: request.entryMode, exitOnRelease: request.exitOnRelease }
  const result = runBacktest(loaded.bars, input)
  if (result.status !== 'ok') return { status: 'unavailable', reason: result.reason, detail: result }
  const comparison = compareStrategies(loaded.bars, input)
  const split = request.validationPercent ? splitBacktest(loaded.bars, input, request.validationPercent) : null
  const ms = Math.round((performance.now() - started) * 10) / 10
  const index = await benchmarkSeries(market)
  let benchmark: BenchmarkView
  if ('reason' in index) benchmark = { reason: index.reason }
  else {
    const aligned = alignBenchmark(index.points, result)
    benchmark = aligned ? { label: index.label, basis: 'price', ...aligned } : { reason: 'period' }
  }
  const outcome: Ok = { status: 'ok', result, comparison, split, name: loaded.name, basis: loaded.basis, benchmark, won: null, ms,
    assumptions: { basis: loaded.basis, tax: info, currency: market === 'KR' ? 'KRW' : 'USD', usFees: 'not-modelled',
      dividends: loaded.kind === 'us-total-return' ? 'included-in-prices' : 'not-applied',
      split: loaded.kind === 'kr' ? 'cut-at-break' : 'adjusted-by-provider' } }
  runs.set(key, outcome)
  if (runs.size > runLimit) runs.delete(runs.keys().next().value!)
  return withWon(outcome, market, request.inWon)
}

/**
 * The won view of a cached run. It is worked out on every call and never stored: the rates have their own cache and lifetime, so a failed
 * or outdated rate read is retried by the next run instead of being kept with the result.
 */
async function withWon(outcome: Ok, market: BacktestMarket, inWon: boolean): Promise<Ok> {
  if (market !== 'US' || !inWon) return outcome
  const { result, benchmark } = outcome
  const rates = await loadRates()
  const strategyWon = rates && curveInWon(result.curve, rates)
  const holdWon = rates && curveInWon(result.hold, rates)
  let won: WonView
  if (!rates) won = { status: 'unavailable', reason: 'failed' }
  else if (!strategyWon || !holdWon) won = { status: 'unavailable', reason: 'not-covered' }
  else {
    const indexWon = 'reason' in benchmark ? null : curveInWon(benchmark.curve, rates)
    won = { status: 'ok', summary: wonSummary(strategyWon), curve: strategyWon, hold: holdWon, source: 'USD/KRW 일별 참고환율(유럽중앙은행 기준 교차환율, 스프레드 없음)',
      benchmark: indexWon ? { ...wonSummary(indexWon), curve: indexWon } : null }
  }
  return { ...outcome, won }
}
