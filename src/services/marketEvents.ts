import { krxHolidays } from './marketSession.ts'
import { earlyCloses, holidays as usHolidays } from './usSession.ts'

// Calendar entries this project can state without a new data source: exchange closures and shortened sessions from the
// calendars already kept for session handling, and derivative expiries computed from the exchanges' standing rules.
// Economic release dates, earnings, IPOs and policy meetings have no connected source and are therefore not listed.
export type MarketEvent = {
  date: string; market: 'KR' | 'US'; kind: 'closure' | 'expiry'; title: string
  /** 'confirmed': in the published exchange calendar kept here. 'expected': computed from the usual rule. */
  certainty: 'confirmed' | 'expected'
  time: string; importance: '높음' | '보통'; source: string
}
export const eventKinds = [['closure', '휴장·거래시간 변경'], ['expiry', '옵션·선물 만기']] as const
export const coveredYears: Record<'KR' | 'US', readonly string[]> = { KR: ['2026'], US: ['2026', '2027'] }

const day = (date: Date) => date.toISOString().slice(0, 10)
const weekday = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay()
const shift = (date: string, by: number) => day(new Date(Date.parse(date + 'T12:00:00Z') + by * 86_400_000))
function nthWeekday(year: number, month: number, target: number, nth: number) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  return day(new Date(Date.UTC(year, month - 1, 1 + (target - first + 7) % 7 + 7 * (nth - 1))))
}
const clock = (zone: string) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', month: '2-digit', day: '2-digit' })
/** KST reading of a New York wall-clock time on a date, daylight saving included. */
export function newYorkTimeInKst(date: string, hour: number) {
  for (const offset of [4, 5]) {
    const at = new Date(Date.parse(date + 'T00:00:00Z') + (hour + offset) * 3_600_000)
    const ny = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(at)
    if (Number(ny) !== hour) continue
    const parts = Object.fromEntries(clock('Asia/Seoul').formatToParts(at).map(part => [part.type, part.value]))
    return (parts.day !== date.slice(8) ? '익일 ' : '') + `${parts.hour}:${parts.minute} KST (현지 ${String(hour).padStart(2, '0')}:00)`
  }
  return '시각 미확인'
}

export function monthEvents(month: string): MarketEvent[] {
  const [year, index] = month.split('-').map(Number), label = String(year)
  const events: MarketEvent[] = []
  if (coveredYears.KR.includes(label)) {
    for (const date of krxHolidays) if (date.startsWith(month)) events.push({ date, market: 'KR', kind: 'closure', title: 'KRX 휴장', certainty: 'confirmed', time: '종일', importance: '높음', source: 'KRX 휴장일 목록' })
    if (month === '2026-11') events.push({ date: '2026-11-19', market: 'KR', kind: 'closure', title: 'KRX 정규장 1시간 순연 (수능)', certainty: 'confirmed', time: '10:00–16:30 KST', importance: '보통', source: 'KRX 거래시간' })
    let date = nthWeekday(year, index, 4, 2)
    while ([0, 6].includes(weekday(date)) || krxHolidays.includes(date)) date = shift(date, -1)
    events.push({ date, market: 'KR', kind: 'expiry', title: index % 3 === 0 ? 'KOSPI200 선물·옵션 동시 만기' : 'KOSPI200 옵션 만기', certainty: 'expected', time: '장 마감 기준', importance: index % 3 === 0 ? '높음' : '보통', source: '규칙 계산: 둘째 목요일(휴장 시 직전 거래일)' })
  }
  if (coveredYears.US.includes(label)) {
    for (const [date, name] of Object.entries(usHolidays)) if (date.startsWith(month)) events.push({ date, market: 'US', kind: 'closure', title: `미국 증시 휴장 · ${name}`, certainty: 'confirmed', time: '종일 (현지)', importance: '높음', source: 'NYSE 휴장일 목록' })
    for (const date of earlyCloses) if (date.startsWith(month)) events.push({ date, market: 'US', kind: 'closure', title: '미국 증시 조기 마감', certainty: 'confirmed', time: newYorkTimeInKst(date, 13), importance: '보통', source: 'NYSE 조기 마감 목록' })
    let date = nthWeekday(year, index, 5, 3)
    while ([0, 6].includes(weekday(date)) || usHolidays[date]) date = shift(date, -1)
    events.push({ date, market: 'US', kind: 'expiry', title: index % 3 === 0 ? '미국 선물·옵션 동시 만기' : '미국 월간 옵션 만기', certainty: 'expected', time: newYorkTimeInKst(date, 16), importance: index % 3 === 0 ? '높음' : '보통', source: '규칙 계산: 셋째 금요일(휴장 시 직전 거래일)' })
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.market.localeCompare(b.market))
}
