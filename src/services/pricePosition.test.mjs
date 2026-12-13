import assert from 'node:assert/strict'
import test from 'node:test'
import { pricePosition } from './pricePosition.ts'

const bar = (index, close) => ({ tradingDate: 'd' + index, open: close, high: close + 1, low: close - 1, close, volume: 1 })

test('position is measured within the last 250 sessions only', () => {
  const bars = [bar(0, 1000), ...Array.from({ length: 250 }, (_, index) => bar(index + 1, 100 + (index % 2) * 10))]
  const result = pricePosition(bars)
  assert.deepEqual([result.low, result.high, result.sessions, result.fullYear, result.from], [99, 111, 250, true, 'd1'])
  assert.equal(result.position, (110 - 99) / 12)
})

test('a shorter sample is labelled by its real length, and too few bars give nothing', () => {
  assert.equal(pricePosition(Array.from({ length: 30 }, (_, index) => bar(index, 100 + index))).fullYear, false)
  assert.equal(pricePosition(Array.from({ length: 19 }, (_, index) => bar(index, 100))), null)
})
