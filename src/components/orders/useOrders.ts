import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { endedSince, isActive, missingFills, nextSessionChange, type Order, type OrderKind } from '../../services/orders'
import { loadOrders, ordersState, subscribeOrders, type OrdersState } from '../../services/ordersApi'

const none: OrdersState = { failed: false, readAt: 0 }

/**
 * The orders of one account. Read on mount and when the tab comes back; while something is waiting, read again every
 * half minute (the pace of the server's fill engine). A filled order whose trade is not among `trades` reloads the account
 * through `onFilled`, once per trade. `trades` is undefined while the account itself is being read: that read may predate the fill.
 */
export function useOrders(userId: string | undefined, kind: OrderKind, account: string | undefined,
  trades: readonly { id: string }[] | undefined, onFilled: () => void) {
  const state = useSyncExternalStore(subscribeOrders, () => userId && account ? ordersState(userId, kind, account) : none)
  useEffect(() => {
    if (!userId || !account) return
    const load = () => { void loadOrders(userId, kind, account) }
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [userId, kind, account])
  const waiting = !!state.data?.orders.some(isActive)
  useEffect(() => {
    if (!userId || !account || !waiting) return
    const timer = window.setInterval(() => { if (!document.hidden) void loadOrders(userId, kind, account) }, 30_000)
    return () => window.clearInterval(timer)
  }, [userId, kind, account, waiting])

  // With nothing waiting there is no polling, but the sessions the order form is judged by still change at their boundaries.
  useEffect(() => {
    if (!userId || !account || !state.data) return
    const wait = nextSessionChange(state.data, Date.now() - state.readAt)
    if (wait === null) return
    const timer = window.setTimeout(() => { void loadOrders(userId, kind, account, true) }, Math.min(wait + 1000, 6 * 3_600_000))
    return () => window.clearTimeout(timer)
  }, [userId, kind, account, state.data, state.readAt])

  const seen = useRef<{ account?: string; orders: readonly Order[] }>({ orders: [] })
  const filled = useRef(onFilled)
  useEffect(() => { filled.current = onFilled })
  useEffect(() => {
    if (!state.data) return
    const before = seen.current.account === account ? seen.current.orders : []
    seen.current = { account, orders: state.data.orders }
    const ended = endedSince(before, state.data.orders)
    for (const order of ended) {
      const name = order.name ?? order.symbol
      if (order.status === 'filled') toast.success('주문이 체결되었습니다.', { description: name })
      else toast('주문 유효기간이 종료되었습니다.', { description: name })
    }
  }, [state.data, account])
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!state.data || !trades) return
    const missing = missingFills(state.data.orders, new Set(trades.map(trade => trade.id))).filter(id => !asked.current.has(id))
    if (!missing.length) return
    for (const id of missing) asked.current.add(id)
    filled.current()
  }, [state.data, trades])
  return state
}
