import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barHalf, barScale, defaultSectorView, sectorCounts, selectSectors } from './sectorBars.ts'

test('bars share one scale so different changes get different lengths', () => {
  const rows = [{ changePercent: 6 }, { changePercent: 3 }, { changePercent: -1.5 }]
  const scale = barScale(rows)
  assert.equal(scale, 6)
  assert.deepEqual(rows.map(row => barHalf(row.changePercent, scale)), [50, 25, 12.5])
})
test('all-zero or empty input draws no bar', () => {
  assert.equal(barScale([{ changePercent: 0 }, { changePercent: 0 }]), null)
  assert.equal(barHalf(0, 5), 0); assert.equal(barHalf(3, null), 0)
})
test('views: top gainers, top losers, turnover, and searchable full list', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ id: String(i), name: i === 3 ? '반도체' : 'S' + i, changePercent: i - 7, turnover: i * 10 }))
  assert.equal(selectSectors(rows, 'gainers').length, 7)
  assert.ok(selectSectors(rows, 'gainers').every(row => row.changePercent > 0))
  assert.equal(selectSectors(rows, 'losers')[0].changePercent, -7)
  assert.equal(selectSectors(rows, 'turnover')[0].turnover, 140)
  assert.equal(selectSectors(rows, 'all').length, 15)
  assert.deepEqual(selectSectors(rows, 'all', '반도').map(row => row.id), ['3'])
})

test('a one-sided day opens on turnover (or the full list) and tab counts show every row on each side', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: 'S' + i, changePercent: i === 0 ? 0.4 : -1 - i, turnover: i }))
  assert.equal(defaultSectorView(rows, true), 'turnover')
  assert.equal(defaultSectorView(rows, false), 'all')
  assert.equal(defaultSectorView(rows.map(({ turnover, ...row }) => row), true), 'all')
  assert.deepEqual(sectorCounts(rows), { gainers: 1, losers: 24, turnover: 25, all: 25 })
})
