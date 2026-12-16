import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { endedSince, isActive, type Order, type OrderKind } from '../../services/orders'
import { loadOrders, ordersState, subscribeOrders, type OrdersState } from '../../services/ordersApi'

const none: OrdersState = { failed: false, readAt: 0 }

/**
 * The orders of one account. Read on mount and when the tab comes back; while something is waiting, read again every
 * half minute (the pace of the server's fill engine). A fill seen here reloads the account through `onFilled`.
 */
export function useOrders(userId: string | undefined, kind: OrderKind, account: string | undefined, onFilled: () => void) {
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
    if (ended.some(order => order.status === 'filled')) filled.current()
  }, [state.data, account])
  return state
}
