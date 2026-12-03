import type { UsAnalysis } from './apiFinanceService'
import type { KrxAnalysis } from '../types/finance'
import type { WatchlistTrend } from './watchlistView'
import { assessTechnicalTrend } from './technicalAssessment.ts'
import { calculateTechnicalIndicators, ohlcvQuality, technicalInputHistory, type TechnicalQuality } from './technicalIndicators.ts'

export type AnalysisSummary = {
  date: string
  trend: WatchlistTrend
  rsi: number | null
  aboveEma20: boolean | null
  refreshFailure: 'provider-error' | 'rate-limited' | null
  quality: TechnicalQuality
}

export function summarizeWatchlistHistory(result: UsAnalysis | KrxAnalysis): AnalysisSummary | null {
  const refreshFailure = result.reason === 'provider-error' || result.reason === 'rate-limited' ? result.reason : null
  if ('history' in result && result.quote && result.history.bars.at(-1)?.tradingDate === result.quote.tradingDate) {
    const eligible = 'analysisStatus' in result
      ? result.analysisStatus === 'available' && result.history.bars.length >= 260
        && result.history.adjustment === 'total-return-adjusted'
        && result.tradingDate === result.quote.tradingDate
        && (!refreshFailure || result.status === 'stale')
      : !refreshFailure
    const quality = ohlcvQuality(result.history)
    const indicators = eligible && calculateTechnicalIndicators(result.history)
    if (indicators) {
      return { date: indicators.tradingDate, trend: assessTechnicalTrend(technicalInputHistory(result.history)!.bars, indicators).trend,
        rsi: indicators.rsi14, aboveEma20: indicators.ema[20] === null ? null : indicators.close > indicators.ema[20],
        refreshFailure, quality }
    }
    if (eligible && !quality.signalsAllowed) return {
      date: result.quote.tradingDate, trend: 'unavailable', rsi: null, aboveEma20: null, refreshFailure, quality,
    }
  }
  if (refreshFailure) throw new Error('Stock history provider request failed')
  return null
}

// Let reopening retry a failed refresh while retaining the previous summary in the view.
export function storeWatchlistAnalysis(summary: AnalysisSummary | null) {
  return !summary?.refreshFailure
}
