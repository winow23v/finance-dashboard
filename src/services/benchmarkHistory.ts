// Index closes for the scorecard benchmark. KOSPI/KOSDAQ: official KRX history first, owner-only Toss daily bars when it
// does not cover the period. S&P 500/NASDAQ: the US index history of the index pages.
import { getJson, getUsAnalysis, isRecord } from './apiFinanceService'
import { isMemberOwner, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'
import { indexCandlesPath, readTossShared } from './tossIndicesShared'
import { indexFailure, indexReturn, krIndexReturn, type IndexRead, type IndexReturn } from './performance'

type Points = { at: string; value: number }[]
const usCache = createRequestCache<Points>(4, 5 * 60_000)
const krxCache = createRequestCache<Points>(4, 5 * 60_000)
const krSymbols: Record<string, string> = { kospi: 'KOSPI', kosdaq: 'KOSDAQ' }
const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
const read = (load: () => Promise<Points>): Promise<IndexRead> => load().then(points => ({ points }), error => ({ error }))

async function tossPoints(symbol: string, start: string, revision: number): Promise<Points> {
  // 240 bars are a bit under a year and share the index page's request; an older start needs the longest read the API allows.
  const count = Date.parse(kstToday()) - Date.parse(start) > 330 * 86_400_000 ? 400 : 240
  const value = await readTossShared(indexCandlesPath(symbol, false, count), revision)
  if (!isRecord(value) || !Array.isArray(value.bars)) throw new Error('Invalid index candles')
  // The bar's trading day, not its timestamp: index bars are stamped at their start.
  return value.bars.flatMap(bar => isRecord(bar) && typeof bar.tradingDate === 'string' && typeof bar.close === 'number'
    ? [{ at: bar.tradingDate, value: bar.close }] : [])
}

/** One read per index, whatever the period: every account of the scorecard shares it. */
export function krxIndexPoints(id: string, revision: number): Promise<Points> {
  return krxCache.load(JSON.stringify([memberDataEpoch(), id, revision]), async () => {
    const value = await getJson(`/api/v1/market/kr/indices/${id}/history`, false, undefined, 15_000)
    if (!isRecord(value) || !Array.isArray(value.bars)) throw new Error('Invalid index history')
    return value.bars.flatMap(bar => isRecord(bar) && typeof bar.tradingDate === 'string' && typeof bar.close === 'number'
      ? [{ at: bar.tradingDate, value: bar.close }] : [])
  })
}

function usPoints(id: string, revision: number): Promise<Points> {
  return usCache.load(JSON.stringify([memberDataEpoch(), id, revision]), async () => {
    const data = await getUsAnalysis('', AbortSignal.timeout(15_000), false, id)
    if (data.status === 'unavailable') {
      if (data.reason === 'provider-error') throw new Error(data.reason)
      if (data.reason === 'rate-limited') throw Object.assign(new Error(data.reason), { status: 429 })
      return []
    }
    return data.history.bars.map(bar => ({ at: bar.tradingDate, value: bar.close }))
  })
}

export async function loadBenchmark(id: string, start: string, end: string, revision: number): Promise<IndexReturn> {
  const today = kstToday()
  const symbol = krSymbols[id]
  if (symbol) {
    const sample = import.meta.env.VITE_DATA_MODE === 'sample'
    // Both Korean sources are owner-only; anyone else is answered here without a request (and without a provider error record).
    if (!sample && !isMemberOwner()) return indexFailure({ status: 403 })
    return krIndexReturn(await read(() => krxIndexPoints(id, revision)), () => read(() => tossPoints(symbol, start, revision)), start, end, today)
  }
  try {
    const points = await usPoints(id, revision)
    const result = indexReturn(points.filter(point => point.at < today), start, end)
    return result.percent === null ? result : { ...result, source: 'Yahoo' }
  } catch (error) {
    return indexFailure(error)
  }
}

export type BenchmarkSeries = { label: string; points: Points } | { reason: 'owner-only' | 'unavailable' }
/** Daily index closes for a backtest comparison: KOSPI (owner only, like the scorecard) or the S&P 500. */
export async function benchmarkSeries(market: 'KR' | 'US', revision = 0): Promise<BenchmarkSeries> {
  try {
    if (market === 'KR') {
      if (import.meta.env.VITE_DATA_MODE !== 'sample' && !isMemberOwner()) return { reason: 'owner-only' }
      const points = await krxIndexPoints('kospi', revision)
      return points.length ? { label: 'KOSPI', points } : { reason: 'unavailable' }
    }
    const points = await usPoints('spx', revision)
    return points.length ? { label: 'S&P 500', points } : { reason: 'unavailable' }
  } catch { return { reason: 'unavailable' } }
}
