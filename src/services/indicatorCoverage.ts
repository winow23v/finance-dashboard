import type { TechnicalAnalysis } from './technicalAnalysis'
import { emaWindows } from './technicalIndicators.ts'

// Use the same values as the detail view. A full window alone does not mean a
// price series is usable or its volume can be compared across trading days.
export function indicatorCoverage({ indicators, quality, source }: TechnicalAnalysis) {
  const available = quality.analysisObservations
  const volumeReason = !source.volumeAvailable ? '거래량 미제공'
    : !quality.volumeComparable ? '거래량 조정 기준 미확인' : null
  // What each calculated value says about the last close; no new thresholds (70/30 and above/below, as elsewhere).
  const close = indicators?.close
  const against = (average: number) => close === undefined ? '' : close > average ? '종가가 평균 위' : close < average ? '종가가 평균 아래' : '종가와 같음'
  const level = (value: number) => close === value
  function row(label: string, bars: number, value: number | null | undefined, reason?: string | null,
    read?: (value: number) => string, neutral?: (value: number) => boolean) {
    const ready = Number.isFinite(value)
    const unavailable = ready ? null
      : available < bars ? `필요 ${bars}봉 · 부족 ${bars - available}봉`
      : !source.aligned ? '기준일 불일치'
      : !indicators ? '일봉 품질 확인 필요' : reason ?? '산출 불가'
    const state = ready ? neutral?.(value!) ? 'neutral' as const : 'ok' as const
      : reason === '거래량 미제공' && available >= bars ? 'not-applicable' as const : 'insufficient' as const
    return { label, bars, ready, unavailable, state, result: ready && read ? read(value!) : null }
  }
  const rows = [
    ...emaWindows.map(period => row(`EMA ${period}`, period, indicators?.ema[period], null, against, level)),
    row('SMA 365', 365, indicators?.sma[365], null, against, level),
    row('RSI 14', 15, indicators?.rsi14, null, value => `${value.toFixed(1)} · ${value >= 70 ? '과매수 구간' : value <= 30 ? '과매도 구간' : '중립 구간'}`,
      value => value > 30 && value < 70),
    // 26 closes for the first MACD value, then 8 more for a 9-value signal.
    row('MACD 12/26/9', 34, indicators?.macd.signal, null, () => {
      const histogram = indicators!.macd.histogram
      return histogram === null ? '' : histogram > 0 ? '시그널 위' : histogram < 0 ? '시그널 아래' : '시그널과 같음'
    }, () => indicators?.macd.histogram === 0),
    row('거래량 20일 평균', 20, indicators?.volumeSma20, volumeReason, () => '산출'),
    row('거래량 50일 평균', 50, indicators?.volumeSma50, volumeReason, () => '산출'),
  ]
  return { available, rows, readyCount: rows.filter(item => item.ready).length }
}
