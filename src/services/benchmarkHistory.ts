// Index closes for the scorecard benchmark. Reuses the existing reads: owner-only Toss daily index bars and the US index history.
import { getUsAnalysis, isRecord } from './apiFinanceService'
import { isMemberOwner, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'
import { indexCandlesPath, readTossShared } from './tossIndicesShared'
import { indexFailure, indexReturn, type IndexReturn } from './performance'

type Points = { at: string; value: number }[]
const usCache = createRequestCache<Points>(4, 5 * 60_000)
const krSymbols: Record<string, string> = { kospi: 'KOSPI', kosdaq: 'KOSDAQ' }
const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)

async function krPoints(symbol: string, start: string, revision: number): Promise<Points> {
  // 240 bars are a bit under a year and share the index page's request; an older start needs the longest read the API allows.
  const count = Date.parse(kstToday()) - Date.parse(start) > 330 * 86_400_000 ? 400 : 240
  const value = await readTossShared(indexCandlesPath(symbol, false, count), revision)
  if (!isRecord(value) || !Array.isArray(value.bars)) throw new Error('Invalid index candles')
  // The bar's trading day, not its timestamp: index bars are stamped at their start.
  return value.bars.flatMap(bar => isRecord(bar) && typeof bar.tradingDate === 'string' && typeof bar.close === 'number'
    ? [{ at: bar.tradingDate, value: bar.close }] : [])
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
  try {
    const symbol = krSymbols[id]
    // Toss routes are owner-only; anyone else is answered here without a request (and without a provider error record).
    if (symbol && import.meta.env.VITE_DATA_MODE !== 'sample' && !isMemberOwner()) return indexFailure({ status: 403 })
    const points = symbol ? await krPoints(symbol, start, revision) : await usPoints(id, revision)
    const today = kstToday()
    return indexReturn(points.filter(point => point.at < today), start, end)
  } catch (error) {
    return indexFailure(error)
  }
}
