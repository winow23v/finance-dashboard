import assert from 'node:assert/strict'
import test from 'node:test'
import { parseValuationRows, valuationStats } from './valuationStats.ts'

const day = (date, total, netFlow, status = 'complete') => ({ date, status, total, netFlow })
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`)

test('a top-up is neither a gain nor the end of a drawdown', () => {
  const before = valuationStats([day('2026-12-07', 1_000_000, 1_000_000), day('2026-12-08', 900_000, 1_000_000)])
  near(before.cumulative.returnPercent, -10)
  near(before.drawdown.percent, -10)
  const after = valuationStats([day('2026-12-07', 1_000_000, 1_000_000), day('2026-12-08', 900_000, 1_000_000), day('2026-12-09', 5_900_000, 6_000_000)])
  near(after.cumulative.returnPercent, -10)
  assert.equal(after.cumulative.pnl, -100_000)
  near(after.drawdown.percent, -10)
  near(after.daily.returnPercent, 0)
})

test('drawdown is measured on the flow-adjusted growth from its own peak', () => {
  const stats = valuationStats([day('2026-12-07', 100, 100), day('2026-12-08', 120, 100), day('2026-12-09', 90, 100), day('2026-12-10', 110, 100)])
  near(stats.drawdown.percent, -25)
  assert.deepEqual([stats.drawdown.peak, stats.drawdown.trough], ['2026-12-08', '2026-12-09'])
  near(stats.cumulative.returnPercent, 10)
})

test('money taken out is not a loss', () => {
  const stats = valuationStats([day('2026-12-07', 1000, 1000), day('2026-12-08', 500, 450)])
  near(stats.cumulative.returnPercent, 5)
  assert.equal(stats.cumulative.pnl, 50)
})

test('one record, or only unfinished ones, gives no return and no drawdown', () => {
  for (const rows of [[], [day('2026-12-07', 1000, 1000)], [day('2026-12-07', null, null, 'pending'), day('2026-12-08', null, 1000, 'partial')]]) {
    const stats = valuationStats(rows)
    assert.deepEqual([stats.daily, stats.weekly, stats.monthly, stats.cumulative, stats.drawdown], [null, null, null, null, null])
  }
})

test('daily needs the previous weekday; week and month need a record near their start', () => {
  const gap = valuationStats([day('2026-12-08', 100, 100), day('2026-12-10', 110, 100)])
  assert.equal(gap.daily, null)
  assert.equal(gap.weekly, null)
  const monday = valuationStats([day('2026-12-11', 100, 100), day('2026-12-14', 110, 100)])
  assert.equal(monday.daily.from, '2026-12-11')
  const long = valuationStats([day('2026-11-16', 100, 100), day('2026-12-09', 105, 100), day('2026-12-16', 126, 100)])
  assert.equal(long.weekly.from, '2026-12-09')
  near(long.weekly.returnPercent, 20)
  assert.equal(long.monthly.from, '2026-11-16')
})

test('rows are validated and put in date order', () => {
  assert.deepEqual(parseValuationRows({ rows: [day('2026-12-08', 2, 1), day('2026-12-07', 1, 1)] }).map(row => row.date), ['2026-12-07', '2026-12-08'])
  assert.throws(() => parseValuationRows({ rows: [{ date: 'x', status: 'complete' }] }))
  assert.throws(() => parseValuationRows({}))
})
