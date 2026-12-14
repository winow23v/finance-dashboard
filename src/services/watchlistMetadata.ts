import { isKrxAfterHours, isNumber, isRecord } from './apiFinanceService'
import { createRequestCache } from './requestCache'
import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { findMarketListing, marketListings } from './marketListings'
import { isWatchlistSymbol } from './watchlist'
import { rememberNames } from './symbolNames'
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import type { KrxAfterHours, KrxStock } from '../types/finance'
import type { SelectedQuote } from './priceBasis'

export type Observation = {
  name?: string; segment?: string; currency?: 'KRW' | 'USD'
  regular?: { source: string; collectedAt: string | null; reason: string | null
    lastAttemptAt?: string; usingPreviousClose?: boolean }
  afterHours?: KrxAfterHours[]
  // US only: near-real-time quote during the ET extended day, shown beside the confirmed close and never instead of it
  // (the same policy as the Toss trade on KR rows), so sorting, filters, group figures and movers use one price type.
  live?: { session: 'premarket' | 'regular' | 'afterhours'; observedAt: string; source: string; price: number; changePercent: number }
  // Last confirmed daily closes (oldest first) for the list sparkline; absent from an older API.
  recent?: { closes: number[]; from: string; to: string }
  // change, volume and turnover come from the KRX confirmed close (KR only); US rows leave them out.
  // `live` / `confirmed` are set only when an owner's Toss trade of a later day stands in for the close.
  quote?: SelectedQuote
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
    const recent = row.recent
    if (isRecord(recent) && Array.isArray(recent.closes) && recent.closes.length > 1 && recent.closes.length <= 20
      && recent.closes.every(value => isNumber(value) && value > 0) && typeof recent.from === 'string' && typeof recent.to === 'string') {
      observation.recent = { closes: recent.closes as number[], from: recent.from, to: recent.to }
    }
    if (isRecord(quote) && isNumber(quote.price) && quote.price > 0
      && (quote.changePercent === null || isNumber(quote.changePercent))
      && typeof quote.tradingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(quote.tradingDate)) {
      const optional = (value: unknown) => isNumber(value) ? value : null
      observation.quote = { price: quote.price, changePercent: quote.changePercent, tradingDate: quote.tradingDate,
        ...(row.listing.market === 'KR' && { change: optional(quote.change), volume: optional(quote.volume), turnover: optional(quote.turnover) }),
        ...(quote.delayed === true && { delayed: true }) }
    }
    // KOSPI/KOSDAQ come from KRX trades; other KR listings (REITs, SPACs, …) may carry a catalog name with segment 'KRX'.
    if (row.listing.market === 'KR' && typeof row.name === 'string' && row.name.trim()
      && typeof row.segment === 'string' && /^[A-Z]{2,12}$/.test(row.segment) && row.currency === 'KRW') {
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
      entries.set(key, { ...observation, name: row.name.trim(), segment: row.segment === 'KRX' ? undefined : row.segment, currency: 'KRW' })
    } else if (row.listing.market === 'KR' && observation.quote) {
      // A quote without a confirmed name is still shown; the name comes from the shared cache or stays "확인 중".
      entries.set(key, { ...observation, currency: 'KRW' })
    } else if (row.listing.market === 'US' && row.currency === 'USD'
      && (row.listing.exchange === 'US' || findMarketListing(row.listing))) {
      const live = row.live
      if (isRecord(live) && isNumber(live.price) && live.price > 0 && isNumber(live.changePercent)
        && typeof live.observedAt === 'string' && Number.isFinite(Date.parse(live.observedAt)) && typeof live.source === 'string'
        && (live.session === 'premarket' || live.session === 'regular' || live.session === 'afterhours')) {
        observation.live = { session: live.session, observedAt: live.observedAt, source: live.source, price: live.price, changePercent: live.changePercent }
      }
      entries.set(key, { ...observation, currency: 'USD' })
    }
  }
  rememberNames([...entries].flatMap(([key, entry]) => {
    const [market, , symbol] = JSON.parse(key) as ['KR' | 'US', string, string]
    return entry.name ? [[{ market, symbol }, entry.name] as const] : []
  }))
  return entries
}
