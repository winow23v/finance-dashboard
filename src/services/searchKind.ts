// What a search result is, for the palette's 전체 / 주식 / ETF·ETN chips. One rule for built-in, KRX and US results.
// Undefined means not known: such a result shows under 전체 only and is never guessed to be either kind.
import { usFunds } from './autoCategory.ts'
import { marketListings, parseStockPage } from './marketListings.ts'
import { pageOfPath } from './routes.ts'
import { defaultUsNames } from './symbolNames.ts'
import type { MarketSymbol } from '../types/marketSymbol'

export type SecurityKind = 'STOCK' | 'ETP'
type Listing = Pick<MarketSymbol, 'market' | 'symbol'>
const stockKey = ({ market, symbol }: Listing) => market + ':' + symbol

export const krxKind = (market: string): SecurityKind | undefined =>
  market === 'KOSPI' || market === 'KOSDAQ' ? 'STOCK' : market === 'ETF' || market === 'ETN' ? 'ETP' : undefined
/** US master types. A REIT counts as a stock, as KRX-listed REITs do in the stock dataset. */
export const usKind = (type: string): SecurityKind | undefined =>
  type === 'STOCK' || type === 'ADR' || type === 'REIT' ? 'STOCK' : type === 'ETF' || type === 'ETN' ? 'ETP' : undefined

// The listings the app names itself; everything in them that is not a fund is a stock.
const builtInStocks = new Set([...marketListings.map(entry => stockKey(entry.listing)), ...defaultUsNames.map(({ symbol }) => 'US:' + symbol)])
export const builtInKind = (listing: Listing): SecurityKind | undefined =>
  usFunds.has(stockKey(listing)) ? 'ETP' : builtInStocks.has(stockKey(listing)) ? 'STOCK' : undefined

/**
 * Gives every stock entry its kind, then keeps what the scope asks for. A kind a provider reported for a listing also
 * applies to the built-in or watchlist copy that is shown in its place. Menus and indices have none, so only 전체 has them.
 */
export function filterByScope<T extends { href: string; kind?: SecurityKind }>(entries: readonly T[], scope: 'ALL' | SecurityKind,
  reported: ReadonlyMap<string, SecurityKind>): T[] {
  const known = entries.map(entry => {
    const stock = parseStockPage(pageOfPath(entry.href) ?? '')
    const kind = stock && (reported.get(stockKey(stock)) ?? entry.kind ?? builtInKind(stock))
    return kind ? { ...entry, kind } : entry
  })
  return scope === 'ALL' ? known : known.filter(entry => entry.kind === scope)
}

export const reportedKinds = (items: readonly (Listing & { kind?: SecurityKind })[]) =>
  new Map(items.flatMap(item => item.kind ? [[stockKey(item), item.kind] as const] : []))
