// Mock-only tests: no Toss credentials or network. Live Toss behaviour for US symbols is NOT verified here.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildApp } from './server.mjs'
import { createTossProvider, tossEndpointAllowed } from './toss-provider.mjs'
import { appSymbol, createTossUsHistory, createUsMaster, lastFinalUsDay } from './us-master-provider.mjs'

const lists = {
  NASDAQ: [{ symbol: 'PLTR', name: '팔란티어', securityType: 'STOCK' }, { symbol: 'QQQM', name: '인베스코 나스닥 100', securityType: 'FOREIGN_ETF' }, { symbol: 'ABCW', name: '워런트', securityType: 'STOCK_WARRANTS' }],
  NYSE: [{ symbol: 'BRK.B', name: '버크셔 해서웨이 B', securityType: 'STOCK' }],
  AMEX: [{ symbol: 'FNGU', name: '팡 ETN', securityType: 'ETN' }],
  US_ETC: [],
}
const english = { PLTR: 'PALANTIR TECHNOLOGIES INC', 'BRK.B': 'BERKSHIRE HATHAWAY INC' }
function fakeToss(over = {}) {
  const calls = []
  return { calls, enabled: true, configured: true,
    async listedStocks(market) { calls.push(market); return lists[market] },
    async stockInfos(symbols) { calls.push('info'); return symbols.map(symbol => ({ symbol, englishName: english[symbol] })) },
    ...over }
}

test('the listing endpoint is the only new path on the read-only allowlist', () => {
  assert.equal(tossEndpointAllowed('/api/v1/stocks/all'), true)
  for (const path of ['/api/v1/orders', '/api/v1/holdings', '/api/v1/stocks/all/x', '/api/v1/accounts']) assert.equal(tossEndpointAllowed(path), false)
})

test('master: search by ticker, Korean and English name; exchange and type kept; warrants excluded; saved copy reused', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'us-master-')); t.after(() => rm(dir, { recursive: true }))
  const file = join(dir, 'master.json'), toss = fakeToss()
  const master = createUsMaster({ toss, file })
  assert.equal((await master.search('pltr')).status, 'building')
  await master.settled()
  assert.deepEqual((await master.search('pltr')).items[0], { symbol: 'PLTR', name: '팔란티어', englishName: 'PALANTIR TECHNOLOGIES INC', exchange: 'NASDAQ', type: 'STOCK' })
  assert.equal((await master.search('팔란')).items[0].symbol, 'PLTR')
  assert.equal((await master.search('berkshire')).items[0].symbol, 'BRK-B')
  assert.equal((await master.search('BRK.B')).items[0].exchange, 'NYSE')
  assert.equal((await master.search('qqqm')).items[0].type, 'ETF')
  assert.equal((await master.search('fngu')).items[0].type, 'ETN')
  assert.equal((await master.search('abcw')).items.length, 0)
  assert.equal((await master.search('')).total, 4)
  const second = fakeToss()
  const restarted = createUsMaster({ toss: second, file })
  assert.equal((await restarted.search('pltr')).status, 'ready')
  assert.equal(second.calls.length, 0, 'a fresh saved master needs no provider call')
})

test('master: a failed or shrunken refresh keeps the last good list and is not retried on every keystroke', async () => {
  let now = Date.parse('2026-12-17T00:00:00Z'), mode = 'ok', calls = 0
  const toss = fakeToss({ async listedStocks(market) {
    calls++
    if (mode === 'fail') throw Object.assign(new Error(), { code: 'TOSS_UNAVAILABLE' })
    return mode === 'short' ? (market === 'NYSE' ? lists.NYSE : []) : lists[market]
  } })
  const master = createUsMaster({ toss, clock: () => now })
  await master.search('p'); await master.settled()
  for (const next of ['fail', 'short']) {
    mode = next; now += 25 * 3_600_000
    await master.search('p'); await master.settled()
    const result = await master.search('pltr')
    assert.equal(result.total, 4, next)
    assert.equal(result.items[0].symbol, 'PLTR', next)
    const before = calls
    await master.search('pltr'); await master.settled()
    assert.equal(calls, before, 'cooldown after ' + next)
  }
})

test('only finished New York days are final', () => {
  assert.equal(lastFinalUsDay(Date.parse('2026-12-16T18:00:00Z')), '2026-12-15') // 13:00 ET, session running
  assert.equal(lastFinalUsDay(Date.parse('2026-12-17T00:30:00Z')), '2026-12-15') // 19:30 ET, after-market running
  assert.equal(lastFinalUsDay(Date.parse('2026-12-17T01:06:00Z')), '2026-12-16') // 20:06 ET
  assert.equal(lastFinalUsDay(Date.parse('2026-07-16T00:06:00Z')), '2026-07-15') // 20:06 EDT
})

const bar = (tradingDate, close) => ({ tradingDate, open: close, high: close + 1, low: close - 1, close, volume: 100, currency: 'USD' })
function candleToss(rows) {
  const calls = []
  return { calls, async candles(symbol, options) {
    calls.push([symbol, options.adjusted])
    return { bars: rows.map(([day, close]) => bar(day, options.adjusted ? close : close * 2)) }
  } }
}
const master = { find: async symbol => symbol === 'BRK-B' ? { raw: 'BRK.B', name: '버크셔', englishName: null, exchange: 'NYSE', type: 'STOCK' } : null }

test('history: the running day is excluded, adjusted and raw stay separate, one upstream read per symbol', async () => {
  const toss = candleToss([['2026-12-14', 100], ['2026-12-15', 110], ['2026-12-16', 999]])
  const history = createTossUsHistory({ toss, master, clock: () => Date.parse('2026-12-16T18:00:00Z') })
  const [a, b] = await Promise.all([history('BRK-B'), history('BRK-B')])
  assert.equal(a, b)
  assert.deepEqual(toss.calls, [['BRK.B', true], ['BRK.B', false]])
  assert.equal(a.status, 'available')
  assert.equal(a.tradingDate, '2026-12-15')
  assert.equal(a.quote.changePercent, 10)
  assert.equal(a.history.adjustment, 'split-adjusted')
  assert.equal(a.history.completeness, 'complete')
  assert.deepEqual(a.history.rawCloses, [['2026-12-14', 200], ['2026-12-15', 220]])
  assert.equal(a.listing.exchange, 'NYSE')
  await history('BRK-B')
  assert.equal(toss.calls.length, 2)
})

test('history: one missing trading session is not complete; weekends and holidays are not holes', async () => {
  const clock = () => Date.parse('2026-12-16T18:00:00Z')
  const read = days => createTossUsHistory({ toss: candleToss(days.map(day => [day, 10])), master, clock })('PLTR')
  assert.equal((await read(['2026-12-10', '2026-12-11', '2026-12-15'])).history.completeness, 'missing-observations')
  assert.equal((await read(['2026-12-11', '2026-12-14', '2026-12-15'])).history.completeness, 'complete')
  assert.equal((await read(['2026-11-25', '2026-11-27', '2026-11-30'])).history.completeness, 'complete')
})

test('history through the real provider: 550 bars are paged in three requests per series', async () => {
  const days = []
  for (let time = Date.parse('2026-12-15T05:00:00Z'); days.length < 700; time -= 86_400_000) {
    if (![0, 6].includes(new Date(time).getUTCDay())) days.push(new Date(time).toISOString())
  }
  const calls = []
  let now = Date.parse('2026-12-16T18:00:00Z')
  const fetchImpl = async url => {
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/oauth2/token') return Response.json({ access_token: 't', token_type: 'Bearer', expires_in: 3600 })
    const count = Number(searchParams.get('count')), before = searchParams.get('before')
    assert.ok(count <= 200)
    calls.push(searchParams.get('adjusted'))
    const from = before ? days.indexOf(before) : 0, page = days.slice(from, from + count)
    return Response.json({ result: { nextBefore: days[from + count] ?? null, candles: page.map(timestamp => (
      { timestamp, openPrice: '10', highPrice: '11', lowPrice: '9', closePrice: '10', volume: '5', currency: 'USD' })) } })
  }
  const toss = createTossProvider({ enabled: true, clientId: 'c', clientSecret: 's', fetchImpl, clock: () => now, sleep: async ms => { now += ms } })
  const result = await createTossUsHistory({ toss, master: { find: async () => null }, clock: () => now })('PLTR')
  assert.equal(result.history.bars.length, 550)
  assert.equal(result.analysisStatus, 'available')
  assert.deepEqual(calls, ['true', 'true', 'true', 'false', 'false', 'false'])
})

test('history: a cached answer expires when the next daily bar becomes final', async () => {
  let now = Date.parse('2026-12-17T01:00:00Z') // 20:00 ET
  const toss = candleToss([['2026-12-14', 100], ['2026-12-15', 110], ['2026-12-16', 120]])
  const history = createTossUsHistory({ toss, master, clock: () => now })
  assert.equal((await history('PLTR')).tradingDate, '2026-12-15')
  now += 6 * 60_000
  assert.equal((await history('PLTR')).tradingDate, '2026-12-16')
})

test('history: old bars are stale, too few bars are unavailable, provider failures are thrown for the fallback', async () => {
  const clock = () => Date.parse('2026-12-16T18:00:00Z')
  assert.equal((await createTossUsHistory({ toss: candleToss([['2026-12-10', 1.5], ['2026-12-11', 2]]), master, clock })('PLTR')).status, 'stale')
  assert.deepEqual(await createTossUsHistory({ toss: candleToss([['2026-12-16', 2]]), master, clock })('PLTR'), { status: 'unavailable', reason: 'not-published' })
  const broken = { candles: async () => { throw Object.assign(new Error(), { code: 'TOSS_UNAVAILABLE', status: 503 }) } }
  await assert.rejects(createTossUsHistory({ toss: broken, master, clock })('PLTR'), { code: 'TOSS_UNAVAILABLE' })
  assert.equal(appSymbol('BRK.B'), 'BRK-B')
  assert.equal(appSymbol('../etc'), null)
})

test('the US search and history routes answer the owner only and never call Toss for another member', async () => {
  let touched = 0
  const toss = { enabled: true, configured: true, status: () => ({}),
    listedStocks: async market => { touched++; return lists[market] }, stockInfos: async () => { touched++; return [] },
    candles: async () => { touched++; return { bars: [] } } }
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => false }
  const app = await buildApp({ toss, membership, logger: false })
  for (const url of ['/api/v1/toss/us/search?q=pltr', '/api/v1/toss/us/stocks/PLTR/history']) {
    assert.equal((await app.inject({ url })).statusCode, 401, url)
    assert.equal((await app.inject({ url, headers: { authorization: 'Bearer a.b.c' } })).statusCode, 403, url)
  }
  assert.equal(touched, 0)
  await app.close()
})

test('watchlist observations: Toss data served to the owner never appears for a member asking next', async () => {
  let touched = 0
  const bars = Array.from({ length: 40 }, (_, i) => { const at = new Date(Date.now() - (45 - i) * 86_400_000).toISOString()
    return { time: at, timestamp: at, tradingDate: at.slice(0, 10), open: 10, high: 12, low: 9, close: 11, volume: 100 } })
  const toss = { enabled: true, configured: true, status: () => ({}),
    listedStocks: async market => lists[market] ?? [], stockInfos: async () => [], candles: async () => { touched++; return { bars } } }
  const membership = { verify: token => ({ 'a.a.a': { id: 'owner' }, 'b.b.b': { id: 'u1' } })[token] ?? null,
    read: () => ({ status: 'approved' }), isAdmin: id => id === 'owner' }
  const app = await buildApp({ toss, membership, logger: false })
  const ask = token => app.inject({ method: 'POST', url: '/api/v1/market/watchlist/observations', headers: { authorization: 'Bearer ' + token },
    payload: { items: [{ market: 'US', exchange: 'US', symbol: 'ZZZZ' }] } })
  const owner = await ask('a.a.a')
  assert.equal(owner.statusCode, 200, owner.body)
  assert.ok(touched > 0)
  const before = touched
  const member = await ask('b.b.b')
  assert.equal(member.statusCode, 200, member.body)
  assert.equal(touched, before)
  assert.doesNotMatch(member.body, /Toss|"close"|"recent"|"price"/)
  await app.close()
})

test('share classes are asked for in the provider spelling and answered in the app spelling', async () => {
  const seen = []
  const toss = createTossProvider({ clientId: 'c', clientSecret: 's', sleep: async () => {}, fetchImpl: async url => {
    const u = new URL(url)
    if (u.pathname === '/oauth2/token') return Response.json({ access_token: 't', expires_in: 3600 })
    seen.push(u.searchParams.get('symbol') ?? u.searchParams.get('symbols'))
    return Response.json({ result: u.pathname.endsWith('prices') ? [{ symbol: 'BRK.B', lastPrice: '500', currency: 'USD' }] : { candles: [], nextBefore: null } })
  } })
  assert.equal((await toss.quotes(['BRK-B']))[0].symbol, 'BRK-B')
  await toss.candles('BRK-B', { count: 2 })
  assert.deepEqual(seen, ['BRK.B', 'BRK.B'])
})

test('master: the type filter runs before the cap, so a type is not crowded out by the others', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'us-types-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'master.json')
  const item = (symbol, type) => ({ symbol, raw: symbol, name: 'ACME ' + symbol, englishName: null, exchange: 'NYSE', type })
  const items = [...Array.from({ length: 25 }, (_, i) => item('AC' + String.fromCharCode(65 + i), 'STOCK')), item('ZZFUND', 'ETF'), item('ZZNOTE', 'ETN'), item('ZZOTHR', 'OTHER'), item('ZZADRS', 'ADR')]
  await writeFile(file, JSON.stringify({ version: 1, refreshedAt: new Date().toISOString(), namesComplete: true, items }))
  const master = createUsMaster({ toss: { enabled: false, configured: false }, file })
  const symbols = async type => (await master.search('acme', { type })).items.map(found => found.symbol)
  assert.equal((await symbols()).length, 20)
  assert.ok(!(await symbols()).includes('ZZFUND'))
  assert.deepEqual(await symbols('ETP'), ['ZZFUND', 'ZZNOTE'])
  assert.deepEqual(await symbols('ETF'), ['ZZFUND'])
  assert.deepEqual(await symbols('ETN'), ['ZZNOTE'])
  const stocks = await symbols('STOCK')
  assert.equal(stocks.length, 20)
  assert.ok(!stocks.includes('ZZOTHR'))
})
