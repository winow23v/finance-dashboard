import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, discovery
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  discovery = await server.ssrLoadModule('/src/services/discovery.ts')
})
after(() => server.close())

const item = (id, st) => ({ id, st, first: '2026-12-10' })
const row = (st, strategies) => ({ m: 'KR', x: 'KOSPI', s: '005930', n: '삼성전자', st, first: '2026-12-10', strategies,
  close: 72_000, change: -1.2, money: 1, risks: [], values: { ema20: 71_000, ema50: 70_000, ema100: 69_000, rsi: 55, macd: 1, volumeRatio: 0.9, high60: 75_000 } })
const released = '최근 확정 종가에서 조건을 벗어났습니다'

test('a stock that keeps its uptrend and releases its volume strategy explains each with its own state', () => {
  const mixed = row('kept', [item('uptrend', 'kept'), item('volume', 'released')])
  assert.deepEqual(discovery.filterRows([mixed], 'volume', 'released'), [mixed])
  assert.equal(discovery.reasonText(mixed, 'volume'), released)
  assert.deepEqual(discovery.shownStrategies(mixed, 'volume').map(entry => entry.id), ['volume'])
  assert.equal(discovery.reasonText(mixed, 'uptrend'), 'EMA 20 > 50 > 100 정배열')
  assert.deepEqual(discovery.shownStrategies(mixed, 'uptrend').map(entry => entry.id), ['uptrend'])
  assert.equal(discovery.reasonText(mixed, 'all'), 'EMA 20 > 50 > 100 정배열')
  assert.deepEqual(discovery.shownStrategies(mixed, 'all').map(entry => entry.id), ['uptrend'])
})

test('a fully released stock and a stock meeting several strategies read as before', () => {
  const gone = row('released', [item('uptrend', 'released'), item('volume', 'released')])
  for (const strategy of ['all', 'volume']) {
    assert.equal(discovery.reasonText(gone, strategy), released)
    assert.deepEqual(discovery.shownStrategies(gone, strategy).map(entry => entry.id), ['uptrend', 'volume'])
  }
  const both = row('kept', [item('uptrend', 'kept'), item('volume', 'new')])
  assert.equal(discovery.reasonText(both, 'volume'), '거래량 0.9배 · 가격 동반 상승')
  assert.deepEqual(discovery.shownStrategies(both, 'volume').map(entry => entry.id), ['uptrend', 'volume'])
})

test('the total of a filter comes from the server counts, not from the capped rows', () => {
  const market = { status: 'available', totals: { all: { new: 3, kept: 900, released: 2 }, volume: { new: 1, kept: 40, released: 7 } } }
  assert.equal(discovery.totalOf(market, 'all', 'current'), 903)
  assert.equal(discovery.totalOf(market, 'all', 'kept'), 900)
  assert.equal(discovery.totalOf(market, 'volume', 'released'), 7)
  assert.equal(discovery.totalOf({ status: 'available' }, 'volume', 'released'), null)
})
