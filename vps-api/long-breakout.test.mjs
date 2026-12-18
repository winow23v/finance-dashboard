import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atr, discoveryConfig, evaluateLongBreakout, longBreakoutMinBars, longExcluded, longTimeline, scenarioOf, strategies } from './discovery-signals-provider.mjs'
import { runBacktest } from './backtest-engine-provider.mjs'
import { createDiscovery } from './discovery-store-provider.mjs'
import { createThemeAnalysis } from './theme-analysis-provider.mjs'

const day = index => new Date(Date.UTC(2024, 0, 1) + index * 86_400_000).toISOString().slice(0, 10)
const cap = 100_000_000_000
/** Flat at 100 under a slightly higher past, then one cross `ago` sessions before the end. */
function series({ n = 520, ago = 2, after = 103, volume = 5000 } = {}) {
  return Array.from({ length: n }, (_, i) => {
    const up = i >= n - 1 - ago
    const close = up ? after : 100
    return { date: day(i), open: close, high: close + 1, low: close - 1, close, volume: i === n - 1 ? volume : 1000 }
  })
}
const split = (bars, keep = 260) => ({ recent: bars.slice(-keep), older: bars.slice(0, -keep).map(bar => bar.close) })
const judge = (bars, marketCap = cap) => { const { recent, older } = split(bars); return evaluateLongBreakout(recent, { older, marketCap }) }

test('490 bars are needed: the average of the day before the earliest cross must exist', () => {
  assert.equal(longBreakoutMinBars, 490)
  assert.deepEqual(judge(series({ n: 489 })), { judged: false })
  assert.equal(judge(series({ n: 490 })).tech, 'met')
})

test('a cross counts for ten sessions, today included', () => {
  assert.equal(judge(series({ ago: 9 })).breakout.sessionsAgo, 9)
  assert.equal(judge(series({ ago: 0 })).breakout.sessionsAgo, 0)
  assert.deepEqual(judge(series({ ago: 10 })), { judged: true })
})

test('volume is five times the 20 sessions before the judged day', () => {
  assert.equal(judge(series({ volume: 5000 })).tech, 'met')
  const short = judge(series({ volume: 4990 }))
  assert.equal(short.tech, 'near')
  assert.deepEqual(short.reasons, ['volume'])
})

test('gap above the average: inside 10% is met, above it is overheated, below the average is not listed', () => {
  // With k days at `after`, SMA = 100 + k(after-100)/480; solve for an exact gap.
  const at = gap => (100 * (1 + gap / 100) * (480 - 3)) / (480 - 3 * (1 + gap / 100))
  assert.equal(judge(series({ after: at(9.999) })).tech, 'met')
  assert.equal(judge(series({ after: at(10) })).tech, 'met')
  assert.deepEqual(longTimeline(series({ after: at(10) })).at(-1), ['longbreak'])
  const over = judge(series({ after: at(10.01) }))
  assert.equal(over.tech, 'overheated')
  assert.ok(over.reasons.includes('gap'))
  const fallen = series()
  fallen.at(-1).close = fallen.at(-1).low = 99
  assert.deepEqual(judge(fallen), { judged: true })
  // A hair below the average is below it, whatever the displayed two decimals say.
  const hair = series({ after: 101, ago: 2 })
  hair.at(-1).close = 100
  assert.deepEqual(judge(hair), { judged: true })
  assert.deepEqual(longTimeline(hair).at(-1), [])
})

test('market value bounds are inclusive; unknown is never met', () => {
  for (const value of [50_000_000_000, 500_000_000_000]) assert.equal(judge(series(), value).tech, 'met')
  for (const value of [49_999_999_999, 500_000_000_001]) assert.deepEqual(judge(series(), value).reasons, ['marketCap'])
  const unknown = judge(series(), null)
  assert.equal(unknown.tech, 'near')
  assert.equal(unknown.capUnknown, true)
  // Two unmet conditions is not "near".
  assert.equal(judge(series({ volume: 1000 }), 1).tech, undefined)
})

test('preferred shares and SPACs are not judged', () => {
  assert.equal(longExcluded({ name: '삼성전자우', shareClass: '우선주' }), true)
  assert.equal(longExcluded({ name: '하나33호스팩', shareClass: '보통주' }), true)
  assert.equal(longExcluded({ name: '삼성전자', shareClass: '보통주' }), false)
})

test('the backtest timeline agrees with the screen on price and volume, and reads no later bar', () => {
  const bars = series({ ago: 0 })
  const timeline = longTimeline(bars)
  assert.deepEqual(timeline.at(-1), ['longbreak'])
  assert.equal(timeline[488], null)
  assert.deepEqual(longTimeline(bars.slice(0, 500)), timeline.slice(0, 500))
  const short = runBacktest(series({ n: 500 }), { market: 'KR', strategy: 'longbreak', period: '6M' })
  assert.equal(short.status, 'unavailable')
  assert.equal(short.reason, 'insufficient-history')
  assert.equal(runBacktest(series({ n: 560, ago: 30 }), { market: 'KR', strategy: 'longbreak', period: '6M' }).status, 'ok')
})

test('an overheated day is no entry in the backtest either', () => {
  for (const after of [130, 108]) {
    const bars = series({ after, ago: 0 })
    if (after === 108) for (const bar of bars.slice(-6, -1)) Object.assign(bar, { close: 88, open: 88, high: 89, low: 87 })
    assert.equal(judge(bars).tech, 'overheated')
    assert.deepEqual(longTimeline(bars).at(-1), [])
  }
})

test('the seven strategies are unchanged and the new one is not among them', () => {
  assert.equal(strategies.length, 7)
  assert.ok(!strategies.some(item => item.id === 'longbreak'))
  assert.equal(discoveryConfig.version, 1)
})

test('the store keeps the seven results the same and counts what the breakout could not judge', async () => {
  const run = async extra => {
    const discovery = createDiscovery()
    const pass = await discovery.begin('KR', 'v')
    const bars = series({ ago: 0 })
    pass.add({ x: 'KOSPI', s: '000001', n: '가' }, bars.slice(-260), bars.at(-1).date, [], undefined, extra && { ...extra, older: bars.slice(0, -260).map(bar => bar.close) })
    pass.add({ x: 'KOSPI', s: '000002', n: '나' }, bars.slice(-100), bars.at(-1).date, [], undefined, extra && { older: [], marketCap: cap, shareClass: '보통주' })
    pass.add({ x: 'KOSPI', s: '000003', n: '다' }, bars.slice(-260), bars.at(-1).date, [], undefined, extra && { older: [], marketCap: cap, shareClass: '' })
    await pass.finish({ date: bars.at(-1).date })
    return (await discovery.view({ supported: { KR: true }, stale: {} })).markets.KR
  }
  const without = await run(), withLong = await run({ marketCap: cap, shareClass: '보통주' })
  assert.deepEqual(withLong.rows, without.rows)
  assert.deepEqual([withLong.long.judged, withLong.long.insufficient, withLong.long.unknownClass, withLong.long.rows.map(row => row.s)], [1, 1, 1, ['000001']])
})

test('scenario levels need a support and a range, and overheated stocks get none', () => {
  const row = judge(series({ ago: 2 }))
  const plan = scenarioOf(row)
  assert.equal(plan.ok, true)
  assert.ok(plan.stop < plan.entry && plan.entry < plan.target1 && plan.target1 <= plan.target2)
  assert.equal(scenarioOf({ ...row, tech: 'overheated' }).ok, false)
  assert.equal(scenarioOf({ ...row, values: { ...row.values, atr: null } }).ok, false)
  assert.equal(atr(series().slice(0, 14)), null)
})

test('theme strength needs three members and is measured against the median stock', () => {
  const themes = createThemeAnalysis(new Map([['a', ['로봇']], ['b', ['로봇']], ['c', ['로봇', '보안']]]))
  const pass = themes.begin()
  const bars = step => Array.from({ length: 30 }, (_, i) => ({ date: day(i), close: 100 + i * step, volume: 100 }))
  for (const symbol of ['a', 'b', 'c']) pass.add(symbol, bars(2), day(29))
  for (const symbol of ['x', 'y', 'z', 'w']) pass.add(symbol, bars(0), day(29))
  pass.finish(day(29))
  const view = themes.view()
  assert.deepEqual(view.themes.map(item => [item.name, item.members.length, item.strong]), [['로봇', 3, true]])
})

test('a saved result without the breakout is recalculated once and keeps the first days already recorded', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'discovery-')), 'saved.json')
  const bars = series({ ago: 0 }).slice(-260)
  const saved = { tradingDate: bars.at(-1).date, version: 'v', config: discoveryConfig.version, analyzedAt: '2026-01-01T00:00:00Z', universe: 1, analyzed: 1, excluded: {},
    rows: [{ m: 'KR', x: 'KOSPI', s: '000001', n: '가', st: 'kept', first: '2020-01-01', strategies: [{ id: 'volume', st: 'kept', first: '2020-01-01' }], risks: [], values: {} }] }
  await writeFile(file, JSON.stringify({ KR: saved }))
  const discovery = createDiscovery({ file })
  const pass = await discovery.begin('KR', 'v')
  assert.ok(pass)
  pass.add({ x: 'KOSPI', s: '000001', n: '가' }, bars, bars.at(-1).date, [], undefined, { older: [], marketCap: cap, shareClass: '보통주' })
  await pass.finish({ date: bars.at(-1).date })
  assert.equal((await discovery.view({ supported: { KR: true }, stale: {} })).markets.KR.rows[0].first, '2020-01-01')
  assert.equal(await createDiscovery({ file }).begin('KR', 'v'), null)
})

test('the response cap is per class, so a later class is never emptied', async () => {
  const discovery = createDiscovery()
  const pass = await discovery.begin('KR', 'v')
  const add = (symbol, options) => {
    const bars = series({ ago: 0, ...options })
    pass.add({ x: 'KOSPI', s: symbol, n: symbol }, bars.slice(-260), bars.at(-1).date, [], undefined, { older: bars.slice(0, -260).map(bar => bar.close), marketCap: cap, shareClass: '보통주' })
  }
  add('000001', { volume: 3000 }); add('000002', { volume: 3000 }); add('000003', { after: 130 })
  await pass.finish({ date: series().at(-1).date })
  const { long } = (await discovery.view({ supported: { KR: true }, stale: {}, limit: 1 })).markets.KR
  assert.deepEqual([long.total, long.rows.map(row => row.tech)], [3, ['near', 'overheated']])
})
