import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createKrxProvider } from './krx-provider.mjs'
import { buildApp } from './server.mjs'

const names = { kospi_dd_trd: ['KOSPI', '코스피'], kosdaq_dd_trd: ['KOSDAQ', '코스닥'] }
const clock = () => Date.parse('2026-12-10T12:00:00Z') // Thursday 21:00 KST
function setup(root, published) {
  const calls = []
  const krx = createKrxProvider({ root, key: 'fixture', retryDelays: [0, 0], clock, fetchImpl(url) {
    calls.push(url.pathname + '@' + url.searchParams.get('basDd'))
    const date = url.searchParams.get('basDd')
    const index = names[url.pathname.split('/').at(-1)]
    const close = index && published[index[0]]?.[date]
    if (!close) return Response.json({ OutBlock_1: [] })
    return Response.json({ OutBlock_1: [{ BAS_DD: date, IDX_CLSS: index[0], IDX_NM: index[1], CLSPRC_IDX: close, FLUC_RT: '0.50' }] })
  } })
  return { krx, calls }
}
const temp = async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-index-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const day = (market, date, price) => JSON.stringify({ row: { tradingDate: date, indexClass: market, indexName: market === 'KOSPI' ? '코스피' : '코스닥', price, changePercent: 0.1, source: 'KRX OPEN API' } })

test('a collected index day is kept once, with close, change, source and collection time', async t => {
  const root = await temp(t)
  const { krx } = setup(root, { KOSPI: { 20261210: '4100.25' } })
  assert.equal((await krx.indices('KOSPI')).price, 4100.25)
  const saved = JSON.parse(await readFile(join(root, 'index-KOSPI-2026-12-10.json'), 'utf8'))
  assert.equal(saved.row.price, 4100.25)
  assert.equal(saved.row.source, 'KRX OPEN API')
  assert.equal(saved.collectedAt, new Date(clock()).toISOString())
  assert.equal((await readdir(root)).filter(file => /^index-KOSPI-\d/.test(file)).length, 1)
  const history = await krx.indexHistory('KOSPI')
  assert.deepEqual(history.bars, [{ tradingDate: '2026-12-10', close: 4100.25, changePercent: 0.5, source: 'KRX OPEN API', collectedAt: saved.collectedAt }])
})

test('history is contiguous: it stops at the first day that was never collected, per market', async t => {
  const root = await temp(t)
  for (const [date, price] of [['2026-12-09', 4080], ['2026-12-07', 4050]]) await writeFile(join(root, `index-KOSPI-${date}.json`), day('KOSPI', date, price))
  const { krx } = setup(root, { KOSPI: { 20261210: '4100.25' } })
  await krx.indices('KOSPI')
  const history = await krx.indexHistory('KOSPI')
  assert.deepEqual(history.bars.map(bar => bar.tradingDate), ['2026-12-09', '2026-12-10'])
  assert.equal(history.stoppedAt, '2026-12-08')
  assert.equal((await krx.indexHistory('KOSDAQ')).status, 'unavailable')
})

test('a file of another market or provider is never read as official history', async t => {
  const root = await temp(t)
  await writeFile(join(root, 'index-KOSPI-2026-12-09.json'), day('KOSDAQ', '2026-12-09', 900))
  const { krx } = setup(root, { KOSPI: { 20261210: '4100.25' } })
  await krx.indices('KOSPI')
  assert.deepEqual((await krx.indexHistory('KOSPI')).bars.map(bar => bar.close), [4100.25])
})

test('index backfill: dry run sends nothing, apply is capped and a rerun skips saved days', async t => {
  const root = await temp(t)
  const published = { KOSPI: {}, KOSDAQ: {} }
  for (const [date, kospi, kosdaq] of [['20261210', '4100', '910'], ['20261209', '4080', '905'], ['20261208', '4060', '900']]) {
    published.KOSPI[date] = kospi
    published.KOSDAQ[date] = kosdaq
  }
  const { krx, calls } = setup(root, published)
  await krx.indices('KOSPI')
  await krx.indices('KOSDAQ')
  for (const market of ['KOSPI', 'KOSDAQ']) {
    const file = join(root, `idx-${market.toLowerCase()}_dd_trd.json`)
    assert.ok(JSON.parse(await readFile(file, 'utf8')).data)
  }
  const before = calls.length
  const plan = await krx.indexBackfill({ targetSessions: 3 })
  assert.equal(plan.requestsNeeded, 4)
  assert.equal(calls.length, before)
  const run = await krx.indexBackfill({ dryRun: false, targetSessions: 3, maxRequests: 3 })
  assert.equal(run.requested, 3)
  assert.equal(run.stopped, 'RUN_LIMIT')
  const rest = await krx.indexBackfill({ dryRun: false, targetSessions: 3 })
  assert.equal(rest.requested, 1)
  assert.equal((await krx.indexBackfill({ targetSessions: 3 })).requestsNeeded, 0)
  assert.deepEqual((await krx.indexHistory('KOSDAQ')).bars.map(bar => bar.close), [900, 905, 910])
})

test('closesOn uses the session of the day, carries a non-trading symbol and waits for an uncollected session', async t => {
  const root = await temp(t)
  const file = (market, date, rows, noTrades = []) => writeFile(join(root, `ohlcv-${market}-${date}.json`), JSON.stringify({ date, rows, noTrades }))
  const bar = (symbol, close) => [symbol, close, close, close, close, 10]
  for (const market of ['KOSPI', 'KOSDAQ', 'ETF', 'ETN']) {
    await file(market, '2026-12-09', market === 'KOSPI' ? [bar('005930', 70000), bar('000660', 200000)] : [bar('999999', 1)])
    await file(market, '2026-12-04', [bar('999998', 1)])
  }
  for (const market of ['KOSPI', 'KOSDAQ', 'ETF', 'ETN']) await file(market, '2026-12-08', market === 'KOSPI' ? [bar('005930', 69000), bar('000100', 5000)] : [bar('999999', 1)])
  const { krx } = setup(root, {})
  const ready = await krx.closesOn('2026-12-09', ['005930', '000100'])
  assert.equal(ready.status, 'ready')
  assert.equal(ready.session, '2026-12-09')
  assert.deepEqual(ready.prices.get('005930'), { close: 70000, date: '2026-12-09' })
  assert.deepEqual(ready.prices.get('000100'), { close: 5000, date: '2026-12-08' })
  assert.equal((await krx.closesOn('2026-12-10', ['005930'])).status, 'pending')
})

test('the index history route is owner/admin only', async t => {
  const owner = '00000000-0000-4000-8000-000000000001', other = '00000000-0000-4000-8000-000000000002'
  const membership = { verify: async token => ({ id: token === 'a.a.a' ? owner : other }), read: async () => ({ status: 'approved' }), isAdmin: id => id === owner }
  const memberKrx = { indexHistory: async market => ({ market, bars: [] }) }
  const app = await buildApp({ logger: false, membership, memberKrx, ownerOnly: false, fx: {}, dart: async () => ({}) })
  t.after(() => app.close())
  const get = token => app.inject({ url: '/api/v1/market/kr/indices/kosdaq/history', headers: { authorization: 'Bearer ' + token } })
  assert.equal((await get('b.b.b')).statusCode, 403)
  const ok = await get('a.a.a')
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json().market, 'KOSDAQ')
})

test('a symlink in place of an index day is not followed', async t => {
  const root = await temp(t)
  const outside = join(await temp(t), 'outside.json')
  await writeFile(outside, day('KOSPI', '2026-12-09', 4080))
  await symlink(outside, join(root, 'index-KOSPI-2026-12-09.json'))
  const { krx } = setup(root, { KOSPI: { 20261210: '4100.25' } })
  await krx.indices('KOSPI')
  assert.deepEqual((await krx.indexHistory('KOSPI')).bars.map(bar => bar.tradingDate), ['2026-12-10'])
})
