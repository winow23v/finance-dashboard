import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usHeatmapBasis, usHeatmapWeight } from './usHeatmap.ts'

test('turnover estimate only when every row has price and volume; otherwise equal tiles', () => {
  const rows = [{ symbol: 'AAPL', price: 200, volume: 10 }, { symbol: 'MSFT', price: 400, volume: 2 }]
  assert.equal(usHeatmapBasis(rows), 'turnover-estimate')
  assert.deepEqual(rows.map(row => usHeatmapWeight(row, 'turnover-estimate')), [2000, 800])
  assert.equal(usHeatmapBasis([...rows, { symbol: 'NVDA', price: 150 }]), 'equal')
  assert.equal(usHeatmapBasis([]), 'equal')
  assert.equal(usHeatmapWeight(rows[0], 'equal'), 1)
})
