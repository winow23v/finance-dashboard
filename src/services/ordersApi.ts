// The limit orders of one account, read from and written to the server. Nothing is kept in browser storage, and a failed
// read is never presented as "no orders".
import { fetchForMember, memberDataEpoch } from './memberTransport.ts'
import { onMemberDataReset } from './requestCache.ts'
import { OrderError, parseOrdersView, type OrderKind, type OrdersView } from './orders.ts'

export type OrdersState = { data?: OrdersView; failed: boolean; readAt: number }
type Entry = { state: OrdersState; pending?: Promise<void>; ticket: number }

const empty: OrdersState = { failed: false, readAt: 0 }
const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const emit = () => { for (const listener of listeners) listener() }
onMemberDataReset(() => { entries.clear(); emit() })

const keyOf = (userId: string, kind: OrderKind, account: string) => [userId, kind, account].join('|')
export const ordersState = (userId: string, kind: OrderKind, account: string): OrdersState => entries.get(keyOf(userId, kind, account))?.state ?? empty
export function subscribeOrders(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }

async function refusal(response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown } | null
  return new OrderError(typeof body?.code === 'string' ? body.code : 'UNKNOWN')
}

/** Reads the account's orders. `force` starts a new read even while one is running; only the newest answer is kept. */
export function loadOrders(userId: string, kind: OrderKind, account: string, force = false): Promise<void> {
  const key = keyOf(userId, kind, account)
  let entry = entries.get(key)
  if (!entry) { entry = { state: empty, ticket: 0 }; entries.set(key, entry) }
  if (entry.pending && !force) return entry.pending
  const current = entry
  const mine = ++current.ticket
  const epoch = memberDataEpoch()
  const fresh = () => epoch === memberDataEpoch() && entries.get(key) === current && current.ticket === mine
  const request = (async () => {
    try {
      const response = await fetchForMember(userId, `/api/v1/orders/${kind}/${account}`, { method: 'GET' })
      if (!response.ok) throw await refusal(response)
      const data = parseOrdersView(await response.json())
      if (fresh()) current.state = { data, failed: false, readAt: Date.now() }
    } catch {
      if (fresh()) current.state = { ...current.state, failed: true }
    } finally {
      if (fresh()) { current.pending = undefined; emit() }
    }
  })()
  current.pending = request
  return request
}

export type LimitOrderInput = { market: 'KR' | 'US'; exchange: string; symbol: string; name?: string; side: 'buy' | 'sell'; quantity: number; limitPrice: number; memo?: string }

/** `requestId` identifies one intent: sending it again registers nothing more. */
export async function placeOrder(userId: string, kind: OrderKind, account: string, requestId: string, order: LimitOrderInput): Promise<void> {
  try {
    const response = await fetchForMember(userId, `/api/v1/orders/${kind}/${account}`, {
      method: 'POST', body: JSON.stringify({ requestId, ...order }), headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw await refusal(response)
  } catch (error) {
    throw error instanceof OrderError ? error : new OrderError('UNKNOWN')
  } finally {
    // Accepted, refused or unknown: what is stored now decides what the screen shows.
    void loadOrders(userId, kind, account, true)
  }
}

export async function cancelOrder(userId: string, kind: OrderKind, account: string, orderId: string): Promise<void> {
  try {
    const response = await fetchForMember(userId, `/api/v1/orders/${orderId}`, { method: 'DELETE' })
    if (!response.ok) throw await refusal(response)
  } catch (error) {
    throw error instanceof OrderError ? error : new OrderError('UNKNOWN')
  } finally {
    void loadOrders(userId, kind, account, true)
  }
}
