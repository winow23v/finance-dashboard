// Trading calendar and period arithmetic for the investment challenge. Pure functions of an instant: the server decides
// every start, end and session, never the client clock.
//
// US sessions come from the exchange's published holiday and early-close calendar (NYSE group announcement of the
// 2026-2028 calendar; Nasdaq follows it). A year that is not listed here has NO known sessions: nothing is guessed.
// Keep these two tables identical to src/services/usSession.ts (vps-api/challenge-schedule.test.mjs compares them).
export const usHolidays = [
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]
export const usEarlyCloses = ['2026-11-27', '2026-12-24', '2027-11-26']
export const usCalendarYears = [2026, 2027]

export const challengeWeeks = [1, 2, 4]
export const challengeMarkets = ['KR', 'US', 'KR_US']
export const challengeAmounts = [100_000, 300_000, 500_000, 1_000_000, 5_000_000, 10_000_000, 30_000_000, 50_000_000, 100_000_000]

const dayMs = 86_400_000
const holidaySet = new Set(usHolidays)
const earlySet = new Set(usEarlyCloses)
const addDays = (day, days) => new Date(Date.parse(day + 'T12:00:00Z') + days * dayMs).toISOString().slice(0, 10)
// 0 = Sunday ... 6 = Saturday, for a calendar day.
const weekdayOf = day => new Date(day + 'T12:00:00Z').getUTCDay()

function zoneParts(time, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(time)).map(part => [part.type, part.value]))
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute),
    asUtc: Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) }
}
/** Calendar day (YYYY-MM-DD) of an instant in the exchange's own zone. */
export const newYorkDay = time => zoneParts(time, 'America/New_York').day
export const seoulDay = time => zoneParts(time, 'Asia/Seoul').day

/** The instant at which a wall-clock time (HH:MM) of a calendar day happens in a zone, daylight saving included. */
export function instantAt(day, clock, timeZone) {
  const [hours, minutes] = clock.split(':').map(Number)
  const wanted = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), hours, minutes)
  let guess = wanted
  // Two passes settle the offset, including the hour that straddles a clock change.
  for (let pass = 0; pass < 2; pass++) guess = wanted - (zoneParts(guess, timeZone).asUtc - guess)
  return guess
}

/** Is the day inside a year whose US calendar is published here? */
export const usKnown = day => usCalendarYears.includes(Number(day.slice(0, 4)))
export const usTradingDay = day => usKnown(day) && ![0, 6].includes(weekdayOf(day)) && !holidaySet.has(day)

/** Regular session of a US trading day as instants, or null when the exchange is closed (or the year is not known). */
export function usRegular(day) {
  if (!usTradingDay(day)) return null
  return { day, open: instantAt(day, '09:30', 'America/New_York'), close: instantAt(day, earlySet.has(day) ? '13:00' : '16:00', 'America/New_York'),
    early: earlySet.has(day) }
}

/** Monday of the New York calendar week containing the day (a Sunday belongs to the week that starts the next day). */
function weekMonday(day) {
  const weekday = weekdayOf(day)
  return weekday === 0 ? addDays(day, 1) : addDays(day, 1 - weekday)
}
/** Last US session of the week that starts on `monday`. */
function weekLastSession(monday) {
  for (let offset = 4; offset >= 0; offset--) {
    const session = usRegular(addDays(monday, offset))
    if (session) return session
  }
  return null
}

/**
 * The challenge period for a join at `start`. The week joined is week 1 (Monday to the last US session of that week;
 * a join after that session closed counts the following week). The end is the last regular US session of the final
 * week, so the same week and length always end at the same instant, whatever weekday the member joined.
 * Returns null when the calendar cannot place the end (a week outside the published years): such a challenge is not offered.
 */
export function challengePeriod(start, weeks) {
  if (!challengeWeeks.includes(weeks) || !Number.isFinite(start)) return null
  let monday = weekMonday(newYorkDay(start))
  for (let guard = 0; guard < 3; guard++) {
    const last = weekLastSession(monday)
    if (!last) return null
    if (start < last.close) break
    monday = addDays(monday, 7)
  }
  const finalMonday = addDays(monday, 7 * (weeks - 1))
  const end = weekLastSession(finalMonday)
  if (!end || end.close <= start) return null
  // Every week of the period must be inside the published years, or an unknown holiday could move the end.
  for (let offset = 0; offset < weeks * 7; offset++) if (!usKnown(addDays(monday, offset))) return null
  return { endsAt: end.close, firstWeek: monday, finalWeek: finalMonday, endDay: end.day, early: end.early }
}

// ---- Korea ----
/**
 * Regular KRX session of a KST day through the shared KRX calendar, or null when closed or when the calendar does not
 * cover the year (2027 has no published closures here yet). The after-hours / NXT sessions are not used.
 */
export function krRegular(day, calendar) {
  if (!calendar.known(day) || calendar.closed(day)) return null
  return { day, open: instantAt(day, '09:00', 'Asia/Seoul'), close: instantAt(day, clockOf(calendar.regular(day)), 'Asia/Seoul') }
}
const clockOf = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** Session of a market (KR | US) that contains `time`, or null (closed, holiday, outside hours, or unknown calendar). */
export function openSession(market, time, calendar) {
  const session = market === 'US' ? usRegular(newYorkDay(time)) : krRegular(seoulDay(time), calendar)
  return session && time >= session.open && time < session.close ? session : null
}

/**
 * Trading days left for a market between `now` and `endsAt`, counting today while its session has not closed.
 * `known: false` when some day of the span has no published calendar, so no count is claimed.
 */
export function remainingTradingDays(market, now, endsAt, calendar) {
  const zoneDay = market === 'US' ? newYorkDay : seoulDay
  const session = market === 'US' ? usRegular : day => krRegular(day, calendar)
  const knownDay = market === 'US' ? usKnown : calendar.known
  let count = 0
  for (let day = zoneDay(now), last = zoneDay(endsAt), guard = 0; day <= last && guard < 40; day = addDays(day, 1), guard++) {
    if (!knownDay(day)) return { days: null, known: false }
    const regular = session(day)
    if (regular && regular.close > now && regular.open < endsAt) count++
  }
  return { days: count, known: true }
}

/** Do the selected markets have a published calendar for the whole period? */
export function marketsCovered(markets, now, endsAt, calendar) {
  return markets.every(market => remainingTradingDays(market, now, endsAt, calendar).known)
}
export const marketsOf = choice => choice === 'KR_US' ? ['KR', 'US'] : [choice]

/** The market's last regular trading day that is on or before `time` (the day a final valuation must be priced on). */
export function lastSessionDay(market, time, calendar) {
  const zoneDay = market === 'US' ? newYorkDay : seoulDay
  const session = market === 'US' ? usRegular : day => krRegular(day, calendar)
  const knownDay = market === 'US' ? usKnown : calendar.known
  for (let day = zoneDay(time), guard = 0; guard < 20; day = addDays(day, -1), guard++) {
    // An unpublished day in between could be a holiday: an older session is not claimed as the last one.
    if (!knownDay(day)) return null
    const regular = session(day)
    if (regular && regular.close <= time) return day
  }
  return null
}
