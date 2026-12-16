// Limit-order routes and the fill engine, with the database stood in for: what the server decides (session, expiry, quote,
// rate, permission) and what it passes on. The ledger rules are tested on PostgreSQL in ops/supabase/test-orders.py.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { createMembership } from './membership-provider.mjs'
import { createOrderEngine, dayOrderWindow } from './order-provider.mjs'
import { buildApp } from './server.mjs'

const alice = '00000000-0000-4000-8000-000000000002'
const auth = { authorization: 'Bearer alice.' + Buffer.from(JSON.stringify({ sub: alice, iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated',
  role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.signature' }
const kst = text => Date.parse(text + '+09:00')
const calendar = createKrxCalendar()
const isoOf = text => new Date(kst(text)).toISOString()
let now = kst('2026-12-15T10:00:00')
let calls = []
let answers = {}
let quotes = []
let rates = [{ observationDate: '2026-12-14', rate: 1450 }]
const toss = { enabled: true, configured: true,
  async quotes(symbols) { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) } }
const fx = { async history() { return { points: rates, source: { name: 'Frankfurter v2' } } } }
const account = randomUUID()
const orderId = randomUUID()
const stored = (extra = {}) => ({ order: { id: orderId, status: 'accepted', ...extra } })
const quote = (symbol, price, at, currency = 'KRW') => ({ symbol, price, observedAt: new Date(at).toISOString(), currency })

let app
before(async () => {
  const membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: randomUUID(),
    fetchImpl: async (url, request) => {
      if (url.pathname === '/auth/v1/user') return Response.json({ id: alice, email: 'a@example.test', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } })
      if (url.pathname === '/rest/v1/finance_members') return Response.json([{ user_id: alice, email: 'a@example.test', status: 'approved' }])
      const operation = /^\/rest\/v1\/rpc\/finance_order_(\w+)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      calls.push({ operation, args: JSON.parse(request.body) })
      return Response.json(answers[operation] ?? {})
    },
  })
  app = await buildApp({ logger: false, membership, fx, toss, memberRateLimit: 10_000, challengeClock: () => now, challengeFills: true })
})
after(async () => { await app?.close() })
const reset = () => {
  calls = []; answers = { place: stored() }; now = kst('2026-12-15T10:00:00')
  quotes = [quote('005930', 70_000, now), quote('AAPL', 200, now, 'USD')]
  rates = [{ observationDate: '2026-12-14', rate: 1450 }]
}
let sender = 0
const send = (method, url, payload) => app.inject({ method, url, headers: auth, remoteAddress: `10.2.${(++sender >> 8) & 255}.${sender & 255}`, ...(payload && { payload }) })
const place = (extra = {}, kind = 'paper') => send('POST', `/api/v1/orders/${kind}/${account}`,
  { requestId: randomUUID(), market: 'KR', symbol: '005930', side: 'buy', quantity: 3, limitPrice: 68_000, ...extra })

test('a day order ends with the last supported session of its exchange-local day', () => {
  assert.equal(dayOrderWindow('KR', kst('2026-12-15T10:00:00'), calendar).expiresAt, kst('2026-12-15T20:00:00'))
  // 01:00 KST on the 16th is still the New York session of the 15th, which ends at 10:00 KST on the 16th: not KST midnight.
  assert.equal(dayOrderWindow('US', kst('2026-12-16T01:00:00'), calendar).expiresAt, kst('2026-12-16T10:00:00'))
  // Early close on Dec 24: the after-market ends 17:00 ET.
  assert.equal(dayOrderWindow('US', kst('2026-12-25T01:00:00'), calendar).expiresAt, kst('2026-12-25T07:00:00'))
  assert.equal(dayOrderWindow('KR', kst('2026-12-15T15:40:00'), calendar), null)
  assert.equal(dayOrderWindow('KR', kst('2026-12-19T10:00:00'), calendar), null)
  assert.equal(dayOrderWindow('KR', kst('2027-03-03T10:00:00'), calendar), null)
})

test('placing passes on the server session, expiry and member; the request cannot set them', async () => {
  reset()
  const response = await place()
  assert.equal(response.statusCode, 200)
  const [call] = calls
  assert.equal(call.operation, 'place')
  assert.equal(call.args.member_id, alice)
  assert.equal(call.args.spec.expiresAt, isoOf('2026-12-15T20:00:00'))
  assert.equal(call.args.spec.windowOpen, isoOf('2026-12-15T09:00:00'))
  assert.equal(call.args.spec.windowClose, isoOf('2026-12-15T15:20:00'))
  assert.equal('fxRate' in call.args.spec, false)
  calls = []
  for (const extra of [{ expiresAt: '2030-01-01T00:00:00Z' }, { status: 'filled' }, { fillPrice: 1 }]) assert.equal((await place(extra)).statusCode, 400, JSON.stringify(extra))
  assert.equal(calls.length, 0)
})

test('a dollar order carries the reference rate, and is not accepted without one', async () => {
  reset()
  now = kst('2026-12-15T23:45:00')
  assert.equal((await place({ market: 'US', symbol: 'AAPL', limitPrice: 190.25 })).statusCode, 200)
  assert.equal(calls[0].args.spec.fxRate, 1450)
  assert.equal(calls[0].args.spec.fxDate, '2026-12-14')
  calls = []; rates = []
  const refused = await place({ market: 'US', symbol: 'AAPL', limitPrice: 190.25 })
  assert.deepEqual([refused.statusCode, refused.json().code], [503, 'FX_UNAVAILABLE'])
  assert.equal(calls.length, 0)
})

test('outside a session, on a holiday or without a published calendar nothing is accepted', async () => {
  reset()
  for (const [when, code] of [['2026-12-15T15:40:00', 'MARKET_CLOSED'], ['2026-12-19T10:00:00', 'MARKET_CLOSED'], ['2027-03-03T10:00:00', 'CALENDAR_UNAVAILABLE']]) {
    now = kst(when)
    assert.equal((await place()).json().code, code, when)
  }
  assert.equal(calls.length, 0)
})

test('a session that closes while the quote is fetched refuses the order', async () => {
  reset()
  now = kst('2026-12-15T19:59:59')
  const original = toss.quotes
  toss.quotes = async () => { now = kst('2026-12-15T20:00:01'); return [quote('005930', 70_000, now)] }
  try { assert.equal((await place()).json().code, 'MARKET_CLOSED') } finally { toss.quotes = original }
  assert.equal(calls.length, 0)
})

test('price and quantity are validated before anything is stored', async () => {
  reset()
  for (const extra of [{ quantity: 0 }, { quantity: 1.5 }, { quantity: '3' }, { quantity: true }, { limitPrice: 0 }, { limitPrice: -1 }, { limitPrice: 68_000.5 },
    { limitPrice: '68000' }, { market: 'US', symbol: 'AAPL', limitPrice: 190.123456 }, { symbol: '12' }]) {
    assert.equal((await place(extra)).statusCode, 400, JSON.stringify(extra))
  }
  assert.equal(calls.length, 0)
})

test('a symbol the quote provider cannot answer for is not accepted', async () => {
  reset()
  assert.equal((await place({ symbol: '999999' })).json().code, 'QUOTE_UNAVAILABLE')
  quotes = null
  assert.equal((await place()).json().code, 'QUOTE_UNAVAILABLE')
  assert.equal(calls.length, 0)
})

test('a stored rejection answers as the refusal it is', async () => {
  reset()
  answers.place = stored({ status: 'rejected', reason: 'INSUFFICIENT_CASH' })
  const response = await place()
  assert.deepEqual([response.statusCode, response.json().code], [409, 'INSUFFICIENT_CASH'])
  answers.place = { error: 'ACCOUNT_NOT_FOUND' }
  assert.equal((await place()).statusCode, 404)
  answers.place = { error: 'SOMETHING_NEW' }
  assert.equal((await place()).statusCode, 503)
})

test('listing reports sessions and permission; cancelling names the verified member', async () => {
  reset()
  answers.list = { orders: [], reservedKrw: 0 }
  const listed = await send('GET', `/api/v1/orders/challenge/${account}`)
  assert.equal(listed.statusCode, 200)
  assert.equal(listed.json().sessions.KR.phase, 'regular')
  assert.equal(listed.json().sessions.KR.expiresAt, isoOf('2026-12-15T20:00:00'))
  assert.deepEqual(listed.json().trading, { allowed: true, reason: null })
  assert.equal((await send('GET', `/api/v1/orders/real/${account}`)).statusCode, 400)
  answers.cancel = stored({ status: 'cancelled' })
  assert.equal((await send('DELETE', `/api/v1/orders/${orderId}`)).statusCode, 200)
  assert.deepEqual(calls.at(-1), { operation: 'cancel', args: { member_id: alice, target: orderId } })
  answers.cancel = { error: 'ORDER_FILLED' }
  assert.deepEqual((await send('DELETE', `/api/v1/orders/${orderId}`)).json(), { code: 'ORDER_FILLED' })
})

test('the routes need a signed-in member', async () => {
  const response = await app.inject({ method: 'GET', url: `/api/v1/orders/paper/${account}` })
  assert.equal(response.statusCode, 401)
})

// ---- Engine ----
function engineWith({ due = [], rows = [], history = { points: [{ observationDate: '2026-12-14', rate: 1450 }] }, allowed = () => true, fail } = {}) {
  const seen = { due: 0, quotes: [], fills: [], rate: 0 }
  let time = kst('2026-12-15T10:00:00')
  const state = { due, rows, fail }
  const engine = createOrderEngine({
    membership: { async orders(operation, args) {
      if (operation === 'due') { seen.due++; if (state.fail) throw new Error('db down'); return state.due }
      seen.fills.push(args)
      return { order: { status: 'filled' } }
    } },
    toss: { enabled: true, configured: true, async quotes(symbols) { seen.quotes.push(symbols); if (!state.rows) throw new Error('down'); return state.rows } },
    rateHistory: async () => { seen.rate++; return history },
    mayTrade: allowed, calendar, clock: () => time,
  })
  return { engine, seen, state, at: value => { time = value }, pass: ms => { time += ms } }
}
const order = (extra = {}) => ({ id: randomUUID(), userId: alice, kind: 'paper', market: 'KR', exchange: 'XKRX', symbol: '005930', side: 'buy', limitPrice: 68_000,
  placedAt: isoOf('2026-12-15T09:30:00'), ...extra })
const t0 = kst('2026-12-15T10:00:00')

test('engine: fills a buy at or below its limit and a sell at or above it, at the observed price', async () => {
  for (const [side, price, fills] of [['buy', 68_100, 0], ['buy', 68_000, 1], ['buy', 67_500, 1], ['sell', 67_900, 0], ['sell', 68_000, 1], ['sell', 69_000, 1]]) {
    const { engine, seen } = engineWith({ due: [order({ side })], rows: [quote('005930', price, t0 - 5000)] })
    await engine.run()
    assert.equal(seen.fills.length, fills, `${side} ${price}`)
    if (fills) assert.equal(seen.fills[0].fill.price, price)
  }
})

test('engine: one quote per symbol however many orders wait on it', async () => {
  const { engine, seen } = engineWith({ due: [order(), order({ side: 'sell' }), order(), order({ symbol: '000660' })], rows: [] })
  await engine.run()
  assert.deepEqual(seen.quotes, [['000660', '005930']])
})

test('engine: a stale, earlier-than-the-order, wrong-currency or missing quote fills nothing', async () => {
  const cases = [
    [quote('005930', 60_000, t0 - 121_000)],
    [quote('005930', 60_000, t0 + 60_000)],
    [quote('005930', 60_000, t0 - 5000, 'USD')],
    [{ symbol: '005930', price: 60_000, currency: 'KRW', observedAt: null }],
    [], null,
  ]
  for (const rows of cases) {
    const { engine, seen, state } = engineWith({ due: [order()] })
    state.rows = rows
    await engine.run()
    assert.equal(seen.fills.length, 0, JSON.stringify(rows))
  }
  const early = engineWith({ due: [order({ placedAt: new Date(t0 - 3000).toISOString() })], rows: [quote('005930', 60_000, t0 - 3000)] })
  await early.engine.run()
  assert.equal(early.seen.fills.length, 0)
})

test('engine: a price stamped within the clock tolerance of acceptance may predate the order and fills nothing', async () => {
  const skewed = engineWith({ due: [order({ placedAt: new Date(t0 - 2500).toISOString() })], rows: [quote('005930', 60_000, t0)] })
  await skewed.engine.run()
  assert.equal(skewed.seen.fills.length, 0)
})

test('engine: orders waiting for cash are tried after the others', async () => {
  const run = engineWith({ due: [order({ id: 'short', waitReason: 'CASH_SHORTFALL' }), order({ id: 'fresh' })], rows: [quote('005930', 60_000, t0)] })
  await run.engine.run()
  assert.deepEqual(run.seen.fills.map(item => item.target), ['fresh', 'short'])
})

test('engine: no quote is requested outside trading hours, without permission or without orders', async () => {
  const closed = engineWith({ due: [order()] })
  closed.at(kst('2026-12-15T15:40:00'))
  await closed.engine.run()
  const barred = engineWith({ due: [order()], allowed: () => false })
  await barred.engine.run()
  const empty = engineWith()
  await empty.engine.run()
  for (const item of [closed, barred, empty]) assert.deepEqual(item.seen.quotes, [])
})

test('engine: an after-market fill needs a trade from inside the after-market', async () => {
  const open = kst('2026-12-15T16:00:00')
  const before = engineWith({ due: [order()], rows: [quote('005930', 60_000, open)] })
  before.at(open + 30_000)
  await before.engine.run()
  assert.equal(before.seen.fills.length, 0)
  const inside = engineWith({ due: [order()], rows: [quote('005930', 60_000, open + 10_000)] })
  inside.at(open + 30_000)
  await inside.engine.run()
  assert.equal(inside.seen.fills.length, 1)
})

test('engine: a dollar order is filled with the rate of the moment, and not at all without one', async () => {
  const at = kst('2026-12-15T23:45:00')
  const usd = order({ market: 'US', symbol: 'AAPL', limitPrice: 210, placedAt: new Date(at - 600_000).toISOString() })
  const good = engineWith({ due: [usd], rows: [quote('AAPL', 205.5, at - 2000, 'USD')] })
  good.at(at)
  await good.engine.run()
  assert.equal(good.seen.fills[0].fill.fxRate, 1450)
  const none = engineWith({ due: [usd], rows: [quote('AAPL', 205.5, at - 2000, 'USD')], history: { points: [] } })
  none.at(at)
  await none.engine.run()
  assert.equal(none.seen.fills.length, 0)
})

test('engine: idles without orders until woken or the idle interval passes', async () => {
  const { engine, seen, pass } = engineWith()
  await engine.run(); pass(30_000); await engine.run(); pass(30_000); await engine.run()
  assert.equal(seen.due, 1)
  engine.wake(); await engine.run()
  assert.equal(seen.due, 2)
  pass(10 * 60_000); await engine.run()
  assert.equal(seen.due, 3)
})

test('engine: a fresh engine looks at once, which is how open orders are picked up after a restart', async () => {
  const { engine, seen } = engineWith({ due: [order()], rows: [quote('005930', 60_000, t0 - 1000)] })
  assert.equal((await engine.run()).filled, 1)
  assert.equal(seen.due, 1)
})

test('engine: passes do not overlap, and a database failure backs off and recovers', async () => {
  const { engine, seen, state, pass } = engineWith({ due: [order()], rows: [] })
  await Promise.all([engine.run(), engine.run(), engine.run()])
  assert.equal(seen.due, 1)
  state.fail = true
  await engine.run()
  assert.equal(seen.due, 2)
  pass(10_000); await engine.run()
  assert.equal(seen.due, 2)
  state.fail = false
  pass(30_000); await engine.run()
  assert.equal(seen.due, 3)
})
