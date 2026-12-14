import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usHeatmapBasis, usHeatmapWeight, usHeatmapWeights } from './usHeatmap.ts'

test('turnover estimate only when every row has price and volume; otherwise equal tiles', () => {
  const rows = [{ symbol: 'AAPL', price: 200, volume: 10 }, { symbol: 'MSFT', price: 400, volume: 2 }]
  assert.equal(usHeatmapBasis(rows), 'turnover-estimate')
  assert.deepEqual(rows.map(row => usHeatmapWeight(row, 'turnover-estimate')), [2000, 800])
  assert.equal(usHeatmapBasis([...rows, { symbol: 'NVDA', price: 150 }]), 'equal')
  assert.equal(usHeatmapBasis([]), 'equal')
  assert.equal(usHeatmapWeight(rows[0], 'equal'), 1)
})

test('a tiny traded value still gets a readable minimum share, and the map says so', () => {
  const rows = [{ symbol: 'NVDA', price: 100, volume: 300 }, { symbol: 'DELL', price: 100, volume: 1 }]
  const { weights, floored } = usHeatmapWeights(rows, 'turnover-estimate')
  assert.equal(floored, true)
  assert.equal(weights.get('NVDA'), 30000)
  assert.equal(weights.get('DELL'), 30100 * 0.07)
  assert.equal(usHeatmapWeights(rows.map(row => ({ ...row, volume: 100 })), 'turnover-estimate').floored, false)
})
