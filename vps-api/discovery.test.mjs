import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { discoveryConfig as config, evaluateStock, exclusionOf, macdHistogram, strategies } from './discovery-signals-provider.mjs'
import { createDiscovery } from './discovery-store-provider.mjs'
import { createScreener } from './screener-provider.mjs'

const dateOf = i => new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10)
const series = (closes, volume = () => 100_000) => closes.map((close, i) => ({ date: dateOf(i), open: close, high: close * 1.005, low: close * 0.995, close, volume: volume(i) }))
const rising = (length = 200) => series(Array.from({ length }, (_, i) => 10_000 + i * 40))
const falling = (length = 200) => series(Array.from({ length }, (_, i) => 30_000 - i * 60))
const flat = (length = 200) => series(Array(length).fill(10_000))
const ids = (found, state) => found?.strategies.filter(item => !state || item.st === state).map(item => item.id) ?? []
function withLast(bars, patch) {
  const copy = bars.map(bar => ({ ...bar }))
  Object.assign(copy.at(-1), patch)
  return copy
}

test('a steady rise is a kept uptrend with the first day of its run', () => {
  const found = evaluateStock(rising(), 'KR')
  assert.equal(found.st, 'kept')
  assert.deepEqual(ids(found), ['uptrend'])
  assert.equal(found.first, dateOf(config.minBars - 2))
})

test('volume needs both the multiple and the price move; two strategies in one day make one composite row', () => {
  const base = rising()
  const close = base.at(-2).close * 1.05
  const both = evaluateStock(withLast(base, { close, high: close * 1.005, open: close, low: close * 0.99, volume: 300_000 }), 'KR')
  assert.deepEqual(ids(both), ['uptrend', 'volume', 'breakout', 'composite'])
  assert.equal(both.st, 'kept')
  assert.equal(both.strategies.find(item => item.id === 'volume').st, 'new')
  assert.equal(both.strategies.find(item => item.id === 'volume').first, base.at(-1).date)
  assert.ok(!ids(evaluateStock(withLast(flat(), { volume: 900_000 }), 'KR')).includes('volume'))
})

test('new and released come from comparing the last bar with the one before', () => {
  const jump = withLast(flat(), { close: 10_400, high: 10_450, volume: 400_000 })
  const fresh = evaluateStock(jump, 'KR')
  assert.equal(fresh.st, 'new')
  assert.ok(ids(fresh, 'new').includes('volume'))
  const after = [...jump, { date: dateOf(200), open: 9_900, high: 9_950, low: 9_800, close: 9_850, volume: 100_000 }]
  const gone = evaluateStock(after, 'KR')
  assert.equal(gone.st, 'released')
  assert.deepEqual(ids(gone, 'new').concat(ids(gone, 'kept')), [])
  assert.equal(evaluateStock(flat(), 'KR'), null)
  assert.equal(evaluateStock(falling(), 'KR'), null)
})

test('trend reversal and oversold recovery need their confirming condition', () => {
  const dip = [...Array.from({ length: 190 }, (_, i) => 20_000 - i * 30), 14_400, 14_600, 15_000, 15_600, 16_500]
  assert.ok(ids(evaluateStock(series(dip), 'KR')).includes('reversal'))
  assert.ok(!ids(evaluateStock(series(dip.slice(0, -4)), 'KR')).includes('reversal'))
  const crash = [...Array.from({ length: 190 }, () => 20_000), 19_000, 18_000, 17_000, 16_000, 15_000, 14_000, 15_200, 16_300, 17_500]
  assert.ok(ids(evaluateStock(series(crash), 'KR')).includes('oversold'))
  assert.ok(!ids(evaluateStock(series(crash.slice(0, -3)), 'KR')).includes('oversold'))
})

test('a pullback is near support and off the recent high', () => {
  const closes = Array.from({ length: 180 }, (_, i) => 10_000 + i * 50)
  closes.push(19_600, 20_200, 20_800, 20_300, 19_700, 19_100, 18_500)
  const found = evaluateStock(series(closes), 'KR')
  assert.ok(ids(found).includes('pullback'), JSON.stringify(found))
  assert.ok(!ids(evaluateStock(rising(), 'KR')).includes('pullback'))
})

test('MACD starts only once the slow average and the signal line exist', () => {
  const out = macdHistogram(rising(60).map(bar => bar.close))
  assert.equal(out.findIndex(value => value !== null), config.macd.slow + config.macd.signal - 2)
})

test('delayed, short, suspended and broken series are excluded, each with its reason', () => {
  const bars = rising(), date = bars.at(-1).date
  assert.equal(exclusionOf(bars, date), null)
  assert.equal(exclusionOf(bars, dateOf(999)), 'delayed')
  assert.equal(exclusionOf([], date), 'undated')
  assert.equal(exclusionOf(bars.slice(-(config.minBars - 1)), date), 'insufficient')
  assert.equal(exclusionOf(withLast(bars, { volume: 0 }), date), 'suspended')
  assert.equal(exclusionOf(withLast(bars, { close: 0 }), date), 'anomaly')
  assert.equal(exclusionOf(withLast(bars, { volume: NaN }), date), 'anomaly')
})

test('risks are stated only from measured conditions', () => {
  const thin = evaluateStock(series(rising().map(bar => bar.close), () => 100), 'KR')
  assert.ok(thin.risks.some(risk => risk.id === 'liquidity'))
  assert.ok(!evaluateStock(rising(), 'KR').risks.some(risk => risk.id === 'liquidity'))
})

async function run(discovery, market, version, stocks, date, finish = {}) {
  const sink = await discovery.begin(market, version)
  if (!sink) return null
  for (const [symbol, bars] of stocks) sink.add({ x: market, s: symbol, n: symbol }, bars, date, [{ sig: 'uptrend', st: 'held' }, { sig: 'strong-vs-index', st: 'held' }])
  return sink.finish({ date, ...finish })
}
const supported = { KR: true, US: true }

test('results survive a restart, and the same data version is not analysed twice', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'discovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'discovery.json'), bars = rising(), date = bars.at(-1).date
  const first = createDiscovery({ file })
  assert.equal(await run(first, 'KR', 'v1', [['005930', bars], ['000660', flat()]], date), true)
  assert.equal(await first.begin('KR', 'v1'), null)
  assert.deepEqual(await readdir(dir), ['discovery.json'])
  const second = createDiscovery({ file })
  assert.equal(await second.begin('KR', 'v1'), null)
  const { markets } = await second.view({ supported })
  assert.equal(markets.KR.status, 'available')
  assert.equal(markets.KR.analyzed, 2)
  assert.equal(markets.KR.found, 1)
  assert.equal(markets.KR.rows.length, 1)
  assert.equal(markets.US.status, 'preparing')
  // The KOSPI-relative signal is owner-only and never enters the shared result.
  assert.deepEqual(markets.KR.rows[0].signals, [{ sig: 'uptrend', st: 'held' }])
})

test('an incomplete or failed collection keeps the previous result and says so', async () => {
  const discovery = createDiscovery()
  const bars = rising(), date = bars.at(-1).date, next = rising(201), nextDate = next.at(-1).date
  await run(discovery, 'KR', 'v1', [['A', bars]], date)
  assert.equal(await run(discovery, 'KR', 'v2', [['A', next]], nextDate, { complete: false }), false)
  let { KR } = (await discovery.view({ supported })).markets
  assert.equal(KR.tradingDate, date)
  assert.equal(KR.status, 'stale')
  assert.equal(KR.pendingDate, nextDate)
  assert.equal(await run(discovery, 'KR', 'v3', [['A', next], ['B', bars], ['C', bars]], nextDate), false)
  assert.equal(await run(discovery, 'KR', 'v4', [['A', next]], nextDate), true)
  KR = (await discovery.view({ supported })).markets.KR
  assert.equal(KR.tradingDate, nextDate)
  assert.equal(KR.status, 'available')
  assert.equal(await run(discovery, 'KR', 'v5', [['A', bars]], date), false, 'an older day never replaces a newer one')
  discovery.fail('KR')
  assert.equal((await discovery.view({ supported })).markets.KR.status, 'stale')
})

test('the recorded first day survives a window that has slid', async () => {
  const discovery = createDiscovery()
  const all = rising(230)
  await run(discovery, 'KR', 'v1', [['A', all.slice(0, 200)]], all[199].date)
  await run(discovery, 'KR', 'v2', [['A', all.slice(1, 201)]], all[200].date)
  assert.equal((await discovery.view({ supported })).markets.KR.rows[0].first, dateOf(config.minBars - 2))
})

test('US funds are left out of the universe', async () => {
  const discovery = createDiscovery()
  const bars = rising(), date = bars.at(-1).date
  await run(discovery, 'US', 'v1', [['AAPL', bars], ['VOO', bars], ['XLK', bars]], date)
  const { US } = (await discovery.view({ supported })).markets
  assert.equal(US.universe, 1)
  assert.equal(US.excluded.fund, 2)
  assert.deepEqual(US.rows.map(row => row.s), ['AAPL'])
})

test('the screener batch feeds discovery from the bars it already loaded', async () => {
  let reads = 0
  const bars = rising()
  const krx = {
    screenerVersion: async () => 'kr1', screenerStale: async () => false,
    screenerSeries: async market => { reads++; return { date: bars.at(-1).date, suspended: 1, basisBreak: 0, stocks: [{ symbol: market === 'KOSPI' ? '005930' : '035720', name: market, bars }] } },
  }
  const discovery = createDiscovery()
  await createScreener({ krx, discovery })()
  assert.equal(reads, 2)
  const { markets } = await discovery.view({ supported: { KR: true }, stale: { KR: krx.screenerStale } })
  assert.equal(markets.KR.universe, 4)
  assert.equal(markets.KR.excluded.suspended, 2)
  assert.deepEqual(markets.KR.rows.map(row => row.x).sort(), ['KOSDAQ', 'KOSPI'])
  assert.equal(markets.US.status, 'unsupported')
})

test('every strategy has at least two conditions or combines strategies', () => {
  for (const strategy of strategies) assert.ok(strategy.id === 'composite' || strategy.rules.length >= 2, strategy.id)
})

test('the row cap never changes the totals of a strategy and state', async () => {
  const discovery = createDiscovery()
  const bars = rising(), date = bars.at(-1).date
  await run(discovery, 'KR', 'v1', [['A', bars], ['B', bars], ['C', bars]], date)
  const { KR } = (await discovery.view({ supported, limit: 2 })).markets
  assert.equal(KR.rows.length, 2)
  assert.equal(KR.found, 3)
  assert.deepEqual(KR.totals.all, { new: 0, kept: 3, released: 0 })
  assert.deepEqual(KR.totals.uptrend, { new: 0, kept: 3, released: 0 })
  assert.deepEqual(KR.totals.volume, { new: 0, kept: 0, released: 0 })
})
