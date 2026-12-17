import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { loadPortfolio, portfolioView, subscribePortfolio, type AccountKind } from '../services/portfolioApi'
import { buildHoldings, dayChangeByCurrency, totalsByCurrency, valueHoldings, type Transaction } from '../services/portfolio'
import { invalidateStockHistory, readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { priceBehind } from '../services/benchmark'
import { retryDelayMs } from '../services/quoteRetry'
import { memberDataEpoch, rateLimitWaitMs } from '../services/memberTransport'
import { onMemberDataReset } from '../services/requestCache'
import { useLiveTrades } from '../services/liveQuotes'
import { publicName } from '../services/symbolNames'
import { usOwner } from '../services/usOwnerData'
import { holdingQuote, type HoldingQuote, type HoldingQuoteStatus } from '../services/priceBasis'

/** 'real' is the actual ledger; 'paper' is a separate practice account that is never added to real totals. */
export type PortfolioAccount = AccountKind

/** The member's ledgers from the database, shared by every screen that shows them. Without a member there is none. */
export function useMemberPortfolio(userId?: string) {
  const view = useSyncExternalStore(subscribePortfolio, portfolioView)
  useEffect(() => {
    if (!userId) return
    const load = () => { void loadPortfolio(userId) }
    load()
    // A trade recorded on another device shows up when the reader comes back to this one.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [userId])
  // The previous member's ledgers are never shown to the next one, not even for one frame.
  return userId && view.userId === userId ? view : { loading: !!userId, failed: false, data: undefined }
}

type Quote = HoldingQuote
const noQuote: Quote = { price: null, change: null, date: null }
// How long a screen waits for a holding's close before it shows what it has. The request itself keeps going.
const firstWaitMs = 5_000
// The last good close per stock, in memory only and dropped with the member session. Valuation display only:
// it never enters `closes`, and orders or settlement never read it.
const lastGood = new Map<string, Quote>()
onMemberDataReset(() => lastGood.clear())

/** Prices for one ledger: quantities and costs come from the trades alone. */
export function usePortfolio({ transactions, live, preview, asOf, ordered }: { transactions: Transaction[]; live: boolean; preview?: boolean; asOf?: string; ordered?: boolean }) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [waited, setWaited] = useState<ReadonlySet<string>>(() => new Set())
  const [attempt, setAttempt] = useState(0)
  const { holdings, errors } = useMemo(() => buildHoldings(transactions, ordered), [transactions, ordered])

  const openKeys = holdings.filter(item => item.quantity > 0).map(item => item.key).join('|')
  useEffect(() => {
    if (!live) return
    let active = true
    const epoch = memberDataEpoch()
    const current = () => active && epoch === memberDataEpoch()
    const timers: number[] = []
    for (const holding of holdings.filter(item => item.quantity > 0)) {
      // A price already held is read again only once the benchmark day has moved past it.
      const known = quotes[holding.key]?.date
      if (known) {
        if (!asOf || !priceBehind(holding.market, known, asOf)) continue
        invalidateStockHistory(holding.market, holding.symbol)
      }
      const load = (): Promise<Quote> => holding.market === 'KR'
        ? readKrxStockHistory(holding.symbol).then(data => ({ price: data.quote?.price ?? null, change: data.quote?.change ?? null, date: data.quote?.tradingDate ?? null }))
        : readUsStockHistory(holding.symbol).then(data => data.status === 'unavailable' ? noQuote
          : { price: data.quote.close, change: data.quote.change, date: data.quote.tradingDate, delayed: data.status === 'stale', source: data.source })
      // A failed re-read keeps the older price and its date on screen.
      const keep = () => { if (current()) setQuotes(previous => ({ ...previous, [holding.key]: previous[holding.key]?.date ? previous[holding.key] : noQuote })) }
      const read = (tries: number) => void load().then(
        quote => {
          if (!current()) return
          if (!quote.date) return keep()
          if (quote.price !== null) lastGood.set(holding.key, quote)
          // A late answer for an earlier day never replaces a newer close.
          setQuotes(previous => (previous[holding.key]?.date ?? '') > quote.date! ? previous : { ...previous, [holding.key]: quote })
        },
        error => {
          const wait = current() ? retryDelayMs(error, tries, rateLimitWaitMs()) : null
          if (wait === null) keep()
          else timers.push(window.setTimeout(() => read(tries + 1), wait))
        })
      read(0)
      timers.push(window.setTimeout(() => { if (current()) setWaited(previous => previous.has(holding.key) ? previous : new Set(previous).add(holding.key)) }, firstWaitMs))
    }
    return () => { active = false; timers.forEach(timer => window.clearTimeout(timer)) }
    // Price again only when the set of open positions, the benchmark day or an explicit retry changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKeys, live, asOf, attempt])
  const retry = useCallback(() => {
    // Only the holdings without a confirmed close are asked for again, and they get a new waiting period.
    setQuotes(previous => Object.fromEntries(Object.entries(previous).filter(([, quote]) => quote.date)))
    setWaited(new Set())
    setAttempt(value => value + 1)
  }, [])

  // Owner-only Toss trades change prices only: quantities and average costs come from the ledger alone.
  const trades = useLiveTrades(live && !preview ? holdings.filter(item => item.quantity > 0).map(item => item.symbol) : [])
  const { shown, status } = useMemo(() => {
    const shown: Record<string, Quote> = {}, status: Record<string, HoldingQuoteStatus> = {}
    for (const holding of holdings) {
      if (holding.quantity <= 0 && !quotes[holding.key]) continue
      const result = holdingQuote(holding.market, { confirmed: quotes[holding.key], cached: live ? lastGood.get(holding.key) : undefined,
        trade: trades.trades.get(holding.symbol), krPrevious: trades.krPrevious, waited: waited.has(holding.key) })
      if (result.quote) shown[holding.key] = result.quote
      status[holding.key] = result.status
    }
    return { shown, status }
  }, [quotes, holdings, trades, waited, live])

  const prices = useMemo(() => Object.fromEntries(Object.entries(shown).map(([key, quote]) => [key, quote.price])), [shown])
  const valued = useMemo(() => valueHoldings(holdings, prices), [holdings, prices])
  // Confirmed closes only, for figures that are stored per trading day.
  const closeValued = useMemo(() => valueHoldings(holdings, Object.fromEntries(Object.entries(quotes).map(([key, quote]) => [key, quote.price]))), [holdings, quotes])
  const totals = useMemo(() => totalsByCurrency(valued), [valued])
  const dayChange = useMemo(() => dayChangeByCurrency(valued,
    Object.fromEntries(Object.entries(shown).map(([key, quote]) => [key, quote.change]))), [valued, shown])
  return { holdings, errors, prices, quoted: shown, status, retry, closes: quotes, closeValued, valued, totals, dayChange }
}

// "+ 거래 기록" on a stock page hands the stock to the portfolio's trade sheet through session storage.
const prefillKey = 'finance.portfolio.prefill'
export type QueuedTrade = { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; currency: 'KRW' | 'USD'
  account?: PortfolioAccount; side?: 'buy' | 'sell' }
export const tradeQueuedEvent = 'finance:trade-queued'
export function queueTrade(stock: QueuedTrade) {
  // A name learned from the owner-only provider is for display and is not written to this browser.
  // Decided by the role, not by what the name cache still holds: in an owner session any US name may have come from it.
  const name = stock.market === 'US' && usOwner() ? publicName(stock) ?? stock.symbol : stock.name
  try { sessionStorage.setItem(prefillKey, JSON.stringify({ ...stock, name })) } catch { /* the sheet simply opens empty */ }
  // A portfolio screen that is already open does not mount again, so it is told.
  window.dispatchEvent(new Event(tradeQueuedEvent))
}
export function takeQueuedTrade(): QueuedTrade | null {
  try {
    const raw = sessionStorage.getItem(prefillKey)
    sessionStorage.removeItem(prefillKey)
    const value: unknown = raw ? JSON.parse(raw) : null
    if (!value || typeof value !== 'object') return null
    const item = value as Record<string, unknown>
    return (item.market === 'KR' || item.market === 'US') && typeof item.exchange === 'string' && typeof item.symbol === 'string'
      && typeof item.name === 'string' && (item.currency === 'KRW' || item.currency === 'USD') ? item as QueuedTrade : null
  } catch { return null }
}
