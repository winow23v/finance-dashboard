import { useEffect, useState } from 'react'
import { getUsAnalysis } from './apiFinanceService'
import { memberDataEpoch } from './memberTransport'
import { latestSession, periodBars } from './indexWindow'
import { indexCandlesPath, readTossShared } from './tossIndicesShared'
import { createRequestCache } from './requestCache'
import { mockFinanceService } from '../mocks/mockFinance'
import type { ChartBar } from '../components/charts/PriceChart'
import type { Period } from '../types/finance'

export type IndexId = 'kospi' | 'kosdaq' | 'spx' | 'nasdaq' | 'dow'
export type SeriesResult = { status: 'loading' } | { status: 'error'; message: string }
  | { status: 'ready'; bars: ChartBar[]; intraday: boolean; source: string; simulated?: boolean; previousClose?: number | null; sessionDate?: string | null }

const dailyCounts: Record<Exclude<Period, '1D'>, number> = { '1W': 5, '1M': 21, '3M': 63, '1Y': 252 }
const usCache = createRequestCache<Awaited<ReturnType<typeof getUsAnalysis>>>(6, 5 * 60_000)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Ranges each index can honestly draw: US indices have daily bars only, so 1D is not offered for them. */
export const supportsPeriod = (id: IndexId, period: Period, demo: boolean) => demo || period !== '1D' || id === 'kospi' || id === 'kosdaq'

async function krCandles(id: 'kospi' | 'kosdaq', minute: boolean, revision: number): Promise<ChartBar[]> {
  // Owner-only Toss index candles (callers gate on owner access).
  const value = await readTossShared(indexCandlesPath(id.toUpperCase(), minute), revision)
  if (!record(value) || !Array.isArray(value.bars)) throw new Error('Invalid index candles')
  const bars = value.bars.flatMap(bar => record(bar) && typeof bar.time === 'string' && typeof bar.close === 'number' && Number.isFinite(bar.close)
    ? [{ time: minute ? bar.time : (typeof bar.tradingDate === 'string' ? bar.tradingDate : bar.time.slice(0, 10)), close: bar.close }] : [])
  // Ascending, one bar per time: the chart library mis-draws repeated times, and a daily list could carry two bars for
  // one KST date (e.g. the current day's bar next to the stored one). The later bar for a date wins. Values are not changed.
  const byTime = new Map<string, ChartBar>()
  for (const bar of bars) byTime.set(bar.time, bar)
  return [...byTime.values()].sort((a, b) => a.time.localeCompare(b.time))
}

export function useIndexSeries(id: IndexId, period: Period, mode: 'api' | 'demo', revision: number): SeriesResult {
  const [result, setResult] = useState<{ key: string; value: SeriesResult }>()
  const key = JSON.stringify([memberDataEpoch(), id, period, mode, revision])
  useEffect(() => {
    let active = true
    const done = (value: SeriesResult) => { if (active) setResult({ key, value }) }
    const load = async (): Promise<SeriesResult> => {
      if (mode === 'demo') {
        const points = await mockFinanceService.getPriceHistory(id, period)
        return { status: 'ready', intraday: true, simulated: true, source: 'DEMO 가상 데이터', bars: points.map(point => ({ time: point.at, close: point.value })) }
      }
      if (id === 'kospi' || id === 'kosdaq') {
        const minute = period === '1D'
        const bars = await krCandles(id, minute, revision)
        const session = minute ? latestSession(bars) : null
        return { status: 'ready', intraday: minute, source: '토스증권 지수 ' + (minute ? '1분봉' : '일봉 종가'),
          bars: session ? session.bars : periodBars(bars, dailyCounts[period as keyof typeof dailyCounts]), previousClose: session?.previousClose, sessionDate: session?.date }
      }
      if (period === '1D') return { status: 'error', message: '미국 지수는 일봉만 제공합니다.' }
      const data = await usCache.load(JSON.stringify([memberDataEpoch(), id]), () => getUsAnalysis(id, AbortSignal.timeout(15_000), false, id))
      if (data.status === 'unavailable') return { status: 'error', message: '지수 이력을 확인할 수 없습니다.' }
      return { status: 'ready', intraday: false, source: data.source,
        bars: periodBars(data.history.bars, dailyCounts[period]).map(bar => ({ time: bar.tradingDate, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })) }
    }
    load().then(done, () => done({ status: 'error', message: '지수 이력을 불러오지 못했습니다.' }))
    return () => { active = false }
  }, [key, id, period, mode, revision])
  return result?.key === key ? result.value : { status: 'loading' }
}
