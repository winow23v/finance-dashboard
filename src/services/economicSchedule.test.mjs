import test from 'node:test'
import assert from 'node:assert/strict'
import { dDay, fromSchedule, monthEntries, upcomingMajor } from './economicSchedule.ts'

const event = (patch) => ({ source: 'fed', market: 'US', category: 'policy', title: 'FOMC 금리 결정', major: true, localDate: '2026-12-09', at: '2026-12-09T19:00:00.000Z', ...patch })

test('a published time is placed on its Korean date', () => {
  assert.deepEqual([fromSchedule(event({})).date, fromSchedule(event({})).time], ['2026-12-10', '04:00 KST'])
  assert.equal(fromSchedule(event({ localDate: '2026-07-15', at: '2026-07-15T12:30:00.000Z' })).time, '21:30 KST')
  assert.equal(fromSchedule(event({ localDate: '2026-12-15', at: '2026-12-15T13:30:00.000Z' })).time, '22:30 KST')
  assert.ok(monthEntries('2027-01', [event({ localDate: '2026-12-31', at: '2026-12-31T19:00:00.000Z' })]).some(row => row.date === '2027-01-01'))
})

test('a date without a time keeps the date and gets no time', () => {
  const entry = fromSchedule(event({ localDate: '2027-01-27', at: null }))
  assert.deepEqual([entry.date, entry.time, entry.status], ['2027-01-27', '현지 날짜 · 시각 미확정', '예정'])
  assert.equal(fromSchedule(event({ previousDate: '2026-12-08' })).status, '변경')
})

test('D-day counts Korean calendar days', () => {
  assert.equal(dDay('2026-12-17', '2026-12-17'), 'D-DAY')
  assert.equal(dDay('2027-01-01', '2026-12-17'), 'D-15')
  assert.equal(dDay('2026-12-16', '2026-12-17'), 'D+1')
})

test('upcoming keeps major releases that have not been published yet, nearest first', () => {
  const now = Date.parse('2026-12-23T14:00:00Z') // 23:00 KST
  const rows = upcomingMajor([
    event({ title: 'later', localDate: '2027-01-27', at: null }),
    event({ title: 'done today', localDate: '2026-12-23', at: '2026-12-23T13:30:00.000Z' }),
    event({ title: 'minor', major: false, localDate: '2026-12-30', at: null }),
    event({ title: 'next', localDate: '2027-01-15', at: '2027-01-15T13:30:00.000Z' }),
  ], now, 3)
  assert.deepEqual(rows.map(row => row.title), ['next', 'later'])
})
