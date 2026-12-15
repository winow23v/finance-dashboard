import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import {
  challengePeriod, instantAt, lastSessionDay, nextTradingOpen, openSession, remainingTradingDays, tradingWindow, tradingWindows, usEarlyCloses, usHolidays, usRegular,
} from './challenge-schedule-provider.mjs'

const kst = text => Date.parse(text + '+09:00')
const seoul = time => new Date(time + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')
const calendar = createKrxCalendar()

test('the US calendar here is the one the screens use', async () => {
  const source = await readFile(new URL('../src/services/usSession.ts', import.meta.url), 'utf8')
  const holidays = [...source.slice(source.indexOf('const holidays'), source.indexOf('const earlyCloses')).matchAll(/'(\d{4}-\d{2}-\d{2})':/g)].map(match => match[1])
  const early = [...source.slice(source.indexOf('const earlyCloses')).matchAll(/'(\d{4}-\d{2}-\d{2})'/g)].map(match => match[1]).slice(0, usEarlyCloses.length + 5)
  assert.deepEqual(holidays.sort(), [...usHolidays].sort())
  assert.deepEqual(early.slice(0, usEarlyCloses.length).sort(), [...usEarlyCloses].sort())
})

test('daylight saving: the close is 06:00 KST in winter and 05:00 KST in summer, early closes at 03:00 / 02:00', () => {
  assert.equal(seoul(usRegular('2026-12-18').close), '2026-12-19 06:00')
  assert.equal(seoul(usRegular('2026-07-02').close), '2026-07-03 05:00')
  assert.equal(seoul(usRegular('2026-12-24').close), '2026-12-25 03:00')
  assert.equal(seoul(usRegular('2027-11-26').close), '2027-11-27 03:00')
  // The weeks around the clock changes (March 8 and November 1, 2026)
  assert.equal(seoul(usRegular('2026-03-06').close), '2026-03-07 06:00')
  assert.equal(seoul(usRegular('2026-03-09').close), '2026-03-10 05:00')
  assert.equal(seoul(usRegular('2026-10-30').close), '2026-10-31 05:00')
  assert.equal(seoul(usRegular('2026-11-02').close), '2026-11-03 06:00')
  assert.equal(seoul(instantAt('2026-03-08', '09:30', 'America/New_York')), '2026-03-08 22:30')
})

test('same week and length end at the same instant whatever weekday the member joins', () => {
  const ends = ['2026-12-14T00:10:00', '2026-12-14T07:00:00', '2026-12-16T12:00:00', '2026-12-18T22:00:00', '2026-12-19T05:59:00']
    .map(time => challengePeriod(kst(time), 2).endsAt)
  assert.equal(new Set(ends).size, 1)
  assert.equal(seoul(ends[0]), '2026-12-25 03:00') // week 2 ends with the Dec 24 early close
  const one = ['2026-12-14T07:00:00', '2026-12-18T20:00:00'].map(time => challengePeriod(kst(time), 1).endsAt)
  assert.equal(new Set(one).size, 1)
})

test('after the last session of the week the following week is week one', () => {
  const period = challengePeriod(kst('2026-12-19T06:00:00'), 1) // exactly at the close
  assert.equal(period.firstWeek, '2026-12-21')
  assert.equal(seoul(period.endsAt), '2026-12-25 03:00')
  assert.equal(challengePeriod(kst('2026-12-20T12:00:00'), 1).firstWeek, '2026-12-21') // Sunday
  assert.equal(challengePeriod(kst('2026-12-21T05:00:00'), 1).firstWeek, '2026-12-21') // Sunday evening in New York
})

test('a holiday week ends at its last real session; the year boundary needs the published 2027 calendar', () => {
  // Good Friday 2026-04-03: the week ends Thursday 16:00 EDT
  assert.equal(seoul(challengePeriod(kst('2026-03-30T10:00:00'), 1).endsAt), '2026-04-03 05:00')
  // 2027-01-01 holiday: the week of Dec 28 ends Thursday Dec 31 16:00 ET
  assert.equal(seoul(challengePeriod(kst('2026-12-28T10:00:00'), 1).endsAt), '2027-01-01 06:00')
  assert.equal(seoul(challengePeriod(kst('2027-01-04T10:00:00'), 1).endsAt), '2027-01-09 06:00')
  assert.equal(seoul(challengePeriod(kst('2027-12-20T10:00:00'), 1).endsAt), '2027-12-24 06:00') // Dec 24 is the observed Christmas holiday
  // 2028 is not published: nothing is invented.
  assert.equal(challengePeriod(kst('2027-12-27T10:00:00'), 1), null)
  assert.equal(challengePeriod(kst('2027-12-20T10:00:00'), 4), null)
  assert.equal(challengePeriod(kst('2026-12-15T10:00:00'), 3), null)
})

test('Korean trading days come only from a published KRX calendar', () => {
  const end = challengePeriod(kst('2026-12-15T10:00:00'), 2).endsAt
  assert.deepEqual(remainingTradingDays('KR', kst('2026-12-15T10:00:00'), end, calendar), { days: 8, known: true }) // 15-18, 21-24; 25 closed
  assert.equal(remainingTradingDays('KR', kst('2026-12-15T10:00:00'), challengePeriod(kst('2026-12-15T10:00:00'), 4).endsAt, calendar).known, false)
  assert.equal(remainingTradingDays('US', kst('2026-12-15T10:00:00'), challengePeriod(kst('2026-12-15T10:00:00'), 4).endsAt, calendar).known, true)
  const published = createKrxCalendar(JSON.stringify({ years: [2027], closed: ['2027-01-01', '2027-02-08', '2027-02-09'] }))
  assert.equal(remainingTradingDays('KR', kst('2026-12-29T10:00:00'), kst('2027-01-05T06:00:00'), published).known, true)
  assert.equal(published.closed('2027-01-01'), true)
})

test('sessions: the day a closing time passes it is over; weekends, holidays and unknown years have none', () => {
  assert.ok(openSession('KR', kst('2026-12-15T09:00:00'), calendar))
  assert.ok(openSession('KR', kst('2026-12-15T15:29:59'), calendar))
  assert.equal(openSession('KR', kst('2026-12-15T15:30:00'), calendar), null)
  assert.equal(openSession('KR', kst('2026-12-25T10:00:00'), calendar), null)
  assert.equal(openSession('KR', kst('2026-12-19T10:00:00'), calendar), null)
  assert.equal(openSession('KR', kst('2027-01-05T10:00:00'), calendar), null) // not published
  assert.ok(openSession('US', kst('2026-12-15T23:30:00'), calendar))
  assert.equal(openSession('US', kst('2026-12-15T23:29:00'), calendar), null)
  assert.ok(openSession('US', kst('2026-12-16T05:59:00'), calendar))
  assert.equal(openSession('US', kst('2026-12-16T06:00:00'), calendar), null)
  assert.equal(openSession('US', kst('2026-12-25T03:00:00'), calendar), null) // early close 13:00 ET
  assert.equal(openSession('US', kst('2027-07-06T00:30:00'), calendar), null) // Monday July 5 2027 holiday (New York day)
  assert.equal(openSession('US', kst('2028-01-04T00:30:00'), calendar), null)
})

test('final valuation day: the market\'s last session that had closed by the end', () => {
  const end = challengePeriod(kst('2026-12-15T10:00:00'), 1).endsAt // Fri Dec 18 16:00 ET
  assert.equal(lastSessionDay('US', end, calendar), '2026-12-18')
  assert.equal(lastSessionDay('KR', end, calendar), '2026-12-18')
  const holidayEnd = challengePeriod(kst('2026-12-21T10:00:00'), 1).endsAt // Dec 24 early close; Dec 25 closed
  assert.equal(lastSessionDay('US', holidayEnd, calendar), '2026-12-24')
  assert.equal(lastSessionDay('KR', holidayEnd, calendar), '2026-12-24')
  assert.equal(lastSessionDay('KR', kst('2027-01-09T06:00:00'), calendar), null)
})

// ---- v3.20.3 tradable windows ----
const phaseAt = (market, time, endsAt) => tradingWindow(market, time, calendar, endsAt)?.phase ?? null

test('US windows follow New York time across the daylight-saving change (winter and summer)', () => {
  const winter = tradingWindows('US', '2026-12-15', calendar).map(w => [w.phase, seoul(w.open), seoul(w.close)])
  assert.deepEqual(winter, [['pre', '2026-12-15 18:00', '2026-12-15 23:30'], ['regular', '2026-12-15 23:30', '2026-12-16 06:00'], ['after', '2026-12-16 06:00', '2026-12-16 10:00']])
  const summer = tradingWindows('US', '2026-07-14', calendar).map(w => [w.phase, seoul(w.open), seoul(w.close)])
  assert.deepEqual(summer, [['pre', '2026-07-14 17:00', '2026-07-14 22:30'], ['regular', '2026-07-14 22:30', '2026-07-15 05:00'], ['after', '2026-07-15 05:00', '2026-07-15 09:00']])
  // a day on each side of the March 2026 change (Mar 8): the same New York hours move by one hour in Seoul
  assert.equal(seoul(tradingWindows('US', '2026-03-06', calendar)[0].open), '2026-03-06 18:00')
  assert.equal(seoul(tradingWindows('US', '2026-03-09', calendar)[0].open), '2026-03-09 17:00')
})

test('US early close shortens the after-market; holidays, weekends and unpublished years have no window', () => {
  const early = tradingWindows('US', '2026-12-24', calendar)
  assert.deepEqual(early.map(w => [w.phase, seoul(w.open), seoul(w.close)]).slice(1), [['regular', '2026-12-24 23:30', '2026-12-25 03:00'], ['after', '2026-12-25 03:00', '2026-12-25 07:00']])
  for (const day of ['2026-12-25', '2026-12-19', '2026-12-20', '2028-03-01', '2025-12-15']) assert.deepEqual(tradingWindows('US', day, calendar), [], day)
})

test('Korea: windows on a standard day, none on holidays, weekends, shifted days (regular only) or unpublished years', () => {
  assert.deepEqual(tradingWindows('KR', '2026-12-15', calendar).map(w => [w.phase, seoul(w.open), seoul(w.close)]),
    [['pre', '2026-12-15 08:00', '2026-12-15 08:50'], ['regular', '2026-12-15 09:00', '2026-12-15 15:30'], ['after', '2026-12-15 16:00', '2026-12-15 20:00']])
  assert.deepEqual(tradingWindows('KR', '2026-11-19', calendar).map(w => [w.phase, seoul(w.close)]), [['regular', '2026-11-19 16:30']])
  for (const day of ['2026-12-25', '2026-12-31', '2026-12-19', '2027-01-04']) assert.deepEqual(tradingWindows('KR', day, calendar), [], day)
  // before the KRX after-market started (2026-09-14) it is not offered
  assert.deepEqual(tradingWindows('KR', '2026-09-11', calendar).map(w => w.phase), ['pre', 'regular'])
})

test('boundaries are half-open: the open instant belongs to the new window, the close instant to none', () => {
  assert.equal(phaseAt('KR', kst('2026-12-15T07:59:59')), null)
  assert.equal(phaseAt('KR', kst('2026-12-15T08:00:00')), 'pre')
  assert.equal(phaseAt('KR', kst('2026-12-15T08:50:00')), null)
  assert.equal(phaseAt('KR', kst('2026-12-15T09:00:00')), 'regular')
  assert.equal(phaseAt('KR', kst('2026-12-15T15:30:00')), null)
  assert.equal(phaseAt('KR', kst('2026-12-15T16:00:00')), 'after')
  assert.equal(phaseAt('KR', kst('2026-12-15T20:00:00')), null)
  assert.equal(phaseAt('US', kst('2026-12-15T23:30:00')), 'regular')
  assert.equal(phaseAt('US', kst('2026-12-16T06:00:00')), 'after')
  assert.equal(phaseAt('US', kst('2026-12-16T10:00:00')), null)
})

test('the challenge end caps every window, including an extended session that is still open', () => {
  const end = usRegular('2026-12-24').close // 13:00 ET early close; the after-market runs to 17:00 ET
  assert.equal(phaseAt('US', end - 1, end), 'regular')
  assert.equal(phaseAt('US', end, end), null)
  assert.equal(phaseAt('US', end + 60_000, end), null)
  assert.equal(phaseAt('US', end + 60_000), 'after') // without the end it would be open
  assert.equal(tradingWindow('US', end - 1, calendar, end).close, end)
  assert.equal(phaseAt('KR', Number.NaN), null)
})

test('the next opening is placed only from a published calendar', () => {
  assert.equal(nextTradingOpen('KR', kst('2026-12-15T21:00:00'), calendar), kst('2026-12-16T08:00:00'))
  assert.equal(nextTradingOpen('KR', kst('2026-12-18T21:00:00'), calendar), kst('2026-12-21T08:00:00'))
  assert.equal(nextTradingOpen('KR', kst('2026-12-30T21:00:00'), calendar), null) // 12-31 closed, then 2027 unpublished
  assert.equal(nextTradingOpen('KR', kst('2026-12-15T21:00:00'), calendar, kst('2026-12-16T07:00:00')), null) // the challenge ends first
  assert.equal(nextTradingOpen('US', kst('2026-12-25T10:00:00'), calendar), instantAt('2026-12-28', '04:00', 'America/New_York'))
})

test('the regular helpers are unchanged: end, remaining days and settlement still use the regular session only', () => {
  assert.equal(openSession('KR', kst('2026-12-15T08:30:00'), calendar), null)
  assert.equal(openSession('KR', kst('2026-12-15T16:30:00'), calendar), null)
  assert.equal(openSession('US', kst('2026-12-16T06:30:00'), calendar), null)
  assert.equal(challengePeriod(kst('2026-12-15T10:00:00'), 2).endsAt, usRegular('2026-12-24').close)
})
