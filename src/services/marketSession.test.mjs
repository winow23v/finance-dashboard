import assert from 'node:assert/strict'
import test from 'node:test'
import { holidays } from '../../vps-api/krx-calendar-provider.mjs'
import { clockKey, focusMarket, krSession, krxHolidays, marketClock } from './marketSession.ts'

const kst = text => new Date(text + '+09:00')
const focus = text => marketClock(kst(text)).focus

test('the screen and the collector close on the same KRX days', () => assert.deepEqual(krxHolidays, holidays))

test('Korean session boundaries, holidays, an uncovered year and the late exam day', () => {
  const id = text => krSession(kst(text)).id
  const day = ['07:59', '08:00', '08:50', '09:00', '15:29', '15:30', '15:40', '19:59', '20:00'].map(time => id('2026-12-14T' + time))
  assert.deepEqual(day, ['before', 'premarket', 'opening', 'regular', 'regular', 'closing', 'aftermarket', 'aftermarket', 'done'])
  assert.equal(id('2026-12-12T10:00'), 'holiday')
  assert.equal(id('2026-12-31T10:00'), 'holiday')
  assert.equal(id('2027-01-04T10:00'), 'unknown')
  assert.equal(id('2026-11-19T09:30'), 'opening')
  assert.equal(id('2026-11-19T16:00'), 'regular')
})

test('the leading market follows the day across both markets and US daylight saving', () => {
  assert.equal(focus('2026-12-15T07:00'), 'kr-before')
  assert.equal(focus('2026-12-15T08:20'), 'kr-pre')
  assert.equal(focus('2026-12-15T10:00'), 'kr-regular')
  assert.equal(focus('2026-12-15T18:30'), 'kr-after')
  assert.equal(focus('2026-12-15T21:00'), 'us-before')
  assert.equal(focus('2026-12-15T23:30'), 'us-regular')
  // Standard time: 22:30 KST is still pre-market. Daylight time: the US has already opened.
  assert.equal(focus('2026-12-15T22:30'), 'us-before')
  assert.equal(focus('2026-10-15T22:30'), 'us-regular')
  // Friday's US session runs into the Korean Saturday, then only confirmed days remain.
  assert.equal(focus('2026-12-12T01:00'), 'us-regular')
  assert.equal(focus('2026-12-12T07:00'), 'us-close')
  assert.equal(focus('2026-12-13T12:00'), 'holiday')
  assert.equal(focusMarket('kr-before'), 'US')
  assert.equal(focusMarket('kr-close'), 'KR')
})

test('a label that changes within one session id still re-renders', () => {
  // Monday 14:00 KST: the US goes from the weekend closure to "before the open", both closed.
  assert.notEqual(clockKey(marketClock(kst('2026-12-14T13:59'))), clockKey(marketClock(kst('2026-12-14T14:00'))))
})

test('the last closed KR session: today only after the regular close, skipping weekends', async () => {
  const { lastClosedKrDay } = await import('./marketSession.ts')
  assert.equal(lastClosedKrDay(new Date('2026-12-15T21:47:00+09:00')), '2026-12-15')
  assert.equal(lastClosedKrDay(new Date('2026-12-15T11:00:00+09:00')), '2026-12-14')
  assert.equal(lastClosedKrDay(new Date('2026-12-14T08:30:00+09:00')), '2026-12-11')
  assert.equal(lastClosedKrDay(new Date('2026-12-13T12:00:00+09:00')), '2026-12-11')
})

test('the index re-read continues until both KR closes are in', async () => {
  const { awaitingKrIndexClose } = await import('./marketSession.ts')
  const quote = (id, tradingDate, status = 'available') => ({ id, tradingDate, status })
  const day = '2026-12-15'
  assert.equal(awaitingKrIndexClose([quote('kospi', day), quote('kosdaq', '2026-12-14')], day), true)
  assert.equal(awaitingKrIndexClose([quote('kospi', '2026-12-14'), quote('kosdaq', day)], day), true)
  assert.equal(awaitingKrIndexClose([quote('kospi', day), quote('kosdaq', null, 'unavailable')], day), true)
  assert.equal(awaitingKrIndexClose([quote('kospi', day), quote('kosdaq', day)], day), false)
  assert.equal(awaitingKrIndexClose([quote('kospi', day), quote('spx', '2026-12-11')], day), true)
  assert.equal(awaitingKrIndexClose([], day), true)
})
