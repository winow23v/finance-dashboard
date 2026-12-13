import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configureUsIntraday, createUsIntraday, usIntradaySession } from './us-intraday-provider.mjs'
import { createUsOverview } from './us-overview-provider.mjs'

// 2026-12-10 is a Thursday; EST (UTC-5).
const at = (et) => Date.parse(`2026-12-10T${et}:00-05:00`)
const yahooBody = (closes, previousClose = 100, start = at('10:00') / 1000) => ({ chart: { result: [{
  meta: { chartPreviousClose: previousClose, regularMarketPrice: closes.findLast(Number.isFinite), regularMarketTime: start },
  timestamp: closes.map((_, index) => start + index * 60), indicators: { quote: [{ close: closes }] } }] } })
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

test('sessions follow ET: premarket, regular, afterhours, closed and weekends', () => {
  assert.equal(usIntradaySession(at('03:59')).id, 'closed')
  assert.equal(usIntradaySession(at('04:00')).id, 'premarket')
  assert.equal(usIntradaySession(at('09:30')).id, 'regular')
  assert.equal(usIntradaySession(at('16:00')).id, 'afterhours')
  assert.equal(usIntradaySession(at('20:00')).id, 'closed')
  assert.equal(usIntradaySession(Date.parse('2026-12-12T12:00:00-05:00')).id, 'closed')
})

test('nothing is configured without the opt-in flag or a Finnhub key', () => {
  assert.equal(configureUsIntraday({ env: {} }), undefined)
  assert.ok(configureUsIntraday({ env: { US_INTRADAY_QUOTES: '1' } }))
  assert.ok(configureUsIntraday({ env: { FINNHUB_API_KEY: 'k' } }))
})

test('Yahoo: last 1-minute bar, change against the previous close, one fetch per TTL and per concurrent burst', async () => {
  let now = at('10:05'), calls = 0
  const intraday = createUsIntraday({ clock: () => now, fetchImpl: async () => { calls++; return json(yahooBody([101, 102, null])) } })
  const [a, b] = await Promise.all([intraday.quote('AAPL'), intraday.quote('AAPL')])
  assert.equal(calls, 1)
  assert.equal(a, b)
  assert.equal(a.price, 102)
  assert.equal(a.changePercent.toFixed(2), '2.00')
  assert.equal(a.session, 'regular')
  await intraday.quote('AAPL')
  assert.equal(calls, 1)
  now += 61_000
  await intraday.quote('AAPL')
  assert.equal(calls, 2)
})

test('closed market, invalid symbols and a 429 cooldown make no request', async () => {
  let now = at('21:00'), calls = 0
  const intraday = createUsIntraday({ clock: () => now, fetchImpl: async () => { calls++; return json({}, 429) } })
  assert.equal(await intraday.quote('AAPL'), null)
  now = at('10:00')
  assert.equal(await intraday.quote('bad symbol'), null)
  assert.equal(calls, 0)
  assert.equal(await intraday.quote('AAPL'), null)
  assert.equal(calls, 1)
  assert.equal(await intraday.quote('MSFT'), null)
  assert.equal(calls, 1, 'paused after 429')
  assert.equal(intraday.status().paused, true)
})

test('Finnhub is preferred for stocks when a key is set; indices still use Yahoo', async () => {
  const urls = []
  const intraday = createUsIntraday({ finnhubKey: 'k', clock: () => at('11:00'), fetchImpl: async url => {
    urls.push(new URL(url).hostname)
    return url.includes('finnhub') ? json({ c: 210, pc: 200, t: at('10:59') / 1000 }) : json(yahooBody([20], 19, at('10:58') / 1000))
  } })
  const [stock, index] = await intraday.quotes(['NVDA', '^GSPC'])
  assert.deepEqual(urls, ['finnhub.io', 'query1.finance.yahoo.com'])
  assert.equal(stock.source, 'Finnhub')
  assert.equal(stock.changePercent, 5)
  assert.equal(index.source, 'Yahoo Finance')
})

test('overview prefers live quotes and labels the session; without them it keeps the daily close', async () => {
  const daily = { status: 'available', tradingDate: '2026-12-09', quote: { close: 50, changePercent: -1, volume: 10 } }
  const memberUs = { stock: async () => daily, index: async () => ({ status: 'available', price: 15, change: 1, changePercent: 7 }) }
  const live = { price: 52, change: 2, changePercent: 4, observedAt: new Date(at('10:00')).toISOString(), session: 'regular', source: 'Yahoo Finance', delayed: true }
  const withLive = await createUsOverview({ memberUs, intraday: { quotes: async symbols => symbols.map(() => live), session: () => 'regular' } })()
  assert.equal(withLive.movers[0].price, 52)
  assert.equal(withLive.sectors[0].changePercent, 4)
  // The shared overview never carries VIX (owner-only route /api/v1/market/us/vix).
  assert.equal('vix' in withLive, false)
  assert.equal(withLive.sessionData.regular.status, 'available')
  assert.match(withLive.sessionData.regular.reason, /준실시간/)
  assert.equal(withLive.live.session, 'regular')
  const dailyOnly = await createUsOverview({ memberUs })()
  assert.equal(dailyOnly.movers[0].price, 50)
  assert.equal(dailyOnly.live, null)
  assert.equal(dailyOnly.sessionData.premarket.status, 'unavailable')
  assert.equal('vix' in dailyOnly, false)
})

test('watchlist observations name non-KRX-trade KR listings from the DART catalog', async t => {
  const { buildApp } = await import('./server.mjs')
  const dart = Object.assign(async () => ({}), { catalogCompanies: async () => [{ id: '1', ticker: '088980', name: '맥쿼리인프라' }] })
  const app = await buildApp({ logger: false, dart, membership: { verify: () => ({ id: 'u' }), read: () => ({ status: 'approved' }), isAdmin: () => false } })
  t.after(() => app.close())
  const response = await app.inject({ method: 'POST', url: '/api/v1/market/watchlist/observations', headers: { authorization: 'Bearer x.y.z' },
    payload: { items: [{ market: 'KR', exchange: 'XKRX', symbol: '088980' }, { market: 'KR', exchange: 'XKRX', symbol: '069500' }] } })
  assert.equal(response.statusCode, 200)
  const [reit, etf] = response.json().items
  assert.deepEqual([reit.name, reit.segment, reit.currency], ['맥쿼리인프라', 'KRX', 'KRW'])
  assert.equal(etf.name, undefined)
})

// One symbol the collector could not refresh must not read as current because the others are.
test('a late US close is marked delayed in watchlist observations and the overview, and only that symbol', async t => {
  const { buildApp } = await import('./server.mjs')
  const bar = (status, tradingDate) => ({ status, tradingDate, quote: { close: 10, changePercent: 1, tradingDate, volume: 5 } })
  const memberUs = { stock: async symbol => symbol === 'DELL' ? bar('stale', '2026-12-09') : bar('available', '2026-12-11') }
  const app = await buildApp({ logger: false, memberUs, membership: { verify: () => ({ id: 'u' }), read: () => ({ status: 'approved' }), isAdmin: () => false } })
  t.after(() => app.close())
  const response = await app.inject({ method: 'POST', url: '/api/v1/market/watchlist/observations', headers: { authorization: 'Bearer x.y.z' },
    payload: { items: [{ market: 'US', exchange: 'XNYS', symbol: 'DELL' }, { market: 'US', exchange: 'XNAS', symbol: 'NVDA' }] } })
  assert.equal(response.statusCode, 200)
  const [dell, nvda] = response.json().items
  assert.deepEqual([dell.quote.tradingDate, dell.quote.delayed], ['2026-12-09', true])
  assert.deepEqual([nvda.quote.tradingDate, 'delayed' in nvda.quote], ['2026-12-11', false])
  const { movers } = await createUsOverview({ memberUs })()
  assert.deepEqual(movers.filter(row => row.delayed).map(row => [row.symbol, row.tradingDate]), [['DELL', '2026-12-09']])
})
