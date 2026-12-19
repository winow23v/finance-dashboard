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
const state = (extra = {}) => ({ id: challengeId, revision: 1, trades: [], status: 'active', endsAt: '2027-02-01T00:00:00.000Z', ...extra })

let quotes = []
let candles = {}
let tossOn = true
const toss = { get enabled() { return tossOn }, configured: true,
  async quotes(symbols) { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) },
  async candles(symbol) { if (!candles[symbol]) throw new Error('none'); return { bars: candles[symbol] } } }
const fx = { async history() { return { points: [{ observationDate: '2026-12-14', rate: 1450 }, { observationDate: '2026-12-24', rate: 1450 }], source: { name: 'Frankfurter v2' } } } }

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
      // The trade route reads the stored end first; that read is not a ledger write and stays out of the call log.
      if (operation !== 'detail') calls.push({ operation, args: JSON.parse(request.body) })
      const answer = answers[operation]
      return Response.json(typeof answer === 'function' ? answer(JSON.parse(request.body)) : answer ?? {})
    },
  })
  app = await buildApp({ logger: false, membership, fx, toss, memberRateLimit: 10_000, challengeClock: () => now, challengeFills: true })
})
after(async () => { await app?.close() })
const reset = () => { calls = []; answers = { detail: state() }; quotes = []; candles = {}; tossOn = true }
// Each request comes from its own address so the per-IP allowance (60/min) of the boundary tests below is not shared.
let sender = 0
const send = (method, url, payload) => app.inject({ method, url, headers: auth, remoteAddress: `10.1.${(++sender >> 8) & 255}.${sender & 255}`, ...(payload && { payload }) })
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

test('a challenge given up with nothing executed is not listed as a past one', async () => {
  reset()
  const record = (id, status, tradeCount) => state({ id, status, tradeCount })
  answers.read = { current: null, history: [record('cancelled', 'abandoned', 0), record('given-up', 'abandoned', 2), record('finished', 'completed', 0)] }
  assert.deepEqual((await send('GET', '/api/v1/challenge')).json().history.map(item => item.id), ['given-up', 'finished'])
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
  now = kst('2026-12-15T08:30:00') // before the regular open: Korean pre-market is not offered
  assert.equal((await buy()).json().code, 'MARKET_CLOSED')
  now = kst('2026-12-15T08:55:00') // opening auction: nothing fills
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
  // 2026-12-24 closes at 13:00 ET (03:00 KST on the 25th); its after-market is short (to 17:00 ET = 07:00 KST) and the 25th is a holiday
  now = kst('2026-12-25T07:30:00'); quotes = quote('AAPL', 250.5, now - 1000, 'USD')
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
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3, lastBuyAt: '2026-12-10T01:00:00.000Z' }, { market: 'US', exchange: 'XNAS', symbol: 'AAPL', currency: 'USD', quantity: 2, lastBuyAt: '2026-12-10T15:00:00.000Z' }] }]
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
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3, lastBuyAt: '2026-12-10T01:00:00.000Z' }] }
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
  // the session CHANGES while the quote is fetched (regular close -> after-market): that fill is refused too
  now = kst('2026-12-16T03:59:59') // 13:59:59 ET is not it: use the US close 16:00 ET = 06:00 KST next day
  now = kst('2026-12-16T05:59:59')
  const us = [...quote('AAPL', 250.5, now - 1000, 'USD')]
  toss.quotes = async () => { now = kst('2026-12-16T06:00:02'); return us }
  assert.equal((await buy({ market: 'US', symbol: 'AAPL' })).json().code, 'MARKET_CLOSED')
  assert.equal(calls.length, 0)
  toss.quotes = async symbols => { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) }
})

test('abandoned before the session opens: the close before it, not the future close of that day', async () => {
  reset()
  const item = { id: challengeId, status: 'abandoned', valueAt: new Date(kst('2026-12-15T08:00:00')).toISOString(), positions: [
    { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3, lastBuyAt: '2026-12-10T01:00:00.000Z' }] }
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

// ---- v3.20.3 tradable windows ----
const fillAt = async (when, { market = 'KR', symbol = market === 'KR' ? '005930' : 'AAPL', age = 1000, observedAt, endsAt } = {}) => {
  reset()
  if (endsAt) answers.detail = state({ endsAt })
  answers.trade = { challenge: state() }
  now = kst(when)
  const currency = market === 'KR' ? 'KRW' : 'USD'
  quotes = quote(symbol, 100, observedAt ?? now - age, currency)
  const response = await buy({ market, symbol })
  return response.statusCode === 200 ? 'filled' : response.json().code
}

test('Korea: continuous regular trading and the KRX/NXT after-market fill; pre-market, auctions, gaps and the night do not', async () => {
  assert.equal(await fillAt('2026-12-15T08:00:30'), 'MARKET_CLOSED') // pre-market (NXT / pre-open closing price) not offered
  assert.equal(await fillAt('2026-12-15T08:35:00'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-15T08:49:59'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-15T08:59:59'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-15T09:00:30'), 'filled')   // regular
  assert.equal(await fillAt('2026-12-15T15:19:59'), 'filled')
  assert.equal(await fillAt('2026-12-15T15:20:00'), 'MARKET_CLOSED') // closing auction: no market-price fills
  assert.equal(await fillAt('2026-12-15T15:29:59'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-15T15:30:00'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-15T15:59:59'), 'MARKET_CLOSED') // rest + closing-price session
  assert.equal(await fillAt('2026-12-15T16:00:30'), 'filled')   // after-market
  assert.equal(await fillAt('2026-12-15T19:59:59'), 'filled')
  assert.equal(await fillAt('2026-12-15T20:00:00'), 'MARKET_CLOSED') // nothing after 20:00
  assert.equal(await fillAt('2026-12-15T22:30:00'), 'MARKET_CLOSED')
  assert.equal(await fillAt('2026-12-19T10:00:00'), 'MARKET_CLOSED') // weekend
  assert.equal(await fillAt('2026-12-25T10:00:00'), 'MARKET_CLOSED') // holiday: no extended session either
  assert.equal(await fillAt('2026-12-25T17:00:00'), 'MARKET_CLOSED')
})

test('Korea: a stock with no trade inside the window (not on NXT, or a stale print) is never filled from an older price', async () => {
  assert.equal(await fillAt('2026-12-15T10:00:00', { observedAt: kst('2026-12-14T15:30:00') }), 'STALE_QUOTE')
  assert.equal(await fillAt('2026-12-15T09:00:30', { observedAt: kst('2026-12-15T08:40:00') }), 'STALE_QUOTE') // a pre-open closing-price print is not a regular fill
  // after-market: the regular closing print is not an after-market fill, even when it is only 3 minutes old
  assert.equal(await fillAt('2026-12-15T16:02:00', { observedAt: kst('2026-12-15T15:59:00') }), 'STALE_QUOTE')
  assert.equal(await fillAt('2026-12-15T16:02:00', { observedAt: kst('2026-12-15T16:00:00') }), 'STALE_QUOTE') // exactly the open: strictly after
  assert.equal(await fillAt('2026-12-15T16:02:00', { observedAt: kst('2026-12-15T16:01:00') }), 'filled')
  // 120 s freshness stays
  assert.equal(await fillAt('2026-12-15T16:10:00', { age: 121_000 }), 'STALE_QUOTE')
  assert.equal(await fillAt('2026-12-15T16:10:00', { age: 119_000 }), 'filled')
})

test('Korea: a day with shifted hours has the regular session only; an unpublished year is refused', async () => {
  assert.equal(await fillAt('2026-11-19T08:30:00'), 'MARKET_CLOSED') // exam day: regular session only
  assert.equal(await fillAt('2026-11-19T16:20:00'), 'filled')        // the regular session itself runs to 16:30 there (no auction cut on a shifted day)
  assert.equal(await fillAt('2026-11-19T16:40:00'), 'MARKET_CLOSED') // after-market not assumed on a shifted day
  assert.equal(await fillAt('2027-01-05T08:30:00'), 'CALENDAR_UNAVAILABLE')
})

test('US: pre-market, regular and after-market fill in New York time, before and after the daylight-saving change', async () => {
  const us = when => fillAt(when, { market: 'US' })
  // 2026-12-15 EST (UTC-5): 04:00 ET = 18:00 KST, 09:30 = 23:30 KST, 16:00 = 06:00 KST+1, 20:00 = 10:00 KST+1
  assert.equal(await us('2026-12-15T17:59:59'), 'MARKET_CLOSED')
  assert.equal(await us('2026-12-15T18:00:30'), 'filled')
  assert.equal(await us('2026-12-15T23:29:59'), 'filled')
  assert.equal(await us('2026-12-15T23:30:30'), 'filled')
  assert.equal(await us('2026-12-16T05:59:59'), 'filled')
  assert.equal(await us('2026-12-16T06:00:30'), 'STALE_QUOTE') // first minute of the after-market: no trade yet that is clearly after the close
  assert.equal(await us('2026-12-16T06:01:30'), 'filled') // after-market
  assert.equal(await us('2026-12-16T09:59:59'), 'filled')
  assert.equal(await us('2026-12-16T10:00:00'), 'MARKET_CLOSED')
})

test('US: the regular close is not an after-market fill, the day/overnight sessions are closed, early close shortens the after-market', async () => {
  const us = (when, extra) => fillAt(when, { market: 'US', ...extra })
  assert.equal(await us('2026-12-16T06:02:00', { observedAt: kst('2026-12-16T05:59:50') }), 'STALE_QUOTE')
  assert.equal(await us('2026-12-16T06:02:00', { observedAt: kst('2026-12-16T06:00:00') + 50 }), 'STALE_QUOTE') // closing cross stamped 16:00:00.050
  assert.equal(await us('2026-12-16T06:02:00', { observedAt: kst('2026-12-16T06:00:59') }), 'STALE_QUOTE')
  assert.equal(await us('2026-12-16T06:02:00', { observedAt: kst('2026-12-16T06:01:00') }), 'filled')
  assert.equal(await us('2026-12-16T11:00:00'), 'MARKET_CLOSED') // 21:00 ET: overnight
  assert.equal(await us('2026-12-16T14:00:00'), 'MARKET_CLOSED') // daytime session (00:00 ET): not offered
  // Dec 24 early close 13:00 ET: after-market 13:00-17:00 ET = 03:00-07:00 KST on the 25th
  assert.equal(await us('2026-12-25T03:30:00'), 'filled')
  assert.equal(await us('2026-12-25T07:00:00'), 'MARKET_CLOSED')
  // Dec 25 holiday and Saturday: closed all day
  assert.equal(await us('2026-12-25T23:40:00'), 'MARKET_CLOSED')
  assert.equal(await us('2026-12-20T00:00:00'), 'MARKET_CLOSED')
})

test('nothing fills at or after the challenge end, even while an extended session is still open; a stored end state refuses first', async () => {
  const ends = '2026-12-24T18:00:00.000Z' // Dec 24 13:00 ET early close
  assert.equal(await fillAt('2026-12-25T02:59:30', { market: 'US', endsAt: ends }), 'filled')
  assert.equal(await fillAt('2026-12-25T03:00:00', { market: 'US', endsAt: ends }), 'CHALLENGE_ENDED') // the after-market is open but the challenge is over
  assert.equal(await fillAt('2026-12-25T03:30:00', { market: 'US', endsAt: ends }), 'CHALLENGE_ENDED')
  reset(); now = kst('2026-12-15T10:00:00'); quotes = quote('005930', 100, now - 1000)
  answers.detail = state({ status: 'abandoned' }); assert.equal((await buy()).json().code, 'CHALLENGE_ABANDONED')
  answers.detail = state({ status: 'finalizing' }); assert.equal((await buy()).json().code, 'CHALLENGE_ENDED')
  answers.detail = {}; assert.equal((await buy()).json().code, 'CHALLENGE_UNAVAILABLE') // an unreadable record never trades
  assert.equal(calls.filter(call => call.operation === 'trade').length, 0)
  // the end passes while the quote is being fetched
  reset(); answers.detail = state({ endsAt: new Date(kst('2026-12-15T10:00:01')).toISOString() }); answers.trade = { challenge: state() }
  now = kst('2026-12-15T10:00:00'); const held = quote('005930', 100, now - 500)
  toss.quotes = async () => { now = kst('2026-12-15T10:00:02'); return held }
  assert.equal((await buy()).json().code, 'MARKET_CLOSED')
  toss.quotes = async symbols => { if (!quotes) throw new Error('down'); return quotes.filter(row => symbols.includes(row.symbol)) }
})

test('the read shows each market\'s window now and the next opening only where the calendar knows it', async () => {
  reset()
  answers.read = { current: null, history: [] }
  const read = async when => { now = kst(when); return (await send('GET', '/api/v1/challenge')).json().sessions }
  let sessions = await read('2026-12-15T16:30:00')
  assert.deepEqual([sessions.KR.phase, sessions.KR.closesAt, sessions.KR.nextOpen], ['after', new Date(kst('2026-12-15T20:00:00')).toISOString(), null])
  assert.equal(sessions.US.phase, null) // 02:30 ET
  assert.equal(sessions.US.nextOpen, new Date(kst('2026-12-15T18:00:00')).toISOString())
  sessions = await read('2026-12-15T21:00:00') // KR closed for the night, US pre-market open (07:00 ET)
  assert.equal(sessions.KR.phase, null)
  assert.equal(sessions.US.phase, 'pre')
  assert.equal(sessions.KR.nextOpen, new Date(kst('2026-12-16T09:00:00')).toISOString())
  sessions = await read('2026-12-18T21:00:00') // Friday night in Seoul: next Korean opening is Monday
  assert.equal(sessions.KR.nextOpen, new Date(kst('2026-12-21T09:00:00')).toISOString())
  sessions = await read('2026-12-30T21:00:00') // after the last known KRX day of 2026: no claim
  assert.equal(sessions.KR.nextOpen, null)
  sessions = await read('2027-01-05T10:00:00')
  assert.deepEqual([sessions.KR.phase, sessions.KR.known, sessions.KR.nextOpen], [null, false, null])
})

// ---- v3.20.3 settlement of positions bought in extended sessions ----
const dueItem = (status, valueAt, position) => ({ id: challengeId, status, valueAt: new Date(valueAt).toISOString(), positions: [position] })
const usPosition = lastBuy => ({ market: 'US', exchange: 'XNAS', symbol: 'AAPL', currency: 'USD', quantity: 2, lastBuyAt: new Date(lastBuy).toISOString() })
const krPosition = lastBuy => ({ market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', quantity: 3, lastBuyAt: new Date(lastBuy).toISOString() })
const settled = () => calls.filter(call => call.operation === 'settle').at(-1)?.args.valuation.prices[0]
const fxMany = { points: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'].map(observationDate => ({ observationDate, rate: 1450 })), source: { name: 'Frankfurter v2' } }

test('US pre-market buy, abandoned before the open: never the previous close; the same day\'s close once it exists', async () => {
  reset()
  fx.history = async () => fxMany
  const bought = kst('2026-12-16T19:00:00') // 05:00 ET on 12-16
  answers.due = [dueItem('abandoned', kst('2026-12-16T21:00:00'), usPosition(bought))] // abandoned 07:00 ET, before the 09:30 open
  answers.settle = { challenge: state({ status: 'abandoned' }) }
  candles.AAPL = [{ tradingDate: '2026-12-15', close: 100, currency: 'USD' }, { tradingDate: '2026-12-16', close: 92, currency: 'USD' }]
  now = kst('2026-12-16T22:00:00')
  assert.equal((await app.challengeSweep()).settled, 0) // 12-15 close (100) predates the buy: not used
  assert.equal(settled(), undefined)
  now = kst('2026-12-17T06:05:00') // 12-16 closes 16:00 ET = 06:00 KST; delay not yet over
  assert.equal((await app.challengeSweep()).settled, 0)
  now = kst('2026-12-17T06:15:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.deepEqual([settled().price, settled().tradingDate], [92, '2026-12-16'])
  fx.history = async () => ({ points: [{ observationDate: '2026-12-14', rate: 1450 }, { observationDate: '2026-12-24', rate: 1450 }], source: { name: 'Frankfurter v2' } })
})

test('after-market buy then abandoned: the first regular close after the buy, never the close before it', async () => {
  reset()
  fx.history = async () => fxMany
  answers.settle = { challenge: state({ status: 'abandoned' }) }
  candles.AAPL = [{ tradingDate: '2026-12-15', close: 100, currency: 'USD' }, { tradingDate: '2026-12-16', close: 95, currency: 'USD' }]
  // US: bought 17:00 ET on 12-15 (after the 16:00 close), abandoned 17:30 ET
  answers.due = [dueItem('abandoned', kst('2026-12-16T07:30:00'), usPosition(kst('2026-12-16T07:00:00')))]
  now = kst('2026-12-16T08:00:00')
  assert.equal((await app.challengeSweep()).settled, 0)
  now = kst('2026-12-17T06:15:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.deepEqual([settled().price, settled().tradingDate], [95, '2026-12-16'])
  // KR: bought 16:30 KST after the 15:30 close, abandoned 18:00
  calls = []
  candles['005930'] = [{ tradingDate: '2026-12-15', close: 100, currency: 'KRW' }, { tradingDate: '2026-12-16', close: 104, currency: 'KRW' }]
  answers.due = [dueItem('abandoned', kst('2026-12-15T18:00:00'), krPosition(kst('2026-12-15T16:30:00')))]
  now = kst('2026-12-15T20:00:00')
  assert.equal((await app.challengeSweep()).settled, 0)
  now = kst('2026-12-16T15:45:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.deepEqual([settled().price, settled().tradingDate], [104, '2026-12-16'])
  // a position with no recorded buy time cannot be shown to precede its close: it waits
  calls = []
  answers.due = [dueItem('abandoned', kst('2026-12-15T18:00:00'), { ...krPosition(0), lastBuyAt: undefined })]
  assert.equal((await app.challengeSweep()).settled, 0)
  fx.history = async () => ({ points: [{ observationDate: '2026-12-14', rate: 1450 }, { observationDate: '2026-12-24', rate: 1450 }], source: { name: 'Frankfurter v2' } })
})

test('final-day Korean after-market buy at a normal end: the last 1-minute bar before the end, never a later one; no bar, no settlement', async () => {
  reset()
  const endsAt = kst('2026-12-24T06:00:00') // not a holiday week example: US close 16:00 ET on 12-23
  const bought = kst('2026-12-23T16:30:00')
  answers.due = [dueItem('finalizing', endsAt, krPosition(bought))]
  answers.settle = { challenge: state({ status: 'completed' }) }
  const bar = (at, close) => ({ time: new Date(kst(at)).toISOString(), close, currency: 'KRW' })
  candles['005930'] = [bar('2026-12-23T15:20:00', 90), bar('2026-12-23T16:40:00', 101), bar('2026-12-23T19:58:00', 103), bar('2026-12-24T06:30:00', 150) /* after the end */]
  now = kst('2026-12-24T06:05:00') // inside the 10-minute settle delay
  assert.equal((await app.challengeSweep()).settled, 0)
  now = kst('2026-12-24T06:11:00')
  assert.equal((await app.challengeSweep()).settled, 1)
  const price = settled()
  assert.deepEqual([price.price, price.basis, price.observedAt], [103, 'last-bar', new Date(kst('2026-12-23T19:59:00')).toISOString()])
  // the bar before the buy (15:20) is never used, and with no bar after the buy the challenge waits
  calls = []
  candles['005930'] = [bar('2026-12-23T15:20:00', 90)]
  assert.equal((await app.challengeSweep()).settled, 0)
  assert.equal(calls.filter(call => call.operation === 'settle').length, 0)
  // a position bought before the final regular close still uses that close (existing rule)
  answers.due = [dueItem('finalizing', endsAt, krPosition(kst('2026-12-23T10:00:00')))]
  candles['005930'] = [{ tradingDate: '2026-12-23', close: 99, currency: 'KRW' }]
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.deepEqual([settled().price, settled().basis], [99, 'close'])
})

test('the fill sent to the database carries the server\'s window and the earliest price time that belongs to it', async () => {
  reset()
  answers.trade = { challenge: state() }
  now = kst('2026-12-16T06:02:00') // US after-market, 2 minutes after the close
  quotes = quote('AAPL', 250, kst('2026-12-16T06:01:30'), 'USD')
  assert.equal((await buy({ market: 'US', symbol: 'AAPL' })).statusCode, 200)
  const fill = calls.at(-1).args.fill
  assert.equal(fill.windowOpen, new Date(kst('2026-12-16T06:00:00')).toISOString())
  assert.equal(fill.windowClose, new Date(kst('2026-12-16T10:00:00')).toISOString())
  assert.equal(fill.priceNotBefore, new Date(kst('2026-12-16T06:01:00')).toISOString())
  now = kst('2026-12-15T10:00:00'); quotes = quote('005930', 70_000, now - 1000)
  await buy()
  const regular = calls.at(-1).args.fill
  assert.deepEqual([regular.windowOpen, regular.windowClose, regular.priceNotBefore], [new Date(kst('2026-12-15T09:00:00')).toISOString(), new Date(kst('2026-12-15T15:20:00')).toISOString(), new Date(kst('2026-12-15T09:00:00')).toISOString()])
})

test('after a long outage the last bar is still reachable: the bars before the end are asked for, so settlement never waits for good', async () => {
  reset()
  const endsAt = kst('2026-12-24T06:00:00')
  answers.due = [dueItem('finalizing', endsAt, krPosition(kst('2026-12-23T16:30:00')))]
  answers.settle = { challenge: state({ status: 'completed' }) }
  const asked = []
  const bar = (at, close) => ({ time: new Date(kst(at)).toISOString(), close, currency: 'KRW' })
  const original = toss.candles
  toss.candles = async (symbol, options) => { asked.push(options); return { bars: [bar('2026-12-23T19:58:00', 103)] } }
  now = kst('2026-12-24T06:11:00') // soon after: the newest bars reach the buy, no cursor
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.equal(asked.at(-1).before, undefined)
  now = kst('2026-12-25T06:00:00') // a day later: more than 1000 minutes since the buy
  assert.equal((await app.challengeSweep()).settled, 1)
  assert.equal(asked.at(-1).before, new Date(endsAt + 60_000).toISOString())
  assert.ok(asked.at(-1).count <= 1000 && asked.at(-1).count > 600)
  assert.equal(settled().price, 103)
  toss.candles = original
})
