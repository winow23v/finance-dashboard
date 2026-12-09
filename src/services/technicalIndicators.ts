import type { DailyOhlcvBar, MarketDailyHistory } from '../types/marketDataProvider'

import { regularDivergences, type DivergenceSettings } from './technicalPivots.ts'

export const smaWindows = [5, 20, 50, 60, 100, 120, 200, 365] as const
export const emaWindows = [20, 50, 100, 200] as const
const wilderPeriod = 14
// This heuristic needs at least a 1.05-fold share scale change (or its
// reciprocal). Smaller changes keep a warning without resetting price history.
const minimumHeuristicShareLogScale = Math.log(1.05)
const finite = (value: number) => Number.isFinite(value) ? value : null

export function ohlcvQuality(history: MarketDailyHistory) {
  const { bars } = history
  const issues = new Set<string>()
  if (!bars.length) issues.add('no-observations')
  if (history.completeness !== 'complete') issues.add('missing-sessions')
  const seen = new Set<string>()
  const discontinuities: string[] = []
  const unresolved: string[] = []
  const shareChanges: string[] = []
  const actions = history.corporateActions
  const first = bars[0]?.tradingDate
  const last = bars.at(-1)?.tradingDate
  // Ex-date must have a preceding observed bar to affect this calculation range.
  const events = actions?.events.filter(event => first && last && event.exDate > first && event.exDate <= last) ?? []
  const adjustmentVerified = history.adjustmentVerification === 'verified'
  const uncoveredActions = events.filter(event => !adjustmentVerified || (event.type === 'cash-dividend'
    ? history.adjustment !== 'total-return-adjusted'
    : event.type === 'capital-change' || !['split-adjusted', 'total-return-adjusted'].includes(history.adjustment)))
  for (const [index, bar] of bars.entries()) {
    const { tradingDate, open, high, low, close, volume } = bar
    const utc = new Date(tradingDate)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tradingDate) || !Number.isFinite(+utc)
      || utc.toISOString().slice(0, 10) !== tradingDate) issues.add('invalid-date')
    if (seen.has(tradingDate)) issues.add('duplicate-session')
    seen.add(tradingDate)
    const previous = bars[index - 1]
    if (previous && tradingDate < previous.tradingDate) issues.add('unsorted-sessions')
    if (![open, high, low, close].every(value => Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER)
      || !(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close))) issues.add('invalid-prices')
    if (volume == null) issues.add('missing-volume')
    else if (!Number.isSafeInteger(volume) || volume < 0) issues.add('invalid-volume')
    const sharesChanged = previous?.listedShares && bar.listedShares && previous.listedShares !== bar.listedShares
    if (sharesChanged) {
      shareChanges.push(tradingDate)
      discontinuities.push(tradingDate)
    }
    const priceRatio = previous ? open / previous.close : 1
    const shareRatio = sharesChanged ? bar.listedShares! / previous.listedShares! : 1
    // Require material reciprocal scaling as well as opposite movement. Routine
    // issuance/cancellation can coincide with ordinary opening-price changes.
    // Official events below this heuristic floor still use uncoveredActions.
    const inverseScaleChange = sharesChanged && Math.abs(Math.log(shareRatio)) >= minimumHeuristicShareLogScale - 1e-12
      && (priceRatio - 1) * (shareRatio - 1) < 0
      && Math.abs(Math.log(priceRatio * shareRatio)) <= Math.min(.1, Math.abs(Math.log(shareRatio)) * .25)
    // Keep ordinary +/-30% KRX moves, allowing only floating-point roundoff.
    const krxRaw = history.currency === 'KRW' && history.timeZone === 'Asia/Seoul' && history.adjustment === 'unadjusted'
    const priceGap = krxRaw ? priceRatio > 1.3 + 1e-12 || priceRatio < .7 - 1e-12 : priceRatio >= 1.3 || priceRatio <= .7
    if (previous && (priceGap || inverseScaleChange)) {
      if (!discontinuities.includes(tradingDate)) discontinuities.push(tradingDate)
      // A large gap is evidence of uncertainty, never proof of a split.
      // Verified split-adjusted feeds can still contain genuine market moves.
      const verifiedNoAction = actions && actions.from <= previous.tradingDate && actions.through >= tradingDate
        && !sharesChanged && !events.some(event => event.exDate > previous.tradingDate && event.exDate <= tradingDate)
      if (inverseScaleChange || !(adjustmentVerified && ['split-adjusted', 'total-return-adjusted'].includes(history.adjustment)) && !verifiedNoAction) unresolved.push(tradingDate)
    }
  }
  const insufficient = issues.size > 0 || bars.length < 2
  const blocked = insufficient || uncoveredActions.length > 0 || unresolved.length > 0 || history.adjustment === 'unknown'
  const priceStatus = insufficient ? 'insufficient-data' as const
    : unresolved.length ? 'suspected-corporate-action' as const
    : history.adjustment === 'unknown' ? 'unknown' as const
    : history.adjustment === 'unadjusted' ? 'unadjusted' as const : adjustmentVerified ? 'adjusted' as const : 'unknown' as const
  const completeActionCoverage = actions && first && last && actions.from <= first && actions.through >= last
  const dividendBasisUnknown = history.adjustment === 'split-adjusted' && !completeActionCoverage
  const signalStatus = insufficient ? 'insufficient-data' as const
    : events.length ? 'corporate-action-confirmed' as const
    : unresolved.length ? 'indicator-unreliable' as const
    : history.adjustment === 'unadjusted' || !adjustmentVerified || dividendBasisUnknown ? 'adjustment-unverified' as const : 'normal' as const
  const noSplitCoverage = completeActionCoverage && !shareChanges.length && !events.some(event => event.type !== 'cash-dividend')
  const volumeComparable = history.volumeAdjustment === 'split-adjusted' && history.volumeAdjustmentVerification === 'verified' || !!noSplitCoverage
  const priceBreaks = [...new Set([...unresolved, ...uncoveredActions.map(event =>
    bars.find(bar => bar.tradingDate >= event.exDate)?.tradingDate)].filter((date): date is string => !!date))].sort()
  const analysisFrom = priceBreaks.at(-1) ?? first ?? null
  const analysisObservations = bars.filter(bar => analysisFrom && bar.tradingDate >= analysisFrom).length
  const analysisUsable = !insufficient && history.adjustment !== 'unknown' && analysisObservations >= 2
  return { issues: [...issues], discontinuities, adjustment: history.adjustment,
    priceStatus, signalStatus, signalsAllowed: !blocked, volumeComparable, events, unresolved, shareChanges,
    priceBreaks, analysisFrom, analysisObservations, analysisUsable,
    timeZone: history.timeZone, observations: bars.length, through: bars.at(-1)?.tradingDate ?? null }
}

export type TechnicalQuality = ReturnType<typeof ohlcvQuality>
export const technicalQualityLabels: Record<TechnicalQuality['signalStatus'], string> = {
  normal: '정상', 'corporate-action-confirmed': '기업행위 확인',
  'adjustment-unverified': '가격 조정 미확인', 'indicator-unreliable': '지표 신뢰도 제한', 'insufficient-data': '데이터 부족',
}

export function technicalQualityMessage(quality: TechnicalQuality) {
  const label = technicalQualityLabels[quality.signalStatus]
  if (quality.signalStatus === 'insufficient-data') return `${label} · 유효한 연속 확정 일봉이 필요합니다. 지표 N/A.`
  if (!quality.signalsAllowed) return `${label} · ${quality.unresolved.length ? '가격 불연속의 원인 미확인. 액면분할로 확정하지 않습니다. ' : ''}${quality.analysisUsable
    ? `${quality.analysisFrom} 이후 연속 ${quality.analysisObservations}봉만 사용합니다. 경계를 넘는 지표와 자료가 부족한 지표는 N/A.`
    : '지표·추세·가격 구간·위험 신호 N/A. 검증된 조정 데이터 또는 경계 이후 연속 일봉이 필요합니다.'}`
  const volume = !quality.volumeComparable ? ' 거래량 조정 기준 미확인으로 거래량 분석 N/A.' : ''
  const shares = quality.shareChanges.length ? ` 주식수 변경일 ${quality.shareChanges.join(', ')} · 가격 연속성 확인 필요, 기업행위 확정 아님.` : ''
  return (quality.signalStatus === 'adjustment-unverified' ? `${label} · ${quality.adjustment === 'unadjusted' ? '미수정 가격 기준'
    : quality.priceStatus === 'adjusted' && quality.adjustment === 'split-adjusted' ? '분할 조정 확인, 배당 조정 미확인' : '공급자 조정 표기 기준, 조정 검증 미완료'}. 기업행위 정보 미확보 시 불연속을 놓칠 수 있습니다.${volume}`
    : quality.signalStatus === 'corporate-action-confirmed' ? `${label} · 공급자가 제공한 조정 가격 사용.${volume}` : label + volume) + shares
}

// Restart every recursive seed after the final uncertain/unsupported boundary.
// Prices and volumes are never rebased. Ordinary warmup rules still apply.
export function technicalInputHistory(history: MarketDailyHistory, quality = ohlcvQuality(history)): MarketDailyHistory | null {
  return quality.analysisUsable ? { ...history, bars: history.bars.filter(bar => bar.tradingDate >= quality.analysisFrom!) } : null
}

function validBars(history: MarketDailyHistory) {
  return !ohlcvQuality(history).issues.some(issue => issue !== 'no-observations' && issue !== 'missing-sessions')
}

function average(values: readonly number[], period: number): number | null {
  return values.length < period ? null : values.slice(-period).reduce((sum, value) => sum + value, 0) / period
}

export { average as simpleMovingAverage }

// All recursive averages start at the SMA of the first full window.
function smoothed(values: readonly number[], period: number, alpha: number): number[] {
  const seed = average(values.slice(0, period), period)
  if (seed === null) return []
  const result = [seed]
  for (const value of values.slice(period)) {
    const previous = result[result.length - 1]
    result.push(previous + alpha * (value - previous))
  }
  return result
}

export const exponentialAverage = (values: readonly number[], period: number) => ema(values, period)
const ema = (values: readonly number[], period: number) => smoothed(values, period, 2 / (period + 1))
const wilder = (values: readonly number[]) => smoothed(values, wilderPeriod, 1 / wilderPeriod).at(-1)
const latest = (values: number[]) => values.at(-1) ?? null

function directionalMovement(bars: readonly DailyOhlcvBar[], ranges: readonly number[]) {
  const period = wilderPeriod
  if (ranges.length < period) return { adx: null, plus: null, minus: null }
  const plusMoves: number[] = []
  const minusMoves: number[] = []
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].high - bars[i - 1].high
    const down = bars[i - 1].low - bars[i].low
    plusMoves.push(up > down && up > 0 ? up : 0)
    minusMoves.push(down > up && down > 0 ? down : 0)
  }
  // DMI uses the first 13 transitions as a sum, then applies Wilder's update
  // from transition 14, following TA-Lib's DMI/ADX initialization.
  const seed = (values: readonly number[]) => values.slice(0, period - 1).reduce((sum, value) => sum + value, 0)
  let tr = seed(ranges)
  let plusSum = seed(plusMoves)
  let minusSum = seed(minusMoves)
  let plus = 0
  let minus = 0
  const dx: number[] = []
  for (let i = period - 1; i < ranges.length; i++) {
    tr += ranges[i] - tr / period
    plusSum += plusMoves[i] - plusSum / period
    minusSum += minusMoves[i] - minusSum / period
    plus = tr > 0 ? 100 * (plusSum / tr) : 0
    minus = tr > 0 ? 100 * (minusSum / tr) : 0
    dx.push(plus + minus > 0 ? 100 * Math.abs(plus - minus) / (plus + minus) : 0)
  }
  return { adx: wilder(dx) ?? null, plus, minus }
}

function movingAverageCross(bars: readonly DailyOhlcvBar[]) {
  let fast = 0
  let slow = 0
  let previous = 0
  let event: { type: 'golden' | 'dead'; tradingDate: string } | null = null
  for (const [index, { close, tradingDate }] of bars.entries()) {
    fast += close - (bars[index - 50]?.close ?? 0)
    slow += close - (bars[index - 200]?.close ?? 0)
    if (index < 199) continue
    const diff = fast / 50 - slow / 200
    const tolerance = 1e-12 * Math.max(Math.abs(fast / 50), Math.abs(slow / 200))
    if (Math.abs(diff) <= tolerance) continue
    const direction = Math.sign(diff)
    if (previous && previous !== direction) event = { type: direction > 0 ? 'golden' : 'dead', tradingDate }
    previous = direction
  }
  return { lastEvent: event, currentEvent: event?.tradingDate === bars.at(-1)?.tradingDate ? event : null }
}

export function calculatePriceReturns(history: MarketDailyHistory) {
  const { bars } = history
  const last = bars.at(-1)
  const quality = ohlcvQuality(history)
  const newestFirst = last && !quality.issues.length && history.adjustment !== 'unknown' ? [...bars].reverse() : []
  return Object.fromEntries([1, 3, 6].map(months => {
    if (!last || !newestFirst.length) return [months, null]
    const cutoff = new Date(last.tradingDate + 'T00:00:00Z')
    const date = cutoff.getUTCDate()
    cutoff.setUTCDate(1)
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months)
    const end = Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)
    cutoff.setUTCDate(Math.min(date, new Date(end).getUTCDate()))
    const boundary = cutoff.toISOString().slice(0, 10)
    const previous = newestFirst.find(bar => bar.tradingDate <= boundary)
    if (previous && quality.priceBreaks.some(date => date > previous.tradingDate && date <= last.tradingDate)) return [months, null]
    const percent = previous ? finite((last.close / previous.close - 1) * 100) : null
    return [months, previous && percent !== null ? { percent, tradingDate: previous.tradingDate } : null]
  }))
}

export function calculateTechnicalIndicators(history: MarketDailyHistory, options: { volumeSpikeThreshold?: number; volumeAvailable?: boolean } = {}) {
  const quality = ohlcvQuality(history)
  const input = technicalInputHistory(history, quality)
  if (!input) return null
  const { bars } = input
  const closes = bars.map(bar => bar.close)
  const changes = closes.slice(1).map((close, index) => close - closes[index])
  const rsi = rsiSeries(changes)
  const rsi14 = rsi.at(-1) ?? null
  const previousRsi = rsi.at(-2)
  const rsiDirection = rsi14 !== null && previousRsi !== undefined ? Math.sign(rsi14 - previousRsi) : null
  const priceDirection = changes.length ? Math.sign(changes.at(-1)!) : null
  const ranges = bars.slice(1).map(({ high, low }, index) =>
    Math.max(high - low, Math.abs(high - closes[index]), Math.abs(low - closes[index])))
  const { line: macdSeries, signal: macdSignal } = macdSeriesFor(closes)
  const line = latest(macdSeries)
  const signal = latest(macdSignal)
  const previousHistogram = macdSeries.length > 1 && macdSignal.length > 1
    ? macdSeries.at(-2)! - macdSignal.at(-2)! : null
  const histogram = line === null || signal === null ? null : line - signal
  const macdCross = histogram === null || previousHistogram === null ? null
    : histogram > 0 && previousHistogram <= 0 ? 'up'
      : histogram < 0 && previousHistogram >= 0 ? 'down' : null
  const last = bars[bars.length - 1]
  const atr14 = wilder(ranges) ?? null
  const sma = Object.fromEntries(smaWindows.map(period => [period, average(closes, period)]))
  const priorCloses = closes.slice(0, -1)
  const previousSma = Object.fromEntries([20, 50, 200].map(period => [period, average(priorCloses, period)]))
  const previousSma20 = previousSma[20]
  const middle = sma[20]
  // Bollinger Bands use population variance over the 20 observed closes.
  const bands = middle === null ? null : (() => {
    const deviation = Math.sqrt(closes.slice(-20).reduce((sum, close) => sum + (close - middle) ** 2, 0) / 20)
    const upper = middle + 2 * deviation
    const lower = middle - 2 * deviation
    const width = upper - lower
    return { middle, lower, upper,
      percentB: width > 0 ? finite((last.close - lower) / width * 100) : null,
      bandwidth: finite(width / middle * 100) }
  })()
  const volumes = options.volumeAvailable === false || !quality.volumeComparable ? [] : bars.map(bar => bar.volume)
  const volumeSma20 = average(volumes, 20)
  const prior20 = average(volumes.slice(0, -1), 20)
  const volumeRatio = prior20 !== null && prior20 > 0 ? finite(last.volume / prior20) : null
  const supplied = options.volumeSpikeThreshold ?? 1.5
  const spikeThreshold = Number.isFinite(supplied) && supplied > 1 ? supplied : 1.5
  return {
    tradingDate: last.tradingDate,
    smoothing: Object.fromEntries(emaWindows.map(period => {
      // Residual seed weight of at most 1% is the stability reporting threshold.
      const updates = closes.length - period
      const seedWeight = updates < 0 ? null : (1 - 2 / (period + 1)) ** updates
      return [period, { seedWeight, state: seedWeight === null ? 'uninitialized' : seedWeight > 0.01 ? 'warming-up' : 'stable' }]
    })),
    macdDynamics: {
      histogramDirection: histogram === null || previousHistogram === null ? null : Math.sign(histogram - previousHistogram),
      zeroCross: crossing(macdSeries.at(-2), line),
    },
    close: last.close,
    sma,
    ema: Object.fromEntries(emaWindows.map(period => [period, latest(ema(closes, period))])),
    sma20Slope: middle === null || previousSma20 === null ? null : middle - previousSma20,
    rsi14, rsiDirection, priceDirection,
    macd: { line, signal, histogram },
    macdCross,
    volumeSma20,
    volumeSma50: average(volumes, 50),
    volume: { reported: options.volumeAvailable === false ? null : last.volume,
      latest: volumes.at(-1) ?? null, direction: volumes.length > 1 ? Math.sign(last.volume - volumes.at(-2)!) : null, sma5: average(volumes, 5), prior20, ratio: volumeRatio,
      spikeThreshold, spike: volumeRatio === null ? null : volumeRatio >= spikeThreshold },
    // On-balance volume: cumulative volume signed by close-to-close direction (null when volume is not comparable).
    obv: volumes.length < 2 ? null : (() => {
      let value = 0; const series = [0]
      for (let i = 1; i < bars.length; i++) { value += Math.sign(closes[i] - closes[i - 1]) * bars[i].volume; series.push(value) }
      const recent = series.slice(-20)
      return { value, change20: series.length > 20 ? value - series.at(-21)! : null, direction20: recent.length === 20 ? Math.sign(recent.at(-1)! - recent[0]) : null }
    })(),
    atr14,
    atrPercent: finite((atr14 ?? NaN) / last.close * 100),
    prior: { sma: previousSma, atr14: wilder(ranges.slice(0, -1)) ?? null },
    dmi: directionalMovement(bars, ranges),
    bands,
    cross: movingAverageCross(bars),
  }
}

function crossing(previous: number | undefined, current: number | null) {
  if (previous === undefined || current === null) return null
  return current > 0 && previous <= 0 ? 'up' : current < 0 && previous >= 0 ? 'down' : null
}

export function technicalDivergences(history: MarketDailyHistory, settings?: DivergenceSettings) {
  const input = technicalInputHistory(history)
  if (!input) return []
  const { bars } = input
  const closes = bars.map(bar => bar.close)
  const rsi = rsiSeries(closes.slice(1).map((close, index) => close - closes[index]))
  const { line } = macdSeriesFor(closes)
  return ([['RSI', rsi, 14], ['MACD', line, 25]] as const).flatMap(([indicator, values, offset]) => {
    const aligned = bars.map((_, index) => values[index - offset] ?? null)
    return (['low', 'high'] as const).flatMap(kind =>
      regularDivergences(bars.map(bar => bar[kind]), aligned, kind, settings).map(event => ({
        ...event, indicator, confirmedDate: bars[event.current.availableIndex].tradingDate,
        from: bars[event.previous.price.index].tradingDate, to: bars[event.current.price.index].tradingDate,
      })))
  }).sort((a, b) => a.confirmedDate.localeCompare(b.confirmedDate))
}

export function rsiSeries(changes: readonly number[]) {
  const gain = smoothed(changes.map(delta => Math.max(delta, 0)), wilderPeriod, 1 / wilderPeriod)
  const loss = smoothed(changes.map(delta => Math.max(-delta, 0)), wilderPeriod, 1 / wilderPeriod)
  return gain.map((up, index) => loss[index] === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / loss[index]))
}

export function macdSeriesFor(closes: readonly number[]) {
  const fast = ema(closes, 12)
  const line = ema(closes, 26).map((slow, index) => fast[index + 14] - slow)
  return { line, signal: ema(line, 9) }
}

type AggregationKey = (day: Date) => number

function aggregatedBars(history: MarketDailyHistory, key: AggregationKey) {
  if (history.completeness !== 'complete' || !validBars(history)) return []
  const quality = ohlcvQuality(history)
  const affectedDates = new Set(quality.priceBreaks)
  const affected = new Set<number>()
  const groups = new Map<number, DailyOhlcvBar>()
  for (const bar of history.bars) {
    const id = key(new Date(bar.tradingDate))
    if (affectedDates.has(bar.tradingDate)) affected.add(id)
    const group = groups.get(id)
    groups.set(id, group ? {
      tradingDate: bar.tradingDate, open: group.open, high: Math.max(group.high, bar.high),
      low: Math.min(group.low, bar.low), close: bar.close, volume: group.volume + bar.volume,
    } : { ...bar })
  }
  // The range may begin mid-period. The last observed period has no later session
  // to establish that its collection window has ended.
  const values = [...groups.entries()]
  return values.flatMap(([id, bar], index) => Number.isSafeInteger(bar.volume) ? [{
    bar, status: affected.has(id) ? 'corporate-action-unverified' as const
      : index === values.length - 1 ? 'completion-unverified' as const
      : index === 0 ? 'range-start-unverified' as const : 'confirmed' as const,
  }] : [])
}

const weekKey: AggregationKey = day => day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000
const monthKey: AggregationKey = day => day.getUTCFullYear() * 12 + day.getUTCMonth()

export function weeklyBars(history: MarketDailyHistory) { return aggregatedBars(history, weekKey) }
export function monthlyBars(history: MarketDailyHistory) { return aggregatedBars(history, monthKey) }

export function completedWeeklyBars(history: MarketDailyHistory): DailyOhlcvBar[] {
  return weeklyBars(history).filter(week => week.status === 'confirmed').map(week => week.bar)
}
// Optionally appends the still-open latest period; it is provisional until a later session closes it.
export function periodBars(history: MarketDailyHistory, frame: 'week' | 'month', includeOpen: boolean): DailyOhlcvBar[] {
  return (frame === 'month' ? monthlyBars : weeklyBars)(history)
    .filter(item => item.status === 'confirmed' || (includeOpen && item.status === 'completion-unverified')).map(item => item.bar)
}
export function completedMonthlyBars(history: MarketDailyHistory): DailyOhlcvBar[] {
  return monthlyBars(history).filter(month => month.status === 'confirmed').map(month => month.bar)
}

export function technicalChartSeries(history: MarketDailyHistory, includeIndicators = true) {
  const { bars } = history
  if (!validBars(history)) return []
  const quality = ohlcvQuality(history)
  const valid = includeIndicators && history.completeness === 'complete' && history.adjustment !== 'unknown'
  const starts = [0, ...bars.flatMap((bar, index) => index && quality.priceBreaks.includes(bar.tradingDate) ? [index] : []), bars.length]
  return starts.slice(0, -1).flatMap((start, index) => chartSegment(bars.slice(start, starts[index + 1]), valid, quality.volumeComparable))
}

function chartSegment(bars: readonly DailyOhlcvBar[], valid: boolean, volumeComparable: boolean) {
  const closes = bars.map(bar => bar.close)
  const volumes = bars.map(bar => bar.volume)
  const averages = emaWindows.map(period => ema(closes, period))
  const rsi = rsiSeries(closes.slice(1).map((close, index) => close - closes[index]))
  const macd = macdSeriesFor(closes)
  return bars.map((bar, index) => {
    const sma = (values: number[], period: number) =>
      valid ? average(values.slice(Math.max(0, index + 1 - period), index + 1), period) : null
    const line = valid ? macd.line[index - 25] ?? null : null
    const signal = valid ? macd.signal[index - 33] ?? null : null
    return {
      ...bar, candleRange: [bar.low, bar.high], sma20: sma(closes, 20), sma50: sma(closes, 50), sma365: sma(closes, 365),
      ema20: valid ? averages[0][index - 19] ?? null : null,
      ema50: valid ? averages[1][index - 49] ?? null : null,
      ema100: valid ? averages[2][index - 99] ?? null : null,
      ema200: valid ? averages[3][index - 199] ?? null : null,
      volume20: volumeComparable ? sma(volumes, 20) : null, volume50: volumeComparable ? sma(volumes, 50) : null,
      rsi: valid ? rsi[index - 14] ?? null : null,
      macd: line, signal, histogram: line === null || signal === null ? null : line - signal,
    }
  })
}

export type TechnicalIndicators = NonNullable<ReturnType<typeof calculateTechnicalIndicators>>
