import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barSummary, dailyChange, paddedRange } from './chartMath.ts'

test('the daily change needs a previous close', () => {
  assert.deepEqual(dailyChange(105, 100), { amount: 5, percent: 5 })
  for (const previous of [null, undefined, 0, NaN]) assert.equal(dailyChange(105, previous), null)
  assert.equal(dailyChange(undefined, 100), null)
})
test('the range follows the data and only identical prices are widened', () => {
  assert.deepEqual(paddedRange(2500, 2600), { minValue: 2500, maxValue: 2600 })
  // A calm day (0.35%) or a quiet exchange-rate week keeps its own range.
  assert.deepEqual(paddedRange(2591, 2600), { minValue: 2591, maxValue: 2600 })
  assert.deepEqual(paddedRange(1382.5, 1383), { minValue: 1382.5, maxValue: 1383 })
  const flat = paddedRange(100, 100)
  assert.ok(flat.minValue < 100 && flat.maxValue > 100 && Math.abs(flat.maxValue - flat.minValue - 1) < 1e-9)
  assert.deepEqual(paddedRange(0, 0), { minValue: -0.5, maxValue: 0.5 })
})
test('a bar is compared with the bar before it; the first bar has no change', () => {
  const bars = [{ time: 'a', close: 10 }, { time: 'b', close: 11, open: 10, high: 12, low: 9 }]
  assert.equal(barSummary(bars).bar.time, 'b')
  assert.ok(Math.abs(barSummary(bars).change.percent - 10) < 1e-9)
  assert.equal(barSummary(bars, 'a').change, null)
  assert.equal(barSummary([]), null)
})
