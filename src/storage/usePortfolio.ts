import { useEffect, useMemo, useState } from 'react'
import { guestPreferences } from './guestStorage'
import { buildHoldings, dayChangeByCurrency, parseTransactions, totalsByCurrency, valueHoldings, type Transaction } from '../services/portfolio'
import { readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'

/** 'real' is the actual ledger; 'paper' is a separate practice account that is never added to real totals. */
export type PortfolioAccount = 'real' | 'paper'

// Storage stays behind this key function so a Supabase-backed repository can replace it without touching the screens.
export const portfolioStorageKey = (account: PortfolioAccount, userId?: string) =>
  (account === 'paper' ? 'finance.portfolio.paper' : 'finance.portfolio') + (userId ? '.' + userId : '')

type Quote = { price: number | null; change: number | null }

// `preview` = fixed sample trades shown read-only: never loaded from or written to storage.
export function usePortfolio({ account = 'real', userId, live, preview }: { account?: PortfolioAccount; userId?: string; live: boolean; preview?: Transaction[] }) {
  const storageKey = portfolioStorageKey(account, userId)
  const [state, setState] = useState(() => ({ key: storageKey, transactions: parseTransactions(guestPreferences.load(storageKey)) }))
  // Switching account or user reloads that ledger instead of writing the previous one under the new key.
  const stored = state.key === storageKey ? state.transactions : parseTransactions(guestPreferences.load(storageKey))
  if (state.key !== storageKey) setState({ key: storageKey, transactions: stored })
  const transactions = preview ?? stored
  const setTransactions = (update: (previous: Transaction[]) => Transaction[]) => {
    if (preview) return
    setState(previous => ({ key: storageKey, transactions: update(previous.key === storageKey ? previous.transactions : stored) }))
  }
  const [saveError, setSaveError] = useState(false)
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const { holdings, errors } = useMemo(() => buildHoldings(transactions), [transactions])

  useEffect(() => {
    if (state.key === storageKey) setSaveError(!guestPreferences.save(storageKey, state.transactions))
  }, [state, storageKey])
  const openKeys = holdings.filter(item => item.quantity > 0).map(item => item.key).join('|')
  useEffect(() => {
    if (!live) return
    let active = true
    for (const holding of holdings.filter(item => item.quantity > 0)) {
      const load: Promise<Quote> = holding.market === 'KR'
        ? readKrxStockHistory(holding.symbol).then(data => ({ price: data.quote?.price ?? null, change: data.quote?.change ?? null }))
        : readUsStockHistory(holding.symbol).then(data => data.status === 'unavailable' ? { price: null, change: null }
          : { price: data.quote.close, change: data.quote.change })
      void load.then(quote => { if (active) setQuotes(previous => ({ ...previous, [holding.key]: quote })) },
        () => { if (active) setQuotes(previous => ({ ...previous, [holding.key]: { price: null, change: null } })) })
    }
    return () => { active = false }
    // Re-price only when the set of open positions changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKeys, live])

  const prices = useMemo(() => Object.fromEntries(Object.entries(quotes).map(([key, quote]) => [key, quote.price])), [quotes])
  const valued = useMemo(() => valueHoldings(holdings, prices), [holdings, prices])
  const totals = useMemo(() => totalsByCurrency(valued), [valued])
  const dayChange = useMemo(() => dayChangeByCurrency(valued,
    Object.fromEntries(Object.entries(quotes).map(([key, quote]) => [key, quote.change]))), [valued, quotes])
  return { transactions, setTransactions, saveError, holdings, errors, prices, quoted: quotes, valued, totals, dayChange }
}

// "+ 거래 기록" on a stock page hands the stock to the portfolio's trade sheet through session storage.
const prefillKey = 'finance.portfolio.prefill'
export type QueuedTrade = { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; currency: 'KRW' | 'USD' }
export function queueTrade(stock: QueuedTrade) {
  try { sessionStorage.setItem(prefillKey, JSON.stringify(stock)) } catch { /* the sheet simply opens empty */ }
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
