import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usDailyCloseLabel } from './usSession.ts'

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
