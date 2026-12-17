// Mock-only tests: no real Toss credentials or network are used. Live behaviour is NOT verified by these tests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aggregateMinutes, configureToss, createTossProvider, tossEndpointAllowed, tossConfig } from './toss-provider.mjs'
import { buildApp } from './server.mjs'
import { createTossStream } from './toss-stream-provider.mjs'

const SECRET = 'mock-secret-value-123'
const ok = result => Response.json({ result })

function harness(handlers = {}, overrides = {}) {
  let now = Date.parse('2026-12-07T00:00:00Z')
  const calls = []
  const sleeps = []
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname
    calls.push({ path, method: init.method ?? 'GET', auth: init.headers?.authorization, query: Object.fromEntries(new URL(url).searchParams), body: init.body?.toString() })
    if (path === '/oauth2/token') return handlers.token ? handlers.token(calls.length) : Response.json({ access_token: 'tok-' + calls.filter(c => c.path === '/oauth2/token').length, token_type: 'Bearer', expires_in: 3600 })
    return handlers.api ? handlers.api(path, calls) : ok([])
  }
  const toss = createTossProvider({ clientId: 'cid', clientSecret: SECRET, fetchImpl, clock: () => now, sleep: async ms => { sleeps.push(ms); now += ms }, ...overrides })
  return { toss, calls, sleeps, advance: ms => { now += ms } }
}

test('disabled or unconfigured provider makes no network call and reports why', async () => {
  const { toss, calls } = harness({}, { enabled: false })
  await assert.rejects(toss.quotes(['005930']), { code: 'TOSS_DISABLED' })
  const missing = createTossProvider({ enabled: true, fetchImpl: async () => { throw new Error('network') } })
  await assert.rejects(missing.quotes(['AAPL']), { code: 'TOSS_NOT_CONFIGURED' })
  assert.equal(calls.length, 0)
  assert.equal(toss.status().auth, 'not-configured')
  assert.equal(configureToss({}).enabled, false)
  assert.equal(tossConfig({ TOSS_API_ENABLED: '1', TOSS_CLIENT_ID: 'a', TOSS_CLIENT_SECRET: 'b' }).configured, true)
})

test('token is issued once for concurrent calls, reused, refreshed before expiry, and re-issued after a 401', async () => {
  let reject401 = false
  const { toss, calls, advance } = harness({ api: path => path === '/api/v1/prices' && reject401 ? (reject401 = false, new Response('', { status: 401 })) : ok([{ symbol: 'AAPL', lastPrice: '190.5', currency: 'USD', timestamp: '2026-12-06T21:00:00Z' }]) })
  await Promise.all([toss.quotes(['AAPL']), toss.quotes(['MSFT']), toss.quotes(['NVDA'])])
  assert.equal(calls.filter(call => call.path === '/oauth2/token').length, 1)
  const tokenCall = calls.find(call => call.path === '/oauth2/token')
  assert.equal(tokenCall.method, 'POST')
  assert.match(tokenCall.body, /grant_type=client_credentials/)
  assert.equal(calls.find(call => call.path === '/api/v1/prices').auth, 'Bearer tok-1')
  advance(3600_000) // past expiry minus the early-refresh margin
  await toss.quotes(['AAPL2'])
  assert.equal(calls.filter(call => call.path === '/oauth2/token').length, 2)
  reject401 = true
  const rows = await toss.quotes(['AAPL3'])
  assert.equal(rows[0].price, 190.5)
  assert.equal(calls.filter(call => call.path === '/oauth2/token').length, 3)
  assert.equal(toss.status().auth, 'ok')
})

test('401, 403, 429 and 5xx are distinguished; 429 honours Retry-After; secrets never appear in errors or status', async () => {
  for (const [status, code] of [[401, 'TOSS_AUTH_FAILED'], [403, 'TOSS_FORBIDDEN'], [500, 'TOSS_UNAVAILABLE']]) {
    const { toss } = harness({ api: () => new Response('{"secret":"' + SECRET + '"}', { status }) })
    await assert.rejects(toss.quotes(['AAPL']), error => { assert.equal(error.code, code); assert.ok(!JSON.stringify(error).includes(SECRET) && !error.message.includes(SECRET)); return true })
  }
  let first = true
  const { toss, sleeps, calls } = harness({ api: () => first ? (first = false, new Response('', { status: 429, headers: { 'retry-after': '3' } })) : ok([{ symbol: 'AAPL', lastPrice: '1' }]) })
  const rows = await toss.quotes(['AAPL'])
  assert.equal(rows.length, 1)
  assert.ok(sleeps.some(ms => ms >= 3000), 'waited at least Retry-After')
  assert.equal(calls.filter(call => call.path === '/api/v1/prices').length, 2)
  const always429 = harness({ api: () => new Response('', { status: 429, headers: { 'retry-after': '1' } }) })
  await assert.rejects(always429.toss.quotes(['AAPL']), { code: 'TOSS_RATE_LIMITED' })
  assert.ok(!JSON.stringify(always429.toss.status()).includes(SECRET))
  const authFail = harness({ token: () => new Response('{"error":"invalid_client"}', { status: 401 }) })
  await assert.rejects(authFail.toss.quotes(['AAPL']), { code: 'TOSS_AUTH_FAILED' })
  assert.equal(authFail.toss.status().auth, 'failed')
})

test('only read-only market-data paths are allowed; account, order and conditional-order paths are not', () => {
  for (const path of ['/api/v1/prices', '/api/v1/candles', '/api/v1/stocks/005930/investor-trading', '/api/v1/sectors/rankings', '/api/v1/market-indicators/KOSPI/candles', '/api/v1/stocks/all'])
    assert.equal(tossEndpointAllowed(path), true, path)
  for (const path of ['/api/v1/orders', '/api/v1/orders/1/cancel', '/api/v1/accounts', '/api/v1/holdings', '/api/v1/transactions', '/api/v1/conditional-orders',
    '/api/v1/buying-power', '/api/v1/sellable-quantity', '/api/v1/commissions', '/api/v1/stocks/all/orders', '/api/v1/stocks/../orders/investor-trading'])
    assert.equal(tossEndpointAllowed(path), false, path)
})

test('candles paginate with nextBefore, dedupe, validate, sort ascending and pass the adjusted flag', async () => {
  const bar = (day, close) => ({ timestamp: `2026-11-${day}T00:00:00Z`, openPrice: String(close - 1), highPrice: String(close + 1), lowPrice: String(close - 2), closePrice: String(close), volume: '1000', currency: 'KRW' })
  const { toss, calls } = harness({ api: (path, all) => {
    const before = all.at(-1).query.before
    return before ? ok({ candles: [bar('18', 108), bar('17', 107), bar('17', 107), { timestamp: 'bad', closePrice: '1' }], nextBefore: null })
      : ok({ candles: [bar('20', 110), bar('19', 109), bar('18', 108)], nextBefore: '2026-11-18T00:00:00Z' })
  } })
  const result = await toss.candles('005930', { interval: '1d', adjusted: true, count: 5 })
  assert.deepEqual(result.bars.map(row => row.close), [107, 108, 109, 110])
  assert.ok(result.bars.every((row, index, rows) => index === 0 || rows[index - 1].time < row.time))
  assert.equal(result.adjusted, true)
  assert.equal(result.complete, false, 'reports that fewer bars than requested were available')
  assert.equal(calls.find(call => call.path === '/api/v1/candles').query.adjusted, 'true')
  await assert.rejects(toss.candles('005930', { interval: '15m' }), { code: 'TOSS_UNSUPPORTED_INTERVAL' })
  await assert.rejects(toss.candles('../orders'), { code: 'TOSS_INVALID_SYMBOL' })
})

test('candles can start from a past instant, and only an ISO instant is accepted', async () => {
  const { toss, calls } = harness({ api: () => ok({ candles: [{ timestamp: '2026-12-23T10:00:00Z', openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '1', volume: '1' }], nextBefore: null }) })
  await toss.candles('005930', { interval: '1m', count: 30, before: '2026-12-23T21:01:00.000Z' })
  assert.equal(calls.find(call => call.path === '/api/v1/candles').query.before, '2026-12-23T21:01:00.000Z')
  await assert.rejects(toss.candles('005930', { interval: '1m', before: 'yesterday' }), { code: 'TOSS_INVALID_SYMBOL' })
})

test('minute aggregation anchors to each session open, sums volume and marks the open bucket provisional', () => {
  const minute = (hhmm, price, volume = 10) => ({ time: `2026-12-07T${hhmm}:00.000Z`, open: price, high: price + 1, low: price - 1, close: price + 0.5, volume })
  // US-style session opening at :30 -> 60-minute buckets must start at :30, not on the hour.
  const bars = [minute('14:30', 100), minute('14:31', 101), minute('15:00', 102), minute('15:29', 103), minute('15:30', 104)]
  const hourly = aggregateMinutes(bars, 60, { timeZone: 'UTC', anchor: 570, now: Date.parse('2026-12-07T15:45:00Z') })
  assert.deepEqual(hourly.map(row => row.time), ['2026-12-07T14:30:00.000Z', '2026-12-07T15:30:00.000Z'])
  assert.equal(hourly[0].volume, 40)
  assert.equal(hourly[0].open, 100)
  assert.equal(hourly[0].close, 103.5)
  assert.equal(hourly[0].high, 104)
  assert.equal(hourly[0].confirmed, true)
  assert.equal(hourly[1].confirmed, false)
  assert.throws(() => aggregateMinutes(bars, 7), { code: 'TOSS_UNSUPPORTED_INTERVAL' })
})

test('KR trading-trend normalizers keep units, mark provisional rows and keep short selling distinct from lending and credit', async () => {
  const { toss } = harness({ api: path => {
    if (path.endsWith('/investor-trading')) return ok({ nextUntil: null, records: [
      { date: '2026-12-07', updatedAt: '2026-12-07T05:00:00Z', individual: null, foreigner: { buyVolume: '10', sellVolume: '4', netBuyVolume: '6' }, institution: { netBuyVolume: '-3' }, otherCorporation: null },
      { date: '2026-12-04', updatedAt: '2026-12-04T10:00:00Z', individual: { netBuyVolume: '-5' }, foreigner: { netBuyVolume: '2' }, institution: { netBuyVolume: '3' }, otherCorporation: { netBuyVolume: '0' } }] })
    if (path.endsWith('/short-selling')) return ok({ records: [{ date: '2026-12-04', updatedAt: '2026-12-04T10:00:00Z', shortSellingVolume: '100', shortSellingAmount: '5000000', shortSellingVolumeRate: '0.015', shortSellingAmountRate: null }] })
    if (path.endsWith('/credit-trades')) return ok({ records: [{ date: '2026-12-04', updatedAt: 'x', marginLoan: { newQuantity: '1', returnQuantity: '2', balanceQuantity: '30', balanceRate: '0.005', tradingRate: '0.001' }, stockLoan: null }] })
    if (path.endsWith('/securities-lending')) return ok({ records: [{ date: '2026-12-04', updatedAt: 'x', executionQuantity: '5', repaymentQuantity: '4', balanceQuantity: '900', balanceAmount: '90000' }] })
    return ok([])
  } })
  const flows = await toss.investorTrading('005930')
  assert.deepEqual(flows.map(row => [row.tradingDate, row.status, row.individual]), [['2026-12-04', 'confirmed', -5], ['2026-12-07', 'provisional', null]])
  assert.equal(flows[1].foreign, 6)
  const [short] = await toss.shortSelling('005930')
  assert.deepEqual([short.volume, short.amount, short.volumeRate, short.amountRate], [100, 5000000, 1.5, null])
  const [credit] = await toss.creditTrades('005930')
  assert.equal(credit.marginLoan.balanceQuantity, 30)
  assert.equal(credit.stockLoan, null)
  const [lending] = await toss.securitiesLending('005930')
  assert.equal(lending.balanceQuantity, 900)
  assert.equal('shortSellingVolume' in lending, false)
})

test('Toss routes require the owner account: unauthenticated 401, ordinary approved member 403, owner reaches the provider', async t => {
  const { toss } = harness({ api: path => path === '/api/v1/prices' ? ok([{ symbol: '005930', lastPrice: '72400', currency: 'KRW', timestamp: '2026-12-07T06:30:00Z' }]) : ok([]) })
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner }
  const app = await buildApp({ logger: false, membership, toss })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  for (const url of ['/api/v1/toss/status', '/api/v1/toss/quotes?symbols=005930', '/api/v1/toss/candles/005930', '/api/v1/toss/kr/indicators']) {
    assert.equal((await app.inject({ url })).statusCode, 401, url)
    const denied = await app.inject({ url, headers })
    assert.equal(denied.statusCode, 403, url)
    assert.equal(denied.json().code, 'ADMIN_REQUIRED')
  }
  owner = true
  const quotes = await app.inject({ url: '/api/v1/toss/quotes?symbols=005930', headers })
  assert.equal(quotes.statusCode, 200)
  assert.equal(quotes.json().quotes[0].price, 72400)
  assert.equal(quotes.headers['cache-control'], 'no-store')
  const status = (await app.inject({ url: '/api/v1/toss/status', headers })).json()
  assert.equal(status.readOnly, true)
  assert.equal(status.websocket, 'not-enabled')
  assert.ok(!JSON.stringify(status).includes(SECRET))
  assert.equal((await app.inject({ url: '/api/v1/toss/quotes?symbols=..%2Forders', headers })).statusCode, 400)
  // No order/account route exists at all.
  for (const url of ['/api/v1/toss/orders', '/api/v1/toss/accounts', '/api/v1/toss/holdings']) assert.equal((await app.inject({ url, headers })).statusCode, 404, url)
})

test('without a Toss provider the existing KR flows and sectors routes keep their explicit unsupported responses', async t => {
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => true }
  const app = await buildApp({ logger: false, membership })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  assert.equal((await app.inject({ url: '/api/v1/market/kr/sectors', headers })).json().code, 'KRX_SECTORS_UNSUPPORTED')
  assert.equal((await app.inject({ url: '/api/v1/toss/status', headers })).statusCode, 404)
})

test('official ratio fields are decimal fractions and are exposed as percent; 1m stamps are bar END times', async () => {
  const { toss } = harness({ api: path => {
    if (path === '/api/v1/candles') return ok({ nextBefore: null, candles: [
      { timestamp: '2026-12-07T09:01:00+09:00', openPrice: '10', highPrice: '11', lowPrice: '9', closePrice: '10', volume: '5', currency: 'KRW' },
      { timestamp: '2026-12-07T00:00:00+09:00', openPrice: '10', highPrice: '11', lowPrice: '9', closePrice: '10', volume: '5', currency: 'KRW' }] })
    if (path === '/api/v1/sectors/rankings') return ok({ rankings: [{ rank: 1, sectorId: '1', name: 'x', changeRate: '0.0179', tradingAmount: '1', marketCapitalization: '2', currency: 'KRW' }] })
    return ok({ records: [{ date: '2026-12-04', updatedAt: 'x', shortSellingVolume: '1', shortSellingAmount: '2', shortSellingVolumeRate: '0.03215', shortSellingAmountRate: '0.0318' }] })
  } })
  const minute = await toss.candles('005930', { interval: '1m', count: 5 })
  assert.equal(minute.bars.at(-1).time, '2025-12-07T00:00:00.000Z'.replace('2025', '2026').replace('T00:00', 'T00:00'))
  const daily = await toss.candles('005930', { interval: '1d', count: 5 })
  assert.ok(daily.bars.every(bar => bar.tradingDate === '2026-12-07'))
  const [row] = await toss.sectorRankings({ market: 'US' })
  assert.equal(row.changePercent, 1.79); assert.equal(row.convertedToKrw, true)
  const [short] = await toss.shortSelling('005930')
  assert.equal(short.volumeRate, 3.215); assert.equal(short.amountRate, 3.18)
})

test('KR minute buckets stay aligned to 09:00 even when NXT pre-market bars exist', () => {
  const kst = hhmm => ({ time: `2026-12-07T${hhmm}:00+09:00`, open: 1, high: 1, low: 1, close: 1, volume: 1 })
  const rows = aggregateMinutes([kst('08:55'), kst('09:00'), kst('09:14'), kst('09:15')], 15, { timeZone: 'Asia/Seoul', now: Date.parse('2026-12-07T12:00:00+09:00') })
  assert.deepEqual(rows.map(row => row.time.slice(11, 16)), ['23:45', '00:00', '00:15'])  // 08:45, 09:00, 09:15 KST in UTC
  assert.equal(rows[1].count, 2)
})

test('live stream route is owner-only, no-store, registers a lease and exposes no token', async t => {
  const { toss } = harness()
  const sockets = []
  class Fake { constructor(url, options) { sockets.push({ url, options }) } send() {} close() {} }
  const tossStream = createTossStream({ provider: toss, enabled: true, WebSocketImpl: Fake })
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner }
  const app = await buildApp({ logger: false, membership, toss, tossStream })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  const url = '/api/v1/toss/stream/latest?v=device-abcdef12&focus=005930&watch=AAPL,MSFT'
  assert.equal((await app.inject({ url })).statusCode, 401)
  assert.equal((await app.inject({ url, headers })).statusCode, 403)
  assert.equal(sockets.length, 0)                       // a non-owner never causes a Toss connection
  owner = true
  const ok2 = await app.inject({ url, headers })
  assert.equal(ok2.statusCode, 200); assert.equal(ok2.headers['cache-control'], 'no-store')
  assert.equal(ok2.json().quotes.length, 3)
  assert.ok(!JSON.stringify(ok2.json()).includes('tok-')); assert.ok(!JSON.stringify(ok2.json()).includes(SECRET))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sockets.length, 1); assert.equal(sockets[0].url, 'wss://openapi-ws.tossinvest.com/ws/v1')
  assert.equal((await app.inject({ url: '/api/v1/toss/stream/latest?focus=..%2Forders', headers })).statusCode, 400)
})

test('KR rankings take names from cached KRX listings and leave unknown symbols unnamed', async t => {
  const { toss } = harness({ api: () => ok({ rankedAt: '2026-12-07T06:30:00Z', rankings: [
    { rank: 1, symbol: '005930', currency: 'KRW', price: { lastPrice: '72400', changeRate: '0.01' } },
    { rank: 2, symbol: '999999', currency: 'KRW', price: { lastPrice: '100', changeRate: '0.02' } }] }) })
  const membership = { verify: () => ({ id: 'u1' }), read: () => ({ status: 'approved' }), isAdmin: () => true }
  const memberKrx = { listIssues: async () => [{ symbol: '005930', name: '삼성전자', market: 'KOSPI' }] }
  const app = await buildApp({ logger: false, membership, toss, memberKrx })
  t.after(() => app.close())
  const response = await app.inject({ url: '/api/v1/toss/rankings?type=TOP_GAINERS&duration=1d', headers: { authorization: 'Bearer a.b.c' } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json().rankings.map(row => [row.symbol, row.name, row.listedMarket]), [['005930', '삼성전자', 'KOSPI'], ['999999', null, null]])
})

test('KR rankings fill names the KRX cache lacks from Toss stock info, cached per symbol', async t => {
  const { toss, calls } = harness({ api: path => path === '/api/v1/stocks'
    ? ok([{ symbol: '0091L0', name: '테스트 ETN', market: 'KOSPI', securityType: 'ETN' }])
    : ok({ rankedAt: '2026-12-07T06:30:00Z', rankings: [
      { rank: 1, symbol: '005930', currency: 'KRW', price: { lastPrice: '72400', changeRate: '0.01' } },
      { rank: 2, symbol: '0091L0', currency: 'KRW', price: { lastPrice: '100', changeRate: '0.02' } },
      { rank: 3, symbol: '570119', currency: 'KRW', price: { lastPrice: '5', changeRate: '0.5' } }] }) })
  const membership = { verify: () => ({ id: 'u1' }), read: () => ({ status: 'approved' }), isAdmin: () => true }
  const memberKrx = { listIssues: async () => [{ symbol: '005930', name: '삼성전자', market: 'KOSPI' }] }
  const app = await buildApp({ logger: false, membership, toss, memberKrx })
  t.after(() => app.close())
  const get = () => app.inject({ url: '/api/v1/toss/rankings?type=TOP_GAINERS&duration=1d', headers: { authorization: 'Bearer a.b.c' } })
  const response = await get()
  assert.deepEqual(response.json().rankings.map(row => [row.symbol, row.name, row.listedMarket]),
    [['005930', '삼성전자', 'KOSPI'], ['0091L0', '테스트 ETN', 'KOSPI'], ['570119', null, null]])
  const lookup = calls.filter(call => call.path === '/api/v1/stocks')
  assert.equal(lookup.length, 1); assert.equal(lookup[0].query.symbols, '0091L0,570119')
  await get()
  // Both symbols are cached per symbol (570119 as 'no name' for 30 min), so a repeat poll makes no lookup.
  assert.equal(calls.filter(call => call.path === '/api/v1/stocks').length, 1)
})

// ---- Index change from the same provider's daily bars (P0 market overview) ----
const indicatorApi = ({ prices, daily = {}, minute = {}, calendar, investor } = {}) => (path, calls) => {
  if (path === '/api/v1/market-indicators/prices') return ok(prices)
  const match = path.match(/^\/api\/v1\/market-indicators\/([A-Z0-9_]+)\/(candles|investor-trading)$/)
  if (match?.[2] === 'candles') {
    const interval = calls.at(-1).query.interval
    const source = interval === '1d' ? daily : minute
    return source[match[1]] instanceof Response ? source[match[1]] : ok({ nextBefore: null, candles: source[match[1]] ?? [] })
  }
  if (match?.[2] === 'investor-trading') return ok(investor ?? { records: [] })
  if (path === '/api/v1/market-calendar/KR') return ok(calendar ?? {})
  return ok([])
}
const dayBar = (date, close) => ({ timestamp: `${date}T00:00:00+09:00`, openPrice: String(close), highPrice: String(close), lowPrice: String(close), closePrice: String(close), volume: '1' })

test('kstDay converts UTC and +09:00 stamps to the Korean calendar date', async () => {
  const { kstDay } = await import('./toss-provider.mjs')
  assert.equal(kstDay('2026-12-09T15:30:00Z'), '2026-12-10')       // 00:30 KST next day
  assert.equal(kstDay('2026-12-10T00:00:00+09:00'), '2026-12-10')  // midnight KST is still that KST day
  assert.equal(kstDay('2026-12-10T08:59:00Z'), '2026-12-10')
  assert.equal(kstDay('nope'), null)
})

test('index change uses the previous KST trading day close from Toss daily bars, during and after the session', async () => {
  const daily = { KOSPI: [dayBar('2026-12-10', 5300), dayBar('2026-12-09', 5260.88), dayBar('2026-12-08', 5328.41)],
    KOSDAQ: [dayBar('2026-12-09', 724.63), dayBar('2026-12-08', 729.53)], KR_BOND_3Y: [dayBar('2026-12-09', 2.85)] }
  const { toss, calls } = harness({ api: indicatorApi({ daily, prices: [
    { symbol: 'KOSPI', lastPrice: '5300.00', timestamp: '2026-12-10T10:00:00+09:00' },  // in session: today's bar exists and is skipped
    { symbol: 'KOSDAQ', lastPrice: '730.00', timestamp: '2026-12-09T06:30:00Z' },       // after close of 12-09 (UTC stamp)
    { symbol: 'KR_BOND_3Y', lastPrice: '2.83', timestamp: '2026-12-10T01:00:00Z' }] }) })
  const [kospi, kosdaq, bond] = await toss.indicators(['KOSPI', 'KOSDAQ', 'KR_BOND_3Y'])
  assert.deepEqual([kospi.tradingDate, kospi.previousTradingDate, kospi.previousClose, kospi.change, kospi.changePercent], ['2026-12-10', '2026-12-09', 5260.88, 39.12, 0.74])
  assert.deepEqual([kosdaq.tradingDate, kosdaq.previousTradingDate, kosdaq.change, kosdaq.changePercent], ['2026-12-09', '2026-12-08', 0.47, 0.06])
  assert.deepEqual([bond.unit, bond.change, bond.changePercent], ['percent', -0.02, null])  // yields: %p change only
  // Daily bars are cached: a second poll issues a prices call but no new candle calls.
  const before = calls.filter(call => call.path.endsWith('/candles')).length
  await toss.indicators(['KOSPI', 'KOSDAQ', 'KR_BOND_3Y'])
  assert.equal(calls.filter(call => call.path.endsWith('/candles')).length, before)
})

test('index change is null (never guessed) when the previous daily bar is missing or the candle call fails', async () => {
  const { toss } = harness({ api: indicatorApi({
    daily: { KOSPI: [dayBar('2026-12-10', 5300)], KOSDAQ: new Response('', { status: 500 }) },
    prices: [{ symbol: 'KOSPI', lastPrice: '5300', timestamp: '2026-12-10T10:00:00+09:00' }, { symbol: 'KOSDAQ', lastPrice: '730', timestamp: '2026-12-10T10:00:00+09:00' }] }) })
  const [kospi, kosdaq] = await toss.indicators(['KOSPI', 'KOSDAQ'])
  assert.equal(kospi.value, 5300); assert.equal(kospi.change, null); assert.equal(kospi.changePercent, null); assert.equal(kospi.changeError, 'TOSS_PREVIOUS_CLOSE_MISSING')
  assert.equal(kosdaq.value, 730); assert.equal(kosdaq.change, null); assert.ok(kosdaq.changeError)
})

test('an index price without a timestamp takes value, time and day from the newest minute bar; without bars the day stays unknown', async () => {
  const bar = (time, close) => ({ timestamp: `2026-12-16T${time}:00+09:00`, openPrice: String(close), highPrice: String(close), lowPrice: String(close), closePrice: String(close), volume: '1' })
  const { toss } = harness({ api: indicatorApi({ daily: { KOSPI: [dayBar('2026-12-15', 5000)] }, minute: { KOSPI: [bar('11:16', 4900), bar('11:15', 4910)] },
    prices: [{ symbol: 'KOSPI', lastPrice: '4899', timestamp: null }, { symbol: 'KOSDAQ', lastPrice: '730' }] }) })
  const [kospi, kosdaq] = await toss.indicators(['KOSPI', 'KOSDAQ'])
  assert.deepEqual([kospi.value, kospi.observedAt, kospi.tradingDate, kospi.changePercent], [4900, '2026-12-16T02:16:00.000Z', '2026-12-16', -2])
  assert.deepEqual([kosdaq.value, kosdaq.observedAt, kosdaq.tradingDate], [730, null, null])
})

test('indicator candle stamps are bar START times; bonds have no minute bars', async () => {
  const { toss } = harness({ api: indicatorApi({ minute: { KOSPI: [{ timestamp: '2026-12-10T09:00:00+09:00', openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '1', volume: '1' }] } }) })
  const { bars } = await toss.indicatorCandles('KOSPI', { interval: '1m', count: 10 })
  assert.equal(bars[0].time, '2026-12-10T00:00:00.000Z'); assert.equal(bars[0].tradingDate, '2026-12-10')
  await assert.rejects(toss.indicatorCandles('KR_BOND_3Y', { interval: '1m' }), { code: 'TOSS_UNSUPPORTED_INTERVAL' })
  await assert.rejects(toss.indicatorCandles('005930', { interval: '1d' }), { code: 'TOSS_UNSUPPORTED_SYMBOL' })
})

test('KR session phase comes from the Toss calendar and is unknown when the calendar is not for today', async () => {
  const today = { date: '2026-12-10', integrated: { preMarket: { startTime: '2026-12-10T08:00:00+09:00', endTime: '2026-12-10T08:50:00+09:00' },
    regularMarket: { startTime: '2026-12-10T09:00:00+09:00', endTime: '2026-12-10T15:30:00+09:00' },
    afterMarket: { startTime: '2026-12-10T15:30:00+09:00', endTime: '2026-12-10T20:00:00+09:00' } } }
  const { toss } = harness({ api: indicatorApi({ calendar: { today, nextBusinessDay: { date: '2026-12-11' }, previousBusinessDay: { date: '2026-12-09' } } }) })
  const at = text => Date.parse(text)
  assert.equal((await toss.krSession(at('2026-12-10T10:00:00+09:00'))).phase, 'regular')
  assert.equal((await toss.krSession(at('2026-12-10T08:55:00+09:00'))).phase, 'before-open')
  assert.equal((await toss.krSession(at('2026-12-10T16:00:00+09:00'))).phase, 'after')
  assert.equal((await toss.krSession(at('2026-12-10T21:00:00+09:00'))).phase, 'closed')
  assert.equal((await toss.krSession(at('2026-12-11T10:00:00+09:00'))).phase, 'unknown')
  // Saturday: the calendar still names an earlier business day, the market is closed all the same.
  assert.equal((await toss.krSession(at('2026-12-12T10:00:00+09:00'))).phase, 'holiday')
  const holiday = harness({ api: indicatorApi({ calendar: { today: { date: '2026-12-10', integrated: null } } }) })
  assert.equal((await holiday.toss.krSession(at('2026-12-10T10:00:00+09:00'))).phase, 'holiday')
})

test('owner index routes: four symbols with session; intraday candles keep only the latest trading day', async t => {
  const daily = { KOSPI: [dayBar('2026-12-09', 5000)], KOSDAQ: [dayBar('2026-12-09', 700)], KR_BOND_3Y: [], KR_BOND_10Y: [] }
  const minute = { KOSPI: [
    { timestamp: '2026-12-09T15:29:00+09:00', openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '4990', volume: '1' },
    { timestamp: '2026-12-10T09:00:00+09:00', openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '5010', volume: '1' },
    { timestamp: '2026-12-10T09:01:00+09:00', openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '5020', volume: '1' }] }
  const { toss } = harness({ api: indicatorApi({ daily, minute, prices: [
    { symbol: 'KOSPI', lastPrice: '5020', timestamp: '2026-12-10T09:01:30+09:00' }, { symbol: 'KOSDAQ', lastPrice: '701', timestamp: '2026-12-10T09:01:30+09:00' },
    { symbol: 'KR_BOND_3Y', lastPrice: '2.8', timestamp: '2026-12-10T09:01:30+09:00' }, { symbol: 'KR_BOND_10Y', lastPrice: '3.1', timestamp: '2026-12-10T09:01:30+09:00' }] }) })
  let admin = false
  const membership = { verify: () => ({ id: 'u1' }), read: () => ({ status: 'approved' }), isAdmin: () => admin }
  const app = await buildApp({ logger: false, membership, toss })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  assert.equal((await app.inject({ url: '/api/v1/toss/kr/indicators', headers })).statusCode, 403)
  assert.equal((await app.inject({ url: '/api/v1/toss/kr/indicators/KOSPI/candles', headers })).statusCode, 403)
  admin = true
  const body = (await app.inject({ url: '/api/v1/toss/kr/indicators', headers })).json()
  assert.deepEqual(body.indicators.map(row => [row.symbol, row.change]), [['KOSPI', 20], ['KOSDAQ', 1], ['KR_BOND_3Y', null], ['KR_BOND_10Y', null]])
  assert.ok(body.session && typeof body.session.phase === 'string')
  const candles = (await app.inject({ url: '/api/v1/toss/kr/indicators/KOSPI/candles?interval=1m', headers })).json()
  assert.equal(candles.tradingDate, '2026-12-10'); assert.deepEqual(candles.bars.map(bar => bar.close), [5010, 5020])
  assert.equal((await app.inject({ url: '/api/v1/toss/kr/indicators/KR_BOND_3Y/candles', headers })).statusCode, 400)
})

test('KR sectors/flows from Toss keep missing flow values and dates null instead of zero or today', async t => {
  const { toss } = harness({ api: (path, calls) => {
    if (path === '/api/v1/sectors/rankings') return ok({ rankings: [{ rank: 1, sectorId: '1', name: '반도체', changeRate: '0.02', tradingAmount: null, currency: 'KRW' }] })
    if (path === '/api/v1/market-indicators/KOSPI/investor-trading') return ok({ records: [{ date: '2026-12-09', updatedAt: '2026-12-09T09:00:00Z',
      foreigner: { buyAmount: '100', sellAmount: '40' }, institution: { buyAmount: '10' }, individual: null }] })
    return ok({ records: [] })
  } })
  const membership = { verify: () => ({ id: 'u1' }), read: () => ({ status: 'approved' }), isAdmin: () => true }
  const app = await buildApp({ logger: false, membership, toss })
  t.after(() => app.close())
  const body = (await app.inject({ url: '/api/v1/market/kr/sectors', headers: { authorization: 'Bearer a.b.c' } })).json()
  assert.equal(body.tradingDate, '2026-12-09')
  assert.deepEqual([body.flows.KOSPI.foreign, body.flows.KOSPI.institution, body.flows.KOSPI.individual], [60, null, null])
  assert.deepEqual([body.flows.KOSDAQ.foreign, body.flows.KOSDAQ.tradingDate], [null, null])
  assert.equal(body.sectors[0].turnover, null)
})

test('failing index daily bars or calendar are not retried on every poll and never open the circuit for prices', async () => {
  let candleCalls = 0, calendarCalls = 0
  const { toss, advance } = harness({ api: path => {
    if (path === '/api/v1/market-indicators/prices') return ok([{ symbol: 'KOSPI', lastPrice: '5300', timestamp: '2026-12-10T10:00:00+09:00' }])
    if (path.endsWith('/candles')) { candleCalls++; return new Response('', { status: 500 }) }
    if (path === '/api/v1/market-calendar/KR') { calendarCalls++; return new Response('', { status: 503 }) }
    return ok([])
  } })
  for (let poll = 0; poll < 8; poll++) {
    const [kospi] = await toss.indicators(['KOSPI'])
    assert.equal(kospi.value, 5300); assert.equal(kospi.change, null)
    await assert.rejects(toss.krSession())
    advance(30_000)
  }
  assert.ok(candleCalls <= 2 * 4, `candle calls ${candleCalls}`)  // at most one per 2-minute window (each call may retry internally)
  assert.ok(calendarCalls <= 2 * 4, `calendar calls ${calendarCalls}`)
  assert.equal(toss.status().circuitOpen, false)
})

test('KR rankings name ETF/ETN codes from the saved KRX ETP snapshot before asking Toss', async t => {
  const { toss, calls } = harness({ api: path => path === '/api/v1/stocks' ? ok([])
    : ok({ rankedAt: '2026-12-07T06:30:00Z', rankings: [
      { rank: 1, symbol: '570119', currency: 'KRW', price: { lastPrice: '67095', changeRate: '0.01' } },
      { rank: 2, symbol: '0091L0', currency: 'KRW', price: { lastPrice: '100', changeRate: '0.02' } }] }) })
  const membership = { verify: () => ({ id: 'u1' }), read: () => ({ status: 'approved' }), isAdmin: () => true }
  const memberKrx = { listIssues: async () => [],
    savedProductNames: async symbols => new Map(symbols.includes('570119') ? [['570119', { name: '한투 인버스2X은선물 ETN', market: 'ETN' }]] : []) }
  const app = await buildApp({ logger: false, membership, toss, memberKrx })
  t.after(() => app.close())
  const response = await app.inject({ url: '/api/v1/toss/rankings?type=TOP_GAINERS&duration=1d', headers: { authorization: 'Bearer a.b.c' } })
  assert.deepEqual(response.json().rankings.map(row => [row.symbol, row.name, row.listedMarket]),
    [['570119', '한투 인버스2X은선물 ETN', 'ETN'], ['0091L0', null, null]])
  // Only the code neither KRX cache knows is asked of Toss; an unknown name is never invented.
  assert.equal(calls.find(call => call.path === '/api/v1/stocks').query.symbols, '0091L0')
})

test('sector stocks are owner-only, ordered by turnover, and take only a numeric sector id', async t => {
  const { toss, calls } = harness({ api: () => ok({ stocks: [{ symbol: '000660', name: 'SK하이닉스', tradingAmount: '10', marketCapitalization: null, currency: 'KRW' },
    { symbol: '005930', name: '삼성전자', tradingAmount: '30', marketCapitalization: '5', currency: 'KRW' }] }) })
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner }
  const app = await buildApp({ logger: false, membership, toss })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }, url = '/api/v1/toss/sectors/12/stocks'
  assert.equal((await app.inject({ url })).statusCode, 401)
  assert.equal((await app.inject({ url, headers })).statusCode, 403)
  assert.equal(calls.length, 0)
  owner = true
  const response = await app.inject({ url, headers })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json().stocks.map(stock => [stock.symbol, stock.tradingAmount]), [['005930', 30], ['000660', 10]])
  assert.equal(calls.at(-1).path, '/api/v1/sectors/12/stocks')
  assert.equal(calls.at(-1).query.marketCountry, 'KR')
  assert.equal((await app.inject({ url: '/api/v1/toss/sectors/..%2Forders/stocks', headers })).statusCode, 400)
})
