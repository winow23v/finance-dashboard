import { getKrxStocks } from './apiFinanceService'
import { stockHref } from './marketListings'
import { rememberNames } from './symbolNames'
import { krxKind, type SecurityKind } from './searchKind'
import type { KrxListingMarket } from '../types/finance'

// KRX listing search for the header palette (⌘K): common stocks and ETF/ETN are separate KRX datasets, queried side by side.
export type KrxSearchScope = 'ALL' | 'STOCK' | 'ETP'
export const krxSearchScopes: [KrxSearchScope, string][] = [['ALL', '전체'], ['STOCK', '주식'], ['ETP', 'ETF·ETN']]
const scopeMarkets: Record<KrxSearchScope, KrxListingMarket[]> = { ALL: ['KOSPI', 'KOSDAQ', 'ETF', 'ETN'], STOCK: ['KOSPI', 'KOSDAQ'], ETP: ['ETF', 'ETN'] }
export const krxResultLimit = 30
// KRX short codes: six characters, a digit first, letters allowed after it (005930, 0184E0, 00104K).
const codePattern = /^[0-9][0-9A-Z]{5}$/

export type KrxSearchEntry = { label: string; detail: string; href: string; keywords: string; group: string; kind?: SecurityKind }

/** Searches names (or an exact short code) across the scope's KRX datasets; failed datasets are skipped. */
export async function searchKrxListings(query: string, scope: KrxSearchScope, signal: AbortSignal): Promise<{ entries: KrxSearchEntry[]; failed: boolean }> {
  const text = query.trim()
  const code = text.toUpperCase()
  const filters = codePattern.test(code) ? { symbol: code } : { q: text }
  const outcomes = await Promise.allSettled(scopeMarkets[scope].map(market => getKrxStocks(market, filters, signal)))
  signal.throwIfAborted()
  const items = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? outcome.value.items : [])
  rememberNames(items.map(item => [{ market: 'KR', symbol: item.symbol }, item.name] as const))
  const entries = items.slice(0, krxResultLimit).map(item => ({
    label: item.name,
    href: stockHref({ market: 'KR', exchange: 'XKRX', symbol: item.symbol }),
    // Kept short so the name stays readable at 390 px; the price is on the stock page.
    detail: item.symbol + ' · ' + item.market,
    keywords: item.symbol,
    kind: krxKind(item.market),
    group: 'KRX 종목',
  }))
  return { entries, failed: outcomes.some(outcome => outcome.status === 'rejected') }
}
