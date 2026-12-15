// Challenge routes with the database stood in for: what the server decides (clock, session, price, rate, calendar) and what it
// passes on. The ledger rules themselves are tested against the real migration in challenge-db.test.mjs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { createMembership } from './membership-provider.mjs'
import { buildApp } from './server.mjs'

const alice = '00000000-0000-4000-8000-000000000002'
const auth = { authorization: 'Bearer alice.' + Buffer.from(JSON.stringify({ sub: alice, iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated',
  role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.signature' }
const kst = text => Date.parse(text + '+09:00')
let now = kst('2026-12-15T10:00:00')
let calls = []
let answers = {}
const challengeId = randomUUID()
const state = (extra = {}) => ({ id: challengeId, revision: 1, trades: [], status: 'active', ...extra })

let quotes = []
let candles = {}
let tossOn = true
const toss = { get enabled() { return tossOn }, configured: true,
  async quotes(symbols) { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) },
  async candles(symbol) { if (!candles[symbol]) throw new Error('none'); return { bars: candles[symbol] } } }
const fx = { async history() { return { points: [{ observationDate: '2026-12-14', rate: 1450 }], source: { name: 'Frankfurter v2' } } } }

let app
let membership
before(async () => {
  membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: randomUUID(),
    fetchImpl: async (url, request) => {
      if (url.pathname === '/auth/v1/user') return Response.json({ id: alice, email: 'a@example.test', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } })
      if (url.pathname === '/rest/v1/finance_members') return Response.json([{ user_id: alice, email: 'a@example.test', status: 'approved' }])
      const operation = /^\/rest\/v1\/rpc\/finance_challenge_(\w+)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      calls.push({ operation, args: JSON.parse(request.body) })
      const answer = answers[operation]
      return Response.json(typeof answer === 'function' ? answer(JSON.parse(request.body)) : answer ?? {})
    },
  })
  app = await buildApp({ logger: false, membership, fx, toss, memberRateLimit: 10_000, challengeClock: () => now, challengeFills: true })
})
after(async () => { await app?.close() })
const reset = () => { calls = []; answers = {}; quotes = []; candles = {}; tossOn = true }
const send = (method, url, payload) => app.inject({ method, url, headers: auth, ...(payload && { payload }) })
const join = (extra = {}) => send('POST', '/api/v1/challenge', { requestId: randomUUID(), weeks: 2, markets: 'KR_US', amount: 1_000_000, ...extra })
const buy = (extra = {}) => send('POST', `/api/v1/challenge/${challengeId}/trades`, { requestId: randomUUID(), market: 'KR', symbol: '005930', side: 'buy', quantity: 3, ...extra })
const quote = (symbol, price, observedAt, currency = 'KRW') => [{ symbol, price, observedAt: new Date(observedAt).toISOString(), currency }]

test('join starts at once: the end comes from the exchange calendar, the same for every weekday of a week', async () => {
  reset()
  answers.join = { challenge: state() }
  const ends = []
  for (const when of ['2026-12-14T07:00:00', '2026-12-16T13:00:00', '2026-12-18T23:30:00']) {
    now = kst(when)
    assert.equal((await join()).statusCode, 200)
    ends.push(calls.at(-1).args.ends)
  }
  assert.deepEqual(new Set(ends), new Set(['2026-12-24T18:00:00.000Z'])) // Dec 24 early close 13:00 ET
  assert.equal(calls.at(-1).args.first_week, '2026-12-14')
  assert.equal(calls.at(-1).args.amount, 1_000_000)
})

test('a join after the week closed counts the following week; one in the closing minutes keeps the short period', async () => {
  reset()
  answers.join = { challenge: state() }
  now = kst('2026-12-19T07:00:00') // Saturday after the Friday close
  await join({ weeks: 1 })
  assert.equal(calls.at(-1).args.first_week, '2026-12-21')
  assert.equal(calls.at(-1).args.ends, '2026-12-24T18:00:00.000Z') // Dec 24 13:00 ET (early close)
  now = kst('2026-12-19T05:30:00')
  await join({ weeks: 1 })
  assert.equal(calls.at(-1).args.first_week, '2026-12-14')
})

test('a challenge whose calendar is not published is not started', async () => {
  reset()
  now = kst('2026-12-15T10:00:00')
  const response = await join({ weeks: 4 }) // ends 2027-01-09: no KRX 2027 calendar
  assert.equal(response.statusCode, 409)
  assert.equal(response.json().code, 'CALENDAR_UNAVAILABLE')
  assert.equal(calls.length, 0)
  answers.join = { challenge: state() }
  assert.equal((await join({ weeks: 4, markets: 'US' })).statusCode, 200) // US 2027 is published
  answers.read = { current: state({ endsAt: '2026-12-24T18:00:00.000Z' }), history: [] }
  const running = (await send('GET', '/api/v1/challenge')).json()
  assert.deepEqual(running.remaining, { KR: 8, US: 8 }) // Dec 15 10:00 KST: today (open) through the 24th
  answers.read = { current: null, history: [] }
  const offers = (await send('GET', '/api/v1/challenge')).json().offers
  assert.deepEqual(offers.map(offer => offer.markets.KR_US), [true, true, false])
  assert.equal(offers[2].markets.US, true)
  assert.ok(offers[1].remainingDays.US > 0 && offers[1].remainingDays.KR > 0)
})

test('join rejects amounts, periods and markets outside the choices', async () => {
  reset()
  for (const bad of [{ amount: 1_234_567 }, { amount: '1000000' }, { weeks: 3 }, { weeks: '2' }, { markets: 'JP' }, { extra: 1 }]) {
    assert.equal((await join(bad)).statusCode, 400, JSON.stringify(bad))
  }
  assert.equal(calls.length, 0)
})

test('a trade is filled at the server price; the client cannot name one', async () => {
  reset()
  now = kst('2026-12-15T10:00:00')
  quotes = quote('005930', 71_200, now - 5000)
  answers.trade = { challenge: state() }
  assert.equal((await buy({ price: 1 })).statusCode, 400)
  assert.equal((await buy({ fee: 0 })).statusCode, 400)
  assert.equal((await buy({ quantity: '3' })).statusCode, 400)
  assert.equal((await buy({ quantity: 1.5 })).statusCode, 400)
  assert.equal(calls.length, 0)
  assert.equal((await buy()).statusCode, 200)
  const fill = calls[0].args.fill
  assert.equal(fill.price, 71_200)
  assert.equal(fill.currency, 'KRW')
  assert.equal(fill.priceObservedAt, new Date(now - 5000).toISOString())
  assert.equal(fill.fxRate, undefined)
})

test('no fill when the market is closed, the price is old, from before the open, or of another currency', async () => {
  reset()
  answers.trade = { challenge: state() }
  now = kst('2026-12-19T11:00:00') // Saturday
  quotes = quote('005930', 71_200, now - 1000)
  assert.equal((await buy()).json().code, 'MARKET_CLOSED')
  now = kst('2026-12-15T08:30:00') // before the 09:00 open
  assert.equal((await buy()).json().code, 'MARKET_CLOSED')
  now = kst('2026-12-15T10:00:00')
  quotes = quote('005930', 71_200, now - 10 * 60_000)
  assert.equal((await buy()).json().code, 'STALE_QUOTE')
  quotes = quote('005930', 71_200, kst('2026-12-14T15:30:00')) // yesterday's close
  assert.equal((await buy()).json().code, 'STALE_QUOTE')
  quotes = quote('005930', 71_200, now - 1000, 'USD')
  assert.equal((await buy()).json().code, 'QUOTE_UNAVAILABLE')
  quotes = quote('005930', 0, now - 1000)
  assert.equal((await buy()).json().code, 'QUOTE_UNAVAILABLE')
  quotes = quote('005930', 71_200, now + 60_000)
  assert.equal((await buy()).json().code, 'STALE_QUOTE')
  quotes = null // provider down
  assert.equal((await buy()).json().code, 'QUOTE_UNAVAILABLE')
  quotes = []
  assert.equal((await buy()).json().code, 'QUOTE_UNAVAILABLE')
  tossOn = false
  assert.equal((await buy()).json().code, 'QUOTE_UNAVAILABLE')
  assert.equal(calls.length, 0)
})

test('Korean trading in a year without a published KRX calendar is refused, never guessed', async () => {
  reset()
  now = kst('2027-01-05T10:00:00')
  quotes = quote('005930', 71_200, now - 1000)
  assert.equal((await buy()).json().code, 'CALENDAR_UNAVAILABLE')
  assert.equal(calls.length, 0)
})

test('US fill carries the reference rate it was converted at; holiday and early close are honoured', async () => {
  reset()
  answers.trade = { challenge: state() }
  now = kst('2026-12-15T23:40:00')
  quotes = quote('AAPL', 250.5, now - 2000, 'USD')
  assert.equal((await buy({ market: 'US', symbol: 'AAPL' })).statusCode, 200)
  assert.equal(calls[0].args.fill.fxRate, 1450)
  assert.equal(calls[0].args.fill.fxSource, 'Frankfurter v2')
  // 2026-12-24 closes at 13:00 ET (03:00 KST on the 25th); the 25th is a holiday
  now = kst('2026-12-25T03:30:00'); quotes = quote('AAPL', 250.5, now - 1000, 'USD')
  assert.equal((await buy({ market: 'US', symbol: 'AAPL' })).json().code, 'MARKET_CLOSED')
  now = kst('2026-12-25T23:40:00')
  assert.equal((await buy({ market: 'US', symbol: 'AAPL' })).json().code, 'MARKET_CLOSED')
})

test('abandon needs the explicit confirmation', async () => {
  reset()
  assert.equal((await send('POST', `/api/v1/challenge/${challengeId}/abandon`, { revision: 1 })).statusCode, 400)
  assert.equal((await send('POST', `/api/v1/challenge/${challengeId}/abandon`, { revision: 1, confirm: false })).statusCode, 400)
  answers.abandon = { challenge: state({ status: 'abandoned' }) }
  answers.due = []
  answers.detail = state({ status: 'abandoned', revision: 2 })
  const response = await send('POST', `/api/v1/challenge/${challengeId}/abandon`, { revision: 1, confirm: true })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().challenge.revision, 2)
})

test('sweep values each position at the close of the market\'s last session on or before the end, and only once at a time', async () => {
  reset()
  const endsAt = Date.parse('2026-12-19T06:00:00+09:00') // Friday 16:00 ET
  candles['005930'] = [{ tradingDate: '2026-12-18', close: 70_000, currency: 'KRW' }, { tradingDate: '2026-12-17', close: 69_000, currency: 'KRW' }]
  candles.AAPL = [{ tradingDate: '2026-12-18', close: 200, currency: 'USD' }, { tradingDate: '2026-12-17', close: 190, currency: 'USD' }]
  answers.due = [{ id: challengeId, status: 'finalizing', valueAt: new Date(endsAt).toISOString(), positions: [
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3 }, { market: 'US', exchange: 'XNAS', symbol: 'AAPL', currency: 'USD', quantity: 2 }] }]
  answers.settle = { challenge: state({ status: 'completed' }) }
  now = endsAt + 20 * 60_000
  const [one, two] = await Promise.all([app.challengeSweep(), app.challengeSweep()])
  assert.deepEqual(one, two)
  assert.equal(calls.filter(call => call.operation === 'due').length, 1)
  const settle = calls.find(call => call.operation === 'settle').args
  assert.deepEqual(settle.valuation.prices.map(item => [item.symbol, item.price, item.tradingDate]), [['005930', 70_000, '2026-12-18'], ['AAPL', 200, '2026-12-18']])
  assert.deepEqual(settle.valuation.fx, { rate: 1450, date: '2026-12-14', source: 'Frankfurter v2' })
  // The latest bar of the day is not there yet: nothing is settled with an older one.
  calls = []; candles.AAPL = [{ tradingDate: '2026-12-17', close: 190, currency: 'USD' }]
  assert.deepEqual(await app.challengeSweep(), { due: 1, settled: 0 })
  assert.equal(calls.filter(call => call.operation === 'settle').length, 0)
})

test('an unavailable store reads as unavailable, never as an empty challenge', async () => {
  reset()
  answers.read = null
  const response = await send('GET', '/api/v1/challenge')
  assert.ok(response.statusCode >= 500)
  answers.read = { current: null, history: 'x' }
  assert.ok((await send('GET', '/api/v1/challenge')).statusCode >= 500)
})

test('an abandoned challenge is valued at the close of the day it was abandoned, never a provisional or older bar', async () => {
  reset()
  const abandonedAt = kst('2026-12-15T11:00:00') // during the Korean session
  const item = { id: challengeId, status: 'abandoned', valueAt: new Date(abandonedAt).toISOString(), positions: [
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3 }] }
  answers.due = [item]
  answers.settle = { challenge: state({ status: 'abandoned' }) }
  candles['005930'] = [{ tradingDate: '2026-12-14', close: 100, currency: 'KRW' }, { tradingDate: '2026-12-15', close: 50, currency: 'KRW' }]
  now = kst('2026-12-15T14:00:00') // session still running: the 12-15 bar is provisional
  assert.deepEqual(await app.challengeSweep(), { due: 1, settled: 0 })
  now = kst('2026-12-15T15:35:00') // closed, but not yet 10 minutes
  assert.equal((await app.challengeSweep()).settled, 0)
  now = kst('2026-12-15T15:45:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  const price = calls.filter(call => call.operation === 'settle').at(-1).args.valuation.prices[0]
  assert.deepEqual([price.price, price.tradingDate], [50, '2026-12-15'])
  // abandoned on a weekend: the last close before it
  calls = []
  answers.due = [{ ...item, valueAt: new Date(kst('2026-12-19T12:00:00')).toISOString() }]
  candles['005930'].push({ tradingDate: '2026-12-18', close: 77, currency: 'KRW' })
  now = kst('2026-12-19T13:00:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.equal(calls.filter(call => call.operation === 'settle').at(-1).args.valuation.prices[0].tradingDate, '2026-12-18')
})

test('the session is judged when the quote arrives, not when the request did', async () => {
  reset()
  answers.trade = { challenge: state() }
  now = kst('2026-12-15T15:29:59')
  const slow = [...quote('005930', 71_200, now - 1000)]
  toss.quotes = async () => { now = kst('2026-12-15T15:30:02'); return slow }
  assert.equal((await buy()).json().code, 'MARKET_CLOSED')
  assert.equal(calls.length, 0)
  toss.quotes = async symbols => { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) }
})

test('abandoned before the session opens: the close before it, not the future close of that day', async () => {
  reset()
  const item = { id: challengeId, status: 'abandoned', valueAt: new Date(kst('2026-12-15T08:00:00')).toISOString(), positions: [
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3 }] }
  answers.due = [item]
  answers.settle = { challenge: state({ status: 'abandoned' }) }
  candles['005930'] = [{ tradingDate: '2026-12-14', close: 100, currency: 'KRW' }, { tradingDate: '2026-12-15', close: 50, currency: 'KRW' }]
  now = kst('2026-12-15T16:00:00') // the 15th has closed and is available, but it is after the abandonment
  assert.equal((await app.challengeSweep()).settled, 1)
  const price = calls.find(call => call.operation === 'settle').args.valuation.prices[0]
  assert.deepEqual([price.price, price.tradingDate], [100, '2026-12-14'])
})

test('without the licence confirmation only the owner fills orders on Toss prices; others can still read their challenge', async () => {
  reset()
  const closed = await buildApp({ logger: false, membership, fx, toss, memberRateLimit: 10_000, challengeClock: () => now, challengeFills: false })
  try {
    answers.trade = { challenge: state() }
    answers.read = { current: null, history: [] }
    now = kst('2026-12-15T10:00:00')
    quotes = quote('005930', 71_200, now - 1000)
    const response = await closed.inject({ method: 'POST', url: `/api/v1/challenge/${challengeId}/trades`, headers: auth,
      payload: { requestId: randomUUID(), market: 'KR', symbol: '005930', side: 'buy', quantity: 3 } })
    assert.equal(response.statusCode, 403)
    assert.equal(response.json().code, 'QUOTES_NOT_PERMITTED')
    assert.equal(calls.length, 0)
    const view = (await closed.inject({ method: 'GET', url: '/api/v1/challenge', headers: auth })).json()
    assert.deepEqual(view.trading, { quotes: false, reason: 'not-permitted' })
  } finally { await closed.close() }
})
