import type { TechnicalAnalysis } from './technicalAnalysis'
import { emaWindows } from './technicalIndicators.ts'

// Use the same values as the detail view. A full window alone does not mean a
// price series is usable or its volume can be compared across trading days.
export function indicatorCoverage({ indicators, quality, source }: TechnicalAnalysis) {
  const available = quality.analysisObservations
  const volumeReason = !source.volumeAvailable ? '거래량 미제공'
    : !quality.volumeComparable ? '거래량 조정 기준 미확인' : null
  function row(label: string, bars: number, value: number | null | undefined, reason?: string | null) {
    const ready = Number.isFinite(value)
    const unavailable = ready ? null
      : available < bars ? `필요 ${bars}봉 · 부족 ${bars - available}봉`
      : !source.aligned ? '기준일 불일치'
      : !indicators ? '일봉 품질 확인 필요' : reason ?? '산출 불가'
    return { label, bars, ready, unavailable }
  }
  const rows = [
    ...emaWindows.map(period => row(`EMA ${period}`, period, indicators?.ema[period])),
    row('SMA 365', 365, indicators?.sma[365]),
    row('RSI 14', 15, indicators?.rsi14),
    // 26 closes for the first MACD value, then 8 more for a 9-value signal.
    row('MACD 12/26/9', 34, indicators?.macd.signal),
    row('거래량 20일 평균', 20, indicators?.volumeSma20, volumeReason),
    row('거래량 50일 평균', 50, indicators?.volumeSma50, volumeReason),
  ]
  return { available, rows, readyCount: rows.filter(item => item.ready).length }
}
