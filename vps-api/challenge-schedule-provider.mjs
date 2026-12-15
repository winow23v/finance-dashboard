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

// ---- Tradable windows (pre-market, regular, after-market) ----
// A window is a stretch in which orders of this challenge may FILL. The regular helpers above stay regular-only because the
// challenge end, remaining days and final valuation are defined on regular sessions and must not move.
//
// US: Nasdaq/NYSE extended hours 04:00-09:30 and 16:00-20:00 ET; on a listed early-close day the after-market is 13:00-17:00 ET.
// Not offered: daytime / overnight sessions (provider and venue support unverified).
// KR: continuous trading 09:00-15:20 (KRX and NXT main market; 15:20-15:30 is the KRX closing auction, nothing fills at a market
// price) and the KRX/NXT after-market 16:00-20:00 (from 2026-09-14; the single-price after-hours session was replaced by it) on a day
// with standard hours. Which stocks trade in a window is not guessed from a list: a fill needs a trade observed INSIDE the window.
// Not offered: the NXT pre-market 08:00-08:50 (the KRX pre-open closing-price session 08:30-08:40 trades at yesterday's close and
// Toss does not tag the venue, so a non-NXT stock could be filled at an old price; the KRX pre-market is postponed), 08:50-09:00,
// 15:20-16:00, and any day whose hours are shifted (regular session only there).
const usCloseGuardMs = 60_000
const krAfterMarketFrom = '2026-09-14'
const krStandardClose = 15 * 60 + 30
const krClosingAuctionMs = 10 * 60_000

/** Tradable windows of one calendar day of a market, ordered by time; [] when closed or when the calendar is not published. */
export function tradingWindows(market, day, calendar) {
  if (market === 'US') {
    const regular = usRegular(day)
    if (!regular) return []
    const zone = 'America/New_York'
    return [
      { phase: 'pre', open: instantAt(day, '04:00', zone), close: regular.open },
      { phase: 'regular', open: regular.open, close: regular.close },
      // The closing cross can print stamped just after 16:00:00 (13:00 on an early close): after-market fills need a trade a minute later.
      { phase: 'after', open: regular.close, close: instantAt(day, regular.early ? '17:00' : '20:00', zone), fillFrom: regular.close + usCloseGuardMs },
    ]
  }
  const regular = krRegular(day, calendar)
  if (!regular) return []
  const standard = calendar.regular(day) === krStandardClose
  // The closing auction is part of the regular session for the end and settlement, but it is not a fill window.
  const list = [{ phase: 'regular', open: regular.open, close: standard ? regular.close - krClosingAuctionMs : regular.close }]
  if (standard) {
    const zone = 'Asia/Seoul'
    if (day >= krAfterMarketFrom && calendar.after(day) > 16 * 60) list.push({ phase: 'after', open: instantAt(day, '16:00', zone), close: instantAt(day, clockOf(calendar.after(day)), zone) })
  }
  return list
}

/**
 * The tradable window that contains `time`, its close capped at the challenge end (nothing fills at or after `endsAt`, even in
 * an extended session that is still open), or null. Fail closed: unknown calendar, holiday, gap between sessions -> null.
 */
export function tradingWindow(market, time, calendar, endsAt = Infinity) {
  if (!Number.isFinite(time) || !(time < endsAt)) return null
  const day = market === 'US' ? newYorkDay(time) : seoulDay(time)
  const found = tradingWindows(market, day, calendar).find(window => time >= window.open && time < window.close)
  return found ? { ...found, close: Math.min(found.close, endsAt) } : null
}

/** Opening instant of the next tradable window after `time` before `endsAt`; null when none is known (calendar gap, not published). */
export function nextTradingOpen(market, time, calendar, endsAt = Infinity) {
  const zoneDay = market === 'US' ? newYorkDay : seoulDay
  const knownDay = market === 'US' ? usKnown : calendar.known
  for (let day = zoneDay(time), guard = 0; guard < 10; day = addDays(day, 1), guard++) {
    if (!knownDay(day)) return null
    const next = tradingWindows(market, day, calendar).find(window => window.open > time)
    if (next) return next.open < endsAt ? next.open : null
  }
  return null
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
