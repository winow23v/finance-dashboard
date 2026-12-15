import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usDailyCloseLabel, usEndNote } from './usSession.ts'

const et = (day, time) => new Date(`${day}T${time}:00-05:00`)

test('VIX close wording follows US trading days; weekends and holidays are not a delay', () => {
  // Friday 10:00 ET with Thursday's close: the previous session, on time.
  assert.deepEqual(usDailyCloseLabel('2026-12-10', et('2026-12-11', '10:00')), { label: '전일 종가', stale: false })
  // Friday evening with Friday's close.
  assert.deepEqual(usDailyCloseLabel('2026-12-11', et('2026-12-11', '20:00')), { label: '당일 종가', stale: false })
  // Sunday and Monday 08:00 ET with Friday's close: latest session, not late.
  assert.deepEqual(usDailyCloseLabel('2026-12-11', et('2026-12-13', '12:00')), { label: '최근 거래일 종가', stale: false })
  assert.deepEqual(usDailyCloseLabel('2026-12-11', et('2026-12-14', '08:00')), { label: '전일 종가', stale: false })
  // Christmas (Friday 2026-12-25) is a holiday: Thursday's close is still current on Saturday.
  assert.equal(usDailyCloseLabel('2026-12-24', et('2026-12-26', '12:00')).stale, false)
  // Friday 10:00 ET still showing Wednesday: Thursday's close was due by 09:00 ET.
  assert.deepEqual(usDailyCloseLabel('2026-12-09', et('2026-12-11', '10:00')), { label: '최근 거래일 종가', stale: true })
})

test('challenge end note: early close and holiday are named, daylight saving and ordinary Fridays are not', () => {
  // Week of 2026-12-21: Dec 24 13:00 ET early close = Dec 24 18:00Z (final Friday Dec 25 is a holiday).
  assert.match(usEndNote('2026-12-24T18:00:00.000Z', '2026-12-21', 1), /조기 마감/)
  // Holiday moved the end to the previous trading day without an early close (2027-12-24 observed Christmas; Dec 23 close 16:00 ET).
  assert.match(usEndNote('2027-12-23T21:00:00.000Z', '2027-12-20', 1), /휴장일/)
  // Ordinary Friday in winter (21:00Z) and in summer (20:00Z) is neither.
  assert.equal(usEndNote('2026-12-18T21:00:00.000Z', '2026-12-14', 1), null)
  assert.equal(usEndNote('2026-07-17T20:00:00.000Z', '2026-07-13', 1), null)
  assert.equal(usEndNote('2026-12-18T21:00:00.000Z', undefined, 1), null)
})
