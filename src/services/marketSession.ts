// Which market session it is by the clock, and which market the home screen should lead with. A session says that
// trading is possible; it never says that live data is available.
import { usSession, type UsSession } from './usSession.ts'

export type KrSessionId = 'holiday' | 'before' | 'premarket' | 'opening' | 'regular' | 'closing' | 'aftermarket' | 'done' | 'unknown'
export type KrClock = { id: KrSessionId; label: string; date: string; venues: string }

// KRX closures, the same list the collector uses (vps-api/krx-calendar-provider.mjs); a test keeps them equal.
export const krxHolidays = [
  '01-01', '02-16', '02-17', '02-18', '03-02', '05-01', '05-05', '05-25', '06-03',
  '07-17', '08-17', '09-24', '09-25', '10-05', '10-09', '12-25', '12-31',
].map(date => '2026-' + date)
const coveredYears = new Set(['2026'])
// Days with shifted hours (the 2026 college entrance exam day opens and closes one hour later).
const lateDays: Record<string, number> = { '2026-11-19': 60 }

const labels: Record<KrSessionId, string> = {
  holiday: '휴장', before: '개장 전', premarket: '프리마켓', opening: '장 시작 전', regular: '정규장', closing: '정규장 마감',
  aftermarket: '애프터마켓', done: '거래 종료', unknown: '장 상태 미확인',
}
// Venues keep their own hours: the KOSPI/KOSDAQ indices run in the regular session only, NXT trades its own stock list,
// and the KRX after-market (from 2026-09-14) excludes ETF/ETN. KRX has no pre-market.
const venues: Record<KrSessionId, string> = {
  holiday: '', before: '', done: '', unknown: '',
  premarket: 'NXT 거래 종목만 08:00–08:50',
  opening: 'KRX 동시호가 · 지수는 09:00부터',
  regular: 'KRX 09:00–15:30 · NXT 메인마켓',
  closing: 'KRX 정규장 확정 전',
  aftermarket: 'NXT 15:40–20:00 · KRX 16:00–20:00(ETF·ETN 제외)',
}

const kstParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })

export function krSession(at = new Date()): KrClock {
  const part = Object.fromEntries(kstParts.formatToParts(at).map(item => [item.type, item.value]))
  const date = `${part.year}-${part.month}-${part.day}`
  const state = (id: KrSessionId): KrClock => ({ id, label: labels[id], date, venues: venues[id] })
  if (part.weekday === 'Sat' || part.weekday === 'Sun' || krxHolidays.includes(date)) return state('holiday')
  if (!coveredYears.has(part.year!)) return state('unknown')
  // The late opening moves the regular session; the pre-market and after-market hours of that day are not assumed.
  const late = lateDays[date] ?? 0
  const minutes = Number(part.hour) * 60 + Number(part.minute)
  if (minutes < 8 * 60) return state('before')
  if (minutes < 8 * 60 + 50) return state('premarket')
  if (minutes < 9 * 60 + late) return state('opening')
  if (minutes < 15 * 60 + 30 + late) return state('regular')
  if (minutes < 15 * 60 + 40 + late) return state('closing')
  if (minutes < 20 * 60) return state('aftermarket')
  return state('done')
}

/** The latest KR trading day whose regular session has ended at `at`: the day a confirmed close can exist for. */
export function lastClosedKrDay(at = new Date()): string {
  const now = krSession(at)
  if (['closing', 'aftermarket', 'done'].includes(now.id)) return now.date
  const day = new Date(now.date + 'T00:00:00Z')
  do day.setUTCDate(day.getUTCDate() - 1)
  while ([0, 6].includes(day.getUTCDay()) || krxHolidays.includes(day.toISOString().slice(0, 10)))
  return day.toISOString().slice(0, 10)
}

/** True while either KR index has no close for the last closed session. The two KRX files can arrive hours apart. */
export function awaitingKrIndexClose(quotes: readonly { id: string; status: string; tradingDate?: string | null }[], lastClosedDay: string) {
  // An index that is missing from the response is as unavailable as one that says so.
  return ['kospi', 'kosdaq'].some(id => {
    const quote = quotes.find(item => item.id === id)
    return !quote || quote.status === 'unavailable' || !quote.tradingDate || quote.tradingDate < lastClosedDay
  })
}

export type Focus = 'kr-before' | 'kr-pre' | 'kr-regular' | 'kr-close' | 'kr-after' | 'us-before' | 'us-regular' | 'us-close' | 'holiday'
/** A trading Korean session wins until 20:00 KST; after that, and on Korean holidays, the US session leads. */
export function briefingFocus(kr: KrClock, us: UsSession): Focus {
  if (kr.id === 'regular') return 'kr-regular'
  if (kr.id === 'premarket' || kr.id === 'opening') return 'kr-pre'
  if (kr.id === 'closing') return 'kr-close'
  if (kr.id === 'aftermarket') return 'kr-after'
  if (us.id === 'regular') return 'us-regular'
  if (us.id === 'premarket') return 'us-before'
  if (kr.id === 'before') return 'kr-before'
  if (kr.id === 'done') return 'kr-close'
  return us.id === 'afterhours' ? 'us-close' : 'holiday'
}
export const focusMarket = (focus: Focus) => focus.startsWith('us-') || focus === 'kr-before' ? 'US' as const : 'KR' as const

export type MarketClock = { kr: KrClock; us: UsSession; focus: Focus }
/** Everything the screen words from the clock; a change in any of it must re-render. */
export const clockKey = ({ kr, us, focus }: MarketClock) => [focus, kr.id, us.id, us.label, us.reason ?? ''].join('|')
export function marketClock(at = new Date()): MarketClock {
  const kr = krSession(at), us = usSession(at)
  return { kr, us, focus: briefingFocus(kr, us) }
}
