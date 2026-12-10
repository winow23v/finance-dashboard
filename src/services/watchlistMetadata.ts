import { isKrxAfterHours, isNumber, isRecord } from './apiFinanceService'
import { createRequestCache } from './requestCache'
import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { findMarketListing, marketListings } from './marketListings'
import { isWatchlistSymbol } from './watchlist'
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import type { KrxAfterHours, KrxStock } from '../types/finance'

export type Observation = {
  name?: string; segment?: string; currency?: 'KRW' | 'USD'
  regular?: { source: string; collectedAt: string | null; reason: string | null
    lastAttemptAt?: string; usingPreviousClose?: boolean }
  afterHours?: KrxAfterHours[]
  // change, volume and turnover come from the KRX confirmed close (KR only); US rows leave them out.
  quote?: { price: number; changePercent: number | null; tradingDate: string; change?: number | null; volume?: number | null; turnover?: number | null }
}

export function registeredObservation(listing: MarketSymbol): Observation {
  const registered = findMarketListing(listing) ?? (listing.market === 'US' && listing.exchange === 'US'
    ? marketListings.find(entry => entry.listing.market === 'US' && entry.listing.symbol === listing.symbol) : undefined)
  const venues: Record<string, string> = { XNAS: 'NASDAQ', XNYS: 'NYSE', ARCX: 'NYSE Arca' }
  return {
    name: registered?.name,
    segment: registered ? venues[registered.listing.exchange] : undefined,
    currency: registered?.currency,
  }
}

export function krxObservation(stock: KrxStock): Observation {
  return { name: stock.name, segment: stock.market, currency: 'KRW', quote: stock.quote ?? undefined }
}

const quoteBatches = createRequestCache<Map<string, Observation>>(24, 30_000)

export function watchlistObservations(items: MarketSymbol[], signal: AbortSignal) {
  signal.throwIfAborted()
  const key = JSON.stringify([memberDataEpoch(), items.map(marketSymbolKey).sort()])
  return quoteBatches.load(key, () => fetchWatchlistObservations(items))
}

async function fetchWatchlistObservations(items: MarketSymbol[]) {
  const response = await fetchMemberApi('/api/v1/market/watchlist/observations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error('Watchlist metadata request failed')
  const data: unknown = await response.json()
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Invalid observation response')
  const requested = new Set(items.map(marketSymbolKey))
  const entries = new Map<string, Observation>()
  for (const row of data.items) {
    if (!isRecord(row) || !isWatchlistSymbol(row.listing)) continue
    const key = marketSymbolKey(row.listing)
    if (!requested.has(key)) continue
    const quote = row.quote
    const observation: Observation = {}
    if (isRecord(quote) && isNumber(quote.price) && quote.price > 0
      && (quote.changePercent === null || isNumber(quote.changePercent))
      && typeof quote.tradingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(quote.tradingDate)) {
      const optional = (value: unknown) => isNumber(value) ? value : null
      observation.quote = { price: quote.price, changePercent: quote.changePercent, tradingDate: quote.tradingDate,
        ...(row.listing.market === 'KR' && { change: optional(quote.change), volume: optional(quote.volume), turnover: optional(quote.turnover) }) }
    }
    if (row.listing.market === 'KR' && typeof row.name === 'string' && row.name.trim()
      && (row.segment === 'KOSPI' || row.segment === 'KOSDAQ') && row.currency === 'KRW') {
      const regular = row.regular
      if (isRecord(regular) && regular.source === 'KRX OPEN API'
        && (regular.collectedAt === null || typeof regular.collectedAt === 'string' && Number.isFinite(Date.parse(regular.collectedAt)))
        && (regular.reason === null || typeof regular.reason === 'string')) {
        observation.regular = { source: regular.source, collectedAt: regular.collectedAt, reason: regular.reason,
          ...(typeof regular.lastAttemptAt === 'string' && Number.isFinite(Date.parse(regular.lastAttemptAt)) &&
            { lastAttemptAt: regular.lastAttemptAt }),
          ...(typeof regular.usingPreviousClose === 'boolean' && { usingPreviousClose: regular.usingPreviousClose }),
        }
      }
      if (isKrxAfterHours(row.afterHours)) observation.afterHours = row.afterHours
      entries.set(key, { ...observation, name: row.name, segment: row.segment, currency: 'KRW' })
    } else if (row.listing.market === 'US' && row.currency === 'USD'
      && (row.listing.exchange === 'US' || findMarketListing(row.listing))) {
      entries.set(key, { ...observation, currency: 'USD' })
    }
  }
  return entries
}
