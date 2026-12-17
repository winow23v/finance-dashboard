import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildApp } from './server.mjs'
import { createTossProvider } from './toss-provider.mjs'
import { createTossUsDiscovery, tossDiscoveryLimits } from './us-toss-discovery-provider.mjs'
import { signals, stateNames } from './signals-provider.mjs'

const now = Date.parse('2026-12-16T18:00:00Z')
const day = '2026-12-15'
const dates = []
for (let time = Date.parse(day + 'T12:00:00Z'); dates.length < 260; time -= 86_400_000) {
  if (![0, 6].includes(new Date(time).getUTCDay())) dates.unshift(new Date(time).toISOString().slice(0, 10))
}
const series = slope => dates.map((tradingDate, i) => { const close = 100 + i * slope
  return { tradingDate, open: close, high: close + 1, low: close - 1, close, volume: 1_000_000 } })
const listing = (symbol, type = 'STOCK', exchange = 'NASDAQ') => [symbol, { symbol, raw: symbol, name: symbol + ' 이름', englishName: null, exchange, type }]
const masterOf = (...rows) => { const map = new Map(rows); return { search: async () => ({}), settled: async () => {}, find: async symbol => map.get(symbol) ?? null } }
const tossOf = (symbols, candles) => ({ enabled: true, configured: true, calls: [], status: () => ({}),
  async rankings() { return { rankings: symbols.map(symbol => ({ symbol })) } },
  async candles(symbol, options) { this.calls.push(symbol); assert.equal(options.background, true); return candles(symbol) } })
const yahooOf = (symbols, bars = series(0.5)) => ({ screenerSymbols: async () => symbols,
  stock: async symbol => symbols.includes(symbol) ? { history: { bars } } : { status: 'unavailable' },
  indexAnalysis: async () => ({ history: { bars: series(0.1) } }) })
const runner = options => createTossUsDiscovery({ clock: () => now, sleep: async () => {}, ...options })

test('universe is stocks and ADRs only; the seven strategies run on Toss bars with counts and basis date', async () => {
  const toss = tossOf(['ZZZZ', 'FUND', 'NOTE', 'UNKN', 'ADRX'], () => ({ bars: series(0.5) }))
  const job = runner({ toss, master: masterOf(listing('ZZZZ'), listing('FUND', 'ETF'), listing('NOTE', 'ETN'), listing('ADRX', 'ADR', 'NYSE')) })
  assert.equal((await job.discovery()).run.running, true)
  await job.settled()
  assert.deepEqual(toss.calls, ['ZZZZ', 'ADRX'])
  const { markets, run } = await job.discovery()
  assert.equal(markets.US.status, 'available')
  assert.equal(markets.US.tradingDate, day)
  assert.equal(markets.US.universe, 2)
  assert.equal(markets.US.analyzed, 2)
  assert.ok(markets.US.rows.every(row => row.src === 'toss' && row.strategies.some(item => item.id === 'uptrend') && Array.isArray(row.risks)))
  assert.deepEqual(run.sources, { toss: 2, yahoo: 0 })
  assert.equal((await job.overview({})).markets.US.tradingDate, day)
  await job.settled()
  assert.equal(toss.calls.length, 2, 'a finished day is not run again')
})

test('a symbol Toss cannot answer takes its whole yfinance series', async () => {
  const toss = tossOf(['GOOD'], symbol => { if (symbol === 'BADX') throw Object.assign(new Error(), { code: 'TOSS_BAD_REQUEST' }); return { bars: series(0.5) } })
  const job = runner({ toss, master: masterOf(listing('GOOD'), listing('BADX')), memberUs: yahooOf(['BADX']) })
  await job.discovery(); await job.settled()
  const { markets, run } = await job.discovery()
  assert.deepEqual(Object.fromEntries(markets.US.rows.map(row => [row.s, row.src])), { BADX: 'yahoo', GOOD: 'toss' })
  assert.deepEqual(run.sources, { toss: 1, yahoo: 1 })
})

for (const [code, calls] of [['TOSS_CIRCUIT_OPEN', 1], ['TOSS_RATE_LIMITED', 1], ['TOSS_UNAVAILABLE', 3]]) {
  test(`${code} stops Toss calls after ${calls} and the rest of the run uses yfinance`, async () => {
    const symbols = ['AAAA', 'BBBB', 'CCCC', 'DDDD', 'EEEE']
    const toss = tossOf([], () => { throw Object.assign(new Error(), { code }) })
    const job = runner({ toss, master: masterOf(...symbols.map(symbol => listing(symbol))), memberUs: yahooOf(symbols) })
    await job.discovery(); await job.settled()
    assert.equal(toss.calls.length, calls)
    const { markets } = await job.discovery()
    assert.equal(markets.US.analyzed, 5)
    assert.equal(markets.US.status, 'stale', 'an incomplete Toss run is not presented as current')
    await job.settled()
    assert.equal(toss.calls.length, calls, 'no immediate retry')
  })
}

test('a run in which many symbols have no bar for the day yet is not finished and is tried again later', async () => {
  let time = now, published = false
  const toss = tossOf(['AAAA', 'LATE'], symbol => ({ bars: symbol === 'LATE' && !published ? series(0.5).slice(0, -1) : series(0.5) }))
  const job = runner({ toss, clock: () => time, master: masterOf(listing('AAAA'), listing('LATE')) })
  await job.discovery(); await job.settled()
  assert.equal(toss.calls.length, 2)
  assert.equal((await job.overview({})).markets.US.status, 'stale')
  await job.settled()
  assert.equal(toss.calls.length, 2, 'not before the retry interval')
  published = true
  time += tossDiscoveryLimits.retryMs + 1
  await job.discovery(); await job.settled()
  assert.equal(toss.calls.length, 4)
  const { markets } = await job.discovery()
  assert.equal(markets.US.status, 'available')
  assert.equal(markets.US.analyzed, 2)
})

test('broken bars and a last bar without trading produce no signals, as they produce no discovery rows', async () => {
  const last = change => [...series(0.5).slice(0, -1), { ...series(0.5).at(-1), ...change }]
  const answers = { GOOD: series(0.5), NULL: last({ open: null, high: null }), HALT: last({ volume: 0 }) }
  const symbols = Object.keys(answers)
  const toss = tossOf(symbols, symbol => ({ bars: answers[symbol] }))
  const job = runner({ toss, master: masterOf(...symbols.map(symbol => listing(symbol))) })
  await job.discovery(); await job.settled()
  const seen = new Set()
  for (const state of Object.keys(stateNames)) for (const row of (await job.list({ state })).items) seen.add(row.s)
  assert.deepEqual([...seen], ['GOOD'])
  const meta = (await job.overview({})).markets.US
  assert.deepEqual([meta.analyzed, meta.suspended, meta.failed], [1, 1, 1])
  assert.deepEqual((await job.discovery()).markets.US.rows.map(row => row.s), ['GOOD'])
})

test('a history with a missing session is replaced by the whole yfinance series, or excluded without one', async () => {
  const holed = series(0.5).filter(bar => bar.tradingDate !== '2026-12-14')
  const symbols = ['GOOD', 'HOLE', 'SWAP']
  const toss = tossOf(symbols, symbol => ({ bars: symbol === 'GOOD' ? series(0.5) : holed }))
  const job = runner({ toss, master: masterOf(...symbols.map(symbol => listing(symbol))), memberUs: yahooOf(['SWAP']) })
  await job.discovery(); await job.settled()
  const seen = new Map()
  for (const state of Object.keys(stateNames)) for (const row of (await job.list({ state })).items) seen.set(row.s, row.src)
  assert.deepEqual(Object.fromEntries(seen), { GOOD: 'toss', SWAP: 'yahoo' })
  assert.deepEqual((await job.discovery()).markets.US.rows.map(row => row.s).sort(), ['GOOD', 'SWAP'])
  assert.equal((await job.overview({})).markets.US.failed, 1)
})

test('the judged day is fixed: later bars are dropped, and the universe is capped', async () => {
  const later = [...series(0.5), { tradingDate: '2026-12-16', open: 1, high: 1, low: 1, close: 1, volume: 1 }]
  const symbols = ['AAAA', 'BBBB', 'CCCC']
  const toss = tossOf(symbols, () => ({ bars: later }))
  const job = runner({ toss, master: masterOf(...symbols.map(symbol => listing(symbol))), limits: { ...tossDiscoveryLimits, symbols: 2 } })
  await job.discovery(); await job.settled()
  const { markets } = await job.discovery()
  assert.equal(toss.calls.length, 2)
  assert.equal(markets.US.analyzed, 2)
  assert.equal(markets.US.tradingDate, day)
})

function realToss(api) {
  let time = now, inFlight = 0, most = 0
  const calls = []
  const fetchImpl = async url => {
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/oauth2/token') return Response.json({ access_token: 't', token_type: 'Bearer', expires_in: 3600 })
    most = Math.max(most, ++inFlight)
    calls.push(pathname)
    await new Promise(resolve => setImmediate(resolve))
    inFlight--
    return api(pathname, searchParams)
  }
  const toss = createTossProvider({ clientId: 'c', clientSecret: 's', fetchImpl, clock: () => time, sleep: async ms => { time += ms } })
  return { toss, calls, most: () => most }
}
const stamps = [...dates].reverse().map(date => date + 'T05:00:00.000Z')
const candlePage = query => {
  const from = query.get('before') ? stamps.indexOf(query.get('before')) : 0, count = Number(query.get('count'))
  return Response.json({ result: { nextBefore: stamps[from + count] ?? null, candles: stamps.slice(from, from + count).map(timestamp => (
    { timestamp, openPrice: '10', highPrice: '11', lowPrice: '9', closePrice: '10', volume: '5', currency: 'USD' })) } })
}

test('through the real client: one request in flight, two per symbol, nothing left in the shared cache', async () => {
  const h = realToss((path, query) => path === '/api/v1/rankings' ? Response.json({ result: { rankings: [] } }) : candlePage(query))
  const symbols = ['AAAA', 'BBBB', 'CCCC']
  const job = runner({ toss: h.toss, master: masterOf(...symbols.map(symbol => listing(symbol))), memberUs: { screenerSymbols: async () => symbols } })
  await job.discovery(); await job.settled()
  assert.equal(h.calls.filter(path => path === '/api/v1/candles').length, 6)
  assert.equal(h.most(), 1)
  // A foreground read of the same page still goes upstream: the batch cached nothing.
  await h.toss.candles('AAAA', { interval: '1d', adjusted: true, count: 200 })
  assert.equal(h.calls.filter(path => path === '/api/v1/candles').length, 7)
})

test('through the real client: batch failures never open the circuit that order quotes depend on', async () => {
  let down = true
  const h = realToss(path => down ? new Response('', { status: 500 }) : Response.json({ result: path === '/api/v1/prices' ? [] : {} }))
  for (let i = 0; i < 12; i++) await assert.rejects(h.toss.candles('AAAA', { background: true }), { code: 'TOSS_UNAVAILABLE' })
  assert.equal(h.toss.status().circuitOpen, false)
  down = false
  assert.deepEqual(await h.toss.quotes(['AAPL']), [])
})

test('through the real client: a failing master refresh or ranking read leaves order quotes working', async () => {
  const h = realToss(path => path === '/api/v1/prices' ? Response.json({ result: [] })
    : path === '/api/v1/stocks/all' ? Response.json({ result: [] }) : new Response('', { status: 500 }))
  for (let i = 0; i < 8; i++) await assert.rejects(h.toss.stockInfos(['AAAA']), { code: 'TOSS_UNAVAILABLE' })
  for (let i = 0; i < 8; i++) await assert.rejects(h.toss.rankings({ market: 'US', background: true }), { code: 'TOSS_UNAVAILABLE' })
  assert.equal(h.toss.status().circuitOpen, false)
  assert.deepEqual(await h.toss.quotes(['AAPL']), [])
  assert.ok(h.calls.includes('/api/v1/prices'))
  const listing = realToss(() => new Response('', { status: 500 }))
  for (let i = 0; i < 8; i++) await assert.rejects(listing.toss.listedStocks('NASDAQ'), { code: 'TOSS_UNAVAILABLE' })
  assert.equal(listing.toss.status().circuitOpen, false)
})

test('through the real client: a batch 429 is not retried', async () => {
  const h = realToss(() => new Response('', { status: 429 }))
  await assert.rejects(h.toss.candles('AAAA', { background: true }), { code: 'TOSS_RATE_LIMITED' })
  assert.equal(h.calls.length, 1)
})

test('owner routes only: members are refused without a Toss call, and owner results never reach the shared routes or files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'toss-discovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // The routes use the real clock, so the bars end on the session the server expects today.
  const { lastFinalUsDay, lastTradingDayOnOrBefore } = await import('./us-master-provider.mjs')
  const today = lastTradingDayOnOrBefore(lastFinalUsDay(Date.now()))
  if (!today) return t.skip('no US calendar for the current year')
  const live = []
  for (let time = Date.parse(today + 'T12:00:00Z'); live.length < 260; time -= 86_400_000) {
    if (![0, 6].includes(new Date(time).getUTCDay())) live.unshift(new Date(time).toISOString().slice(0, 10))
  }
  const bars = series(0.5).map((bar, i) => ({ ...bar, tradingDate: live[i] }))
  let touched = 0
  const toss = { enabled: true, configured: true, status: () => ({}),
    listedStocks: async market => { touched++; return market === 'NASDAQ' ? [{ symbol: 'ZZZZ', name: '소유자전용종목', securityType: 'STOCK' }] : [] },
    stockInfos: async () => { touched++; return [] },
    rankings: async () => { touched++; return { rankings: [{ symbol: 'ZZZZ' }] } },
    candles: async () => { touched++; return { bars } },
    indicatorCandles: async () => { touched++; return { bars: [] } } }
  const shared = series(0.5).map(({ tradingDate, ...bar }, i) => ({ ...bar, date: live[i] }))
  const memberUs = { screenerSymbols: async () => ['YHOO'], screenerVersion: async () => 'v1',
    screenerSeries: async () => ({ stocks: [{ symbol: 'YHOO', name: 'YHOO', bars: shared }], failed: 0, index: [] }),
    stock: async symbol => symbol === 'YHOO' ? { history: { bars } } : { status: 'unavailable' } }
  const membership = { verify: token => ({ 'a.a.a': { id: 'owner' }, 'b.b.b': { id: 'u1' } })[token] ?? null,
    read: () => ({ status: 'approved' }), isAdmin: id => id === 'owner' }
  const files = { discovery: join(dir, 'toss-discovery.json'), signals: join(dir, 'toss-signals.json') }
  const sharedFile = join(dir, 'discovery-v1.json')
  const app = await buildApp({ toss, membership, memberUs, logger: false, discoveryFile: sharedFile, tossDiscoveryFiles: files,
    usMasterFile: join(dir, 'master.json'), rateLimit: false, memberRateLimit: 1000 })
  t.after(() => app.close())
  const get = (url, token) => app.inject({ url, headers: token ? { authorization: 'Bearer ' + token } : {}, remoteAddress: `10.0.${++address}.1` })
  let address = 0
  const owned = ['/api/v1/toss/us/names?symbols=AAPL', '/api/v1/toss/us/discovery', '/api/v1/toss/us/screener', '/api/v1/toss/us/screener?watch=US:ZZZZ',
    ...signals.map(signal => '/api/v1/toss/us/screener/signals/' + signal.id), ...Object.keys(stateNames).map(state => '/api/v1/toss/us/screener/states/' + state)]
  for (const url of owned) {
    assert.equal((await get(url)).statusCode, 401, url)
    assert.equal((await get(url, 'b.b.b')).statusCode, 403, url)
    assert.equal((await app.inject({ method: 'HEAD', url, headers: { authorization: 'Bearer b.b.b' }, remoteAddress: `10.1.${++address}.1` })).statusCode, 403, 'HEAD ' + url)
  }
  assert.equal(touched, 0)

  const sharedRoutes = ['/api/v1/screener', '/api/v1/screener?watch=US:ZZZZ', '/api/v1/discovery',
    ...signals.map(signal => '/api/v1/screener/signals/' + signal.id), ...Object.keys(stateNames).map(state => '/api/v1/screener/states/' + state)]
  const read = async () => {
    const out = {}
    for (const url of sharedRoutes) { const response = await get(url, 'b.b.b'); assert.equal(response.statusCode, 200, url + ' ' + response.body); out[url] = response.body }
    return out
  }
  const before = await read()
  assert.equal(touched, 0, 'member requests to the shared routes never reach Toss')
  const fileBefore = await readFile(sharedFile, 'utf8')

  assert.equal((await get('/api/v1/toss/us/discovery', 'a.a.a')).statusCode, 200)
  let body
  for (let i = 0; i < 100; i++) {
    body = (await get('/api/v1/toss/us/discovery', 'a.a.a')).json()
    if (!body.run.running && body.markets.US.rows) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(body.markets.US.rows.some(row => row.s === 'ZZZZ' && row.n === '소유자전용종목'))
  assert.match((await get('/api/v1/toss/us/screener?watch=US:ZZZZ', 'a.a.a')).body, /ZZZZ/)

  const afterRun = touched
  assert.deepEqual(await read(), before, 'shared answers are byte for byte what they were before the owner run')
  assert.equal(touched, afterRun)
  for (const url of owned) {
    const response = await get(url, 'b.b.b')
    assert.equal(response.statusCode, 403, url)
    assert.doesNotMatch(response.body, /ZZZZ|소유자전용종목/)
  }
  assert.equal(await readFile(sharedFile, 'utf8'), fileBefore)
  for (const file of Object.values(files)) {
    assert.match(await readFile(file, 'utf8'), /ZZZZ/)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
})
