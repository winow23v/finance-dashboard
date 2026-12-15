import { useEffect, useMemo, useRef, useState } from 'react'
import { guestPreferences } from './guestStorage'
import { buildHoldings, dayChangeByCurrency, splitStored, commitLedger, totalsByCurrency, valueHoldings, type LedgerUpdate, type Transaction } from '../services/portfolio'
import { invalidateStockHistory, readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { priceBehind } from '../services/benchmark'
import { retryDelayMs } from '../services/quoteRetry'
import { rateLimitWaitMs } from '../services/memberTransport'
import { useLiveTrades } from '../services/liveQuotes'
import { selectQuote } from '../services/priceBasis'

/** 'real' is the actual ledger; 'paper' is a separate practice account that is never added to real totals. */
export type PortfolioAccount = 'real' | 'paper'

// Storage stays behind this key function so a Supabase-backed repository can replace it without touching the screens.
export const portfolioStorageKey = (account: PortfolioAccount, userId?: string) =>
  (account === 'paper' ? 'finance.portfolio.paper' : 'finance.portfolio') + (userId ? '.' + userId : '')

export const paperSeedKey = (userId?: string) => 'finance.portfolio.paper.seed' + (userId ? '.' + userId : '')
export const defaultPaperSeed = 10_000_000

type Quote = { price: number | null; change: number | null; date: string | null; delayed?: boolean; live?: string }
const noQuote: Quote = { price: null, change: null, date: null }

const readLedger = (storageKey: string) => splitStored(guestPreferences.load(storageKey))

// `preview` = fixed sample trades shown read-only: never loaded from or written to storage.
export function usePortfolio({ account = 'real', userId, live, preview, asOf }: { account?: PortfolioAccount; userId?: string; live: boolean; preview?: Transaction[]; asOf?: string }) {
  const storageKey = portfolioStorageKey(account, userId)
  const [state, setState] = useState(() => ({ key: storageKey, ...readLedger(storageKey) }))
  // Switching account or user reloads that ledger instead of showing the previous one under the new key.
  const current = state.key === storageKey ? state : { key: storageKey, ...readLedger(storageKey) }
  if (state.key !== storageKey) setState(current)
  const transactions = preview ?? current.transactions
  const [saveError, setSaveError] = useState(false)
  // Opening a screen never writes: the ledger is stored only when the user adds or removes a trade.
  const unsaved = useRef<{ key: string; updates: LedgerUpdate[] }>({ key: storageKey, updates: [] })
  const pendingFor = (key: string) => unsaved.current.key === key ? unsaved.current.updates : []
  /** The one write path. Returns whether the browser actually stored the change. */
  const setTransactions = (update: LedgerUpdate): boolean => {
    if (preview) return false
    const result = commitLedger(guestPreferences.load(storageKey), pendingFor(storageKey), update,
      records => guestPreferences.save(storageKey, records))
    unsaved.current = { key: storageKey, updates: result.unsaved }
    setSaveError(!result.saved)
    setState({ key: storageKey, transactions: result.transactions, unreadable: result.unreadable })
    return result.saved
  }
  // A trade recorded in another tab shows up here too; edits still waiting to be stored stay on screen.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey) setState({ key: storageKey, ...commitLedger(guestPreferences.load(storageKey), pendingFor(storageKey)) })
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [storageKey])
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const { holdings, errors } = useMemo(() => buildHoldings(transactions), [transactions])

  const openKeys = holdings.filter(item => item.quantity > 0).map(item => item.key).join('|')
  useEffect(() => {
    if (!live) return
    let active = true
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
          : { price: data.quote.close, change: data.quote.change, date: data.quote.tradingDate, delayed: data.status === 'stale' })
      // A failed re-read keeps the older price and its date on screen.
      const keep = () => { if (active) setQuotes(previous => ({ ...previous, [holding.key]: previous[holding.key]?.date ? previous[holding.key] : noQuote })) }
      const read = (attempt: number) => void load().then(
        quote => { if (!active) return; if (quote.date) setQuotes(previous => ({ ...previous, [holding.key]: quote })); else keep() },
        error => {
          const wait = active ? retryDelayMs(error, attempt, rateLimitWaitMs()) : null
          if (wait === null) keep()
          else timers.push(window.setTimeout(() => read(attempt + 1), wait))
        })
      read(0)
    }
    return () => { active = false; timers.forEach(timer => window.clearTimeout(timer)) }
    // Price again only when the set of open positions or the benchmark day changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKeys, live, asOf])

  // Owner-only Toss trades change prices only: quantities and average costs come from the ledger alone.
  const trades = useLiveTrades(live && !preview ? holdings.filter(item => item.quantity > 0).map(item => item.symbol) : [])
  const shown = useMemo(() => Object.fromEntries(Object.entries(quotes).map(([key, quote]) => {
    const holding = holdings.find(item => item.key === key)
    const selected = holding && selectQuote(holding.market, quote.price !== null && quote.date
      ? { price: quote.price, change: quote.change, changePercent: null, tradingDate: quote.date } : undefined, trades.trades.get(holding.symbol), trades.krPrevious)
    return [key, selected?.live ? { price: selected.price, change: selected.change ?? null, date: selected.tradingDate, live: selected.live.observedAt } : quote]
  })), [quotes, holdings, trades])

  const prices = useMemo(() => Object.fromEntries(Object.entries(shown).map(([key, quote]) => [key, quote.price])), [shown])
  const valued = useMemo(() => valueHoldings(holdings, prices), [holdings, prices])
  // Confirmed closes only, for figures that are stored per trading day.
  const closeValued = useMemo(() => valueHoldings(holdings, Object.fromEntries(Object.entries(quotes).map(([key, quote]) => [key, quote.price]))), [holdings, quotes])
  const totals = useMemo(() => totalsByCurrency(valued), [valued])
  const dayChange = useMemo(() => dayChangeByCurrency(valued,
    Object.fromEntries(Object.entries(shown).map(([key, quote]) => [key, quote.change]))), [valued, shown])
  return { transactions, setTransactions, saveError, unreadable: preview ? 0 : current.unreadable.length, holdings, errors, prices, quoted: shown, closes: quotes, closeValued, valued, totals, dayChange }
}

// "+ 거래 기록" on a stock page hands the stock to the portfolio's trade sheet through session storage.
const prefillKey = 'finance.portfolio.prefill'
export type QueuedTrade = { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; currency: 'KRW' | 'USD'
  account?: PortfolioAccount; side?: 'buy' | 'sell' }
export const tradeQueuedEvent = 'finance:trade-queued'
export function queueTrade(stock: QueuedTrade) {
  try { sessionStorage.setItem(prefillKey, JSON.stringify(stock)) } catch { /* the sheet simply opens empty */ }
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
