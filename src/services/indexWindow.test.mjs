import assert from 'node:assert/strict'
import test from 'node:test'
import { dayBase, latestSession, percentFrom, periodBars } from './indexWindow.ts'

test('1D keeps only the latest KST session and measures from the close before it', () => {
  const bars = [{ time: '2026-12-10T06:29:00Z', close: 100 }, { time: '2026-12-10T06:30:00Z', close: 101 },
    { time: '2026-12-11T00:00:00Z', close: 103 }, { time: '2026-12-11T06:30:00Z', close: 102 }]
  const session = latestSession(bars)
  assert.deepEqual(session.bars.map(bar => bar.close), [103, 102])
  assert.deepEqual([session.date, session.previousClose], ['2026-12-11', 101])
  assert.equal(latestSession(bars.slice(2)).previousClose, null)
  assert.deepEqual(latestSession([]), { bars: [], date: null, previousClose: null })
})

test('a period includes the base close and percentages need a base', () => {
  assert.deepEqual(periodBars([1, 2, 3, 4, 5, 6, 7], 5), [2, 3, 4, 5, 6, 7])
  assert.equal(percentFrom(100, 101), 1)
  assert.equal(percentFrom(null, 101), null)
  assert.equal(percentFrom(100, undefined), null)
})

test('1D measures from the same official previous close as the strip, and says when it cannot', () => {
  const session = latestSession([{ time: '2026-12-10T06:30:00Z', close: 5351 }, { time: '2026-12-11T06:30:00Z', close: 5064.32 }])
  const official = { tradingDate: '2026-12-11', previousClose: 5351.09 }
  const base = dayBase(session, official)
  assert.equal(Math.round(percentFrom(base.value, 5064.32) * 100) / 100, -5.36)
  assert.equal(base.fromPreviousClose, true)
  assert.deepEqual(dayBase(session, { ...official, tradingDate: '2026-12-10' }), { value: 5351, fromPreviousClose: true })
  assert.deepEqual(dayBase(latestSession([{ time: '2026-12-11T00:00:00Z', close: 5200 }])), { value: 5200, fromPreviousClose: false })
})
