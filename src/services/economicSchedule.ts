// Placing published release dates and the app's own exchange dates on one Korean calendar. No network, no React.
import { monthEvents } from './marketEvents.ts'

export type ScheduleEvent = {
  source: string; market: 'KR' | 'US'; category: string; title: string; major: boolean
  /** The date at the publishing agency. */
  localDate: string
  /** The published instant; null when the source gives a date only. */
  at: string | null
  /** Set when the agency moved this release after the server first read it. */
  previousDate?: string
}
export type ScheduleSource = { id: string; name: string; url: string; updatedAt: string | null; status: 'ok' | 'stale' | 'unavailable' }
export type ScheduleResponse = { events: ScheduleEvent[]; sources: ScheduleSource[] }

export type Category = 'price' | 'jobs' | 'growth' | 'policy' | 'treasury' | 'market'
export const categories: readonly [Category, string][] = [
  ['price', '물가'], ['jobs', '고용'], ['growth', '경기'], ['policy', '통화정책'], ['treasury', '국채'], ['market', '만기·휴장'],
]
export type CalendarEntry = {
  /** The day the entry sits on: the Korean date of a published instant, otherwise the source's own date. */
  date: string
  market: 'KR' | 'US'; category: Category; title: string; major: boolean
  time: string; status: '확정' | '예정' | '변경' | '예상'
  dot: string
}

const kst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export function kstParts(at: number | string) {
  const part = Object.fromEntries(kst.formatToParts(new Date(at)).map(item => [item.type, item.value]))
  return { date: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` }
}

export function fromSchedule(event: ScheduleEvent): CalendarEntry {
  const placed = event.at ? kstParts(event.at) : null
  const category = categories.some(([id]) => id === event.category) ? event.category as Category : 'growth'
  return {
    date: placed?.date ?? event.localDate, market: event.market, category, title: event.title, major: event.major,
    time: placed ? `${placed.time} KST` : event.market === 'US' ? '현지 날짜 · 시각 미확정' : '시각 미확정',
    status: event.previousDate ? '변경' : placed ? '확정' : '예정', dot: category,
  }
}

function fromExchange(month: string): CalendarEntry[] {
  return monthEvents(month).map(event => ({
    date: event.date, market: event.market, category: 'market', title: event.title, major: false,
    time: event.time, status: event.certainty === 'confirmed' ? '확정' : '예상', dot: event.kind,
  }))
}

const order = (a: CalendarEntry, b: CalendarEntry) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'ko')

export function monthEntries(month: string, events: readonly ScheduleEvent[]) {
  return [...events.map(fromSchedule).filter(entry => entry.date.startsWith(month)), ...fromExchange(month)].sort(order)
}

/** Major releases from `today` (a Korean date) on. A timed release already published today is no longer upcoming. */
export function upcomingMajor(events: readonly ScheduleEvent[], now: number, limit: number) {
  const today = kstParts(now).date
  return events.filter(event => event.major && (!event.at || Date.parse(event.at) > now))
    .map(fromSchedule).filter(entry => entry.date >= today).sort(order).slice(0, limit)
}

/** Whole Korean calendar days from today to the date. */
export function dDay(date: string, today: string) {
  const days = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000)
  return days === 0 ? 'D-DAY' : days > 0 ? `D-${days}` : `D+${-days}`
}
