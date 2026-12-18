import { test } from 'node:test'
import assert from 'node:assert/strict'
import { flowSummary, parseFlowRows } from './themes.ts'

const day = index => '2026-12-' + String(index).padStart(2, '0')

test('flow windows with a missing day are null and provisional days are left out', () => {
  const rows = [1, 2, 3, 4, 5].map(i => ({ tradingDate: day(i), foreign: i, institution: i === 3 ? null : -1 }))
  const summary = flowSummary([...rows, { tradingDate: day(6), foreign: 99, institution: 99, status: 'provisional' }])
  assert.equal(summary.date, day(5))
  assert.deepEqual(summary.windows.slice(0, 3), [{ days: 1, foreign: 5, institution: -1 }, { days: 5, foreign: 15, institution: null }, { days: 10, foreign: null, institution: null }])
  assert.deepEqual(summary.streak, { foreign: 5, institution: 0 })
})

test('a day with a missing figure stays in the window', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ tradingDate: day(i + 1), foreign: 1, institution: i === 3 ? null : 1 }))
  const summary = flowSummary(parseFlowRows({ rows }).rows)
  assert.equal(summary.windows[1].institution, null)
  assert.equal(summary.streak.institution, 2)
})
