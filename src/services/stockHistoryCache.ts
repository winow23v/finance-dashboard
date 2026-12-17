import { getKrxAnalysis, type getUsAnalysis } from './apiFinanceService'
import { loadUsAnalysis, usOwner } from './usOwnerData'
import { memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'

const krx = createRequestCache<Awaited<ReturnType<typeof getKrxAnalysis>>>(20, 5 * 60_000)
const us = createRequestCache<Awaited<ReturnType<typeof getUsAnalysis>>>(20, 60_000)

// The API enforces its own timeout. A shared read can finish after one view
// leaves, while each view still ignores results after its own cleanup.
export function readKrxStockHistory(symbol: string) {
  return krx.load(JSON.stringify([memberDataEpoch(), symbol]),
    () => getKrxAnalysis(symbol, AbortSignal.timeout(15_000)),
    data => !!data.quote && !data.reason && data.history.completeness === 'complete'
      && data.latestDate === data.quote.tradingDate && data.history.bars.at(-1)?.tradingDate === data.latestDate)
}

export function readUsStockHistory(symbol: string) {
  return us.load(usKey(symbol),
    () => loadUsAnalysis(symbol, AbortSignal.timeout(30_000)),
    data => data.status === 'available' && !data.reason
      && data.history.bars.at(-1)?.tradingDate === data.quote.tradingDate)
}

const usKey = (symbol: string) => JSON.stringify([memberDataEpoch(), symbol, usOwner()])

export function invalidateStockHistory(market: 'KR' | 'US', symbol: string) {
  const cache = market === 'KR' ? krx : us
  cache.invalidate(market === 'US' ? usKey(symbol) : JSON.stringify([memberDataEpoch(), symbol]))
}
