// Preview only (VITE_DATA_MODE=sample): an in-memory stand-in for /api/v1/orders. It never fills anything and keeps no
// rules beyond the shape; the real rules are the server's and the database's.
type Row = Record<string, unknown>
let sequence = 0
const books = new Map<string, Row[]>()
const hour = 3_600_000
const iso = (offset: number) => new Date(Date.now() + offset).toISOString()
const row = (kind: string, extra: Row): Row => ({ id: 'sample-order-' + ++sequence, kind, orderType: 'limit', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자',
  side: 'buy', quantity: 2, limitPrice: 68_000, currency: 'KRW', status: 'open', reservedKrw: 136_000, reservedQuantity: 0, placedAt: iso(-hour), expiresAt: iso(5 * hour), ...extra })
function book(kind: string, account: string) {
  const key = kind + '|' + account
  if (!books.has(key)) books.set(key, [row(kind, {}),
    row(kind, { status: 'filled', quantity: 1, limitPrice: 72_000, reservedKrw: 72_000, fillPrice: 71_800, closedAt: iso(-2 * hour), placedAt: iso(-3 * hour) }),
    row(kind, { status: 'expired', reason: 'EXPIRED', symbol: '000660', name: 'SK하이닉스', quantity: 1, limitPrice: 170_000, reservedKrw: 170_000, closedAt: iso(-25 * hour), placedAt: iso(-30 * hour), expiresAt: iso(-25 * hour) })])
  return books.get(key)!
}
export function sampleOrders(route: string, method: string, body?: string): unknown {
  const account = /^\/api\/v1\/orders\/(paper|challenge)\/([^/]+)$/.exec(route)
  if (account) {
    const rows = book(account[1], account[2])
    if (method === 'POST') {
      const input = JSON.parse(body ?? '{}') as Row
      const buy = input.side === 'buy'
      const order = row(account[1], { ...input, currency: input.market === 'US' ? 'USD' : 'KRW', status: 'accepted', placedAt: iso(0),
        reservedKrw: buy ? Math.ceil((input.quantity as number) * (input.limitPrice as number) * (input.market === 'US' ? 1400 : 1)) : 0, reservedQuantity: buy ? 0 : input.quantity })
      rows.unshift(order)
      return { order }
    }
    const window = { phase: 'regular', known: true, closesAt: iso(3 * hour), nextOpen: null, expiresAt: iso(5 * hour) }
    return { orders: structuredClone(rows), reservedKrw: rows.reduce((sum, item) => sum + (['accepted', 'open'].includes(item.status as string) ? item.reservedKrw as number : 0), 0),
      serverTime: iso(0), sessions: { KR: window, US: window }, trading: { allowed: true, reason: null } }
  }
  const id = /^\/api\/v1\/orders\/([^/]+)$/.exec(route)?.[1]
  if (id && method === 'DELETE') for (const rows of books.values()) {
    const order = rows.find(item => item.id === id)
    if (order) { Object.assign(order, { status: 'cancelled', reason: 'USER_CANCELLED', closedAt: iso(0) }); return { order: structuredClone(order) } }
  }
  return undefined
}
