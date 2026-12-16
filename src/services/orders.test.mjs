import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endedSince, limitGate, missingFills, nextSessionChange, orderMessage, orderNote, parseOrdersView, reservedShares, reserveEstimate, validityText, OrderError } from './orders.ts'

const now = Date.parse('2026-12-15T01:00:00Z')
const open = { phase: 'regular', known: true, closesAt: '2026-12-15T06:20:00Z', nextOpen: null, expiresAt: '2026-12-15T11:00:00Z' }
const row = (extra = {}) => ({ id: 'o1', kind: 'paper', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side: 'sell', quantity: 3, limitPrice: 70000,
  status: 'open', reservedKrw: 0, reservedQuantity: 3, placedAt: '2026-12-15T00:30:00Z', expiresAt: '2026-12-15T11:00:00Z', ...extra })
const view = parseOrdersView({ orders: [row()], reservedKrw: 100_000, serverTime: '2026-12-15T01:00:00Z', sessions: { KR: open, US: { phase: null, known: true } }, trading: { allowed: true } })
const gate = extra => limitGate({ view, now, stock: { market: 'KR' }, side: 'buy', quantity: '2', price: '68000', sellable: 5, availableKrw: 200_000, rate: 1, saving: false, ...extra })

test('a malformed response is refused rather than read as "no orders"', () => {
  assert.throws(() => parseOrdersView({ reservedKrw: 0, serverTime: '' }))
  assert.throws(() => parseOrdersView({ orders: [row({ status: 'done' })], reservedKrw: 0, serverTime: '' }))
})

test('only open sell orders of the same stock reserve shares', () => {
  const orders = parseOrdersView({ orders: [row(), row({ id: 'o2', status: 'filled' }), row({ id: 'o3', side: 'buy', reservedQuantity: 0 }), row({ id: 'o4', symbol: '000660' })], reservedKrw: 0, serverTime: '' }).orders
  assert.equal(reservedShares(orders, { market: 'KR', exchange: 'XKRX', symbol: '005930' }), 3)
})

test('the reservation estimate rounds up to the won and needs a rate', () => {
  assert.equal(reserveEstimate(3, 190.25, 1450), 827588)
  assert.equal(reserveEstimate(10, 10000, 1), 100000)
  assert.equal(reserveEstimate(3, 190.25, null), null)
})

test('the gate judges session, price, quantity and what is available after reservations', () => {
  assert.deepEqual(gate({}), { ok: true, label: '지정가 매수 주문', reason: '' })
  assert.equal(gate({ quantity: '3' }).label, '주문 가능 현금 초과')
  assert.equal(gate({ side: 'sell', quantity: '6' }).label, '매도 가능 수량 초과')
  assert.equal(gate({ side: 'sell', quantity: '5' }).ok, true)
  assert.equal(gate({ price: '' }).label, '지정가 입력 필요')
  assert.equal(gate({ price: '68000.5' }).label, '지정가 확인 필요')
  assert.equal(gate({ quantity: '1.5' }).label, '수량 입력 필요')
  assert.equal(gate({ stock: { market: 'US' } }).label, '거래시간 외')
  assert.equal(gate({ markets: 'US' }).label, '선택하지 않은 시장')
  assert.equal(gate({ now: Date.parse('2026-12-15T06:20:00Z') }).label, '거래시간 외')
  assert.equal(gate({ endsAt: '2026-12-15T00:59:00Z' }).label, '거래 종료')
  assert.equal(gate({ view: undefined }).ok, false)
  assert.equal(gate({ view: { ...view, trading: { allowed: false, reason: 'not-permitted' } } }).label, '거래 권한 없음')
})

test('validity is the day order end, capped by the end of a challenge', () => {
  assert.equal(validityText(view.sessions.KR), '당일 · 2026-12-15 20:00(KST)까지')
  assert.equal(validityText(view.sessions.KR, '2026-12-15T07:00:00Z'), '당일 · 2026-12-15 16:00(KST)까지')
  assert.equal(validityText(view.sessions.US), null)
})

test('the next read is due at the nearest session boundary ahead of the server clock', () => {
  assert.equal(nextSessionChange(view, 0), Date.parse(open.closesAt) - now)
  const before = { ...view, sessions: { KR: { ...open, phase: null, closesAt: null, nextOpen: '2026-12-15T01:30:00Z' }, US: view.sessions.US } }
  assert.equal(nextSessionChange(before, 60_000), 29 * 60_000)
  assert.equal(nextSessionChange(before, 31 * 60_000), null)
})

test('only orders seen waiting before are announced as filled or expired', () => {
  const before = view.orders
  assert.deepEqual(endedSince(before, [{ ...before[0], status: 'filled' }]).map(order => order.status), ['filled'])
  assert.deepEqual(endedSince(before, [{ ...before[0], status: 'cancelled' }]), [])
  assert.deepEqual(endedSince([], [{ ...before[0], status: 'filled' }]), [])
})

test('a fill already there at the first read still marks the account as behind', () => {
  const orders = [{ ...view.orders[0], status: 'filled', tradeId: 't1' }, { ...view.orders[0], id: 'o2' }]
  assert.deepEqual(endedSince([], orders), [])
  assert.deepEqual(missingFills(orders, new Set()), ['t1'])
  assert.deepEqual(missingFills(orders, new Set(['t1'])), [])
})

test('notes and messages name the reason', () => {
  assert.match(orderNote({ ...view.orders[0], waitReason: 'FX_SHORTFALL' }), /환율/)
  assert.equal(orderNote({ ...view.orders[0], status: 'cancelled', reason: 'ACCOUNT_RESET' }), '계좌 초기화로 취소')
  assert.equal(orderNote(view.orders[0]), null)
  assert.match(orderMessage(new OrderError('ORDER_FILLED')), /이미 체결/)
  assert.match(orderMessage(new Error('?')), /처리 여부를 확인하지 못했습니다/)
})

test('quick quantity never reserves more than the cash available', async () => {
  const { maxReservableQuantity, reserveEstimate } = await import('./orders.ts')
  for (const [cash, price, rate] of [[1_000_000, 72_400, 1], [1_000_000, 228.37, 1382.5], [999, 1000, 1], [1000, 1000, 1], [5_000_000, 0.0001234, 1382.51]]) {
    const count = maxReservableQuantity(cash, price, rate)
    assert.ok(count === 0 || reserveEstimate(count, price, rate) <= cash)
    assert.ok(reserveEstimate(count + 1, price, rate) > cash)
  }
  assert.equal(maxReservableQuantity(1000, 0, 1), 0)
  assert.equal(maxReservableQuantity(1000, 10, null), 0)
  for (const price of [1e-309, 5e-324, 1e-12, Infinity, NaN]) assert.equal(maxReservableQuantity(1_000_000, price, 1), price === 1e-12 ? maxReservableQuantity(1_000_000, price, 1) : 0)
  assert.equal(maxReservableQuantity(Infinity, 10, 1), 0)
})
