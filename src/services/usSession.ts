// Derives the NYSE/Nasdaq trading session from the clock. Uses the IANA zone so US daylight saving
// (second Sunday of March to first Sunday of November) is handled by the platform, not by constants.
export type UsSessionId = 'premarket' | 'regular' | 'afterhours' | 'closed'
export type UsSession = { id: UsSessionId; label: string; reason?: string; nextChange: string; nyTime: string; kstTime: string; dst: boolean; earlyClose: boolean }

// Full-day NYSE closures. Verify each year against the exchange calendar before extending.
const holidays: Record<string, string> = {
  '2026-01-01': '신정', '2026-01-19': '마틴 루터 킹 주니어 데이', '2026-02-16': '대통령의 날', '2026-04-03': '성금요일', '2026-05-25': '메모리얼 데이',
  '2026-06-19': '준틴스', '2026-07-03': '독립기념일(대체)', '2026-09-07': '노동절', '2026-11-26': '추수감사절', '2026-12-25': '크리스마스',
  '2027-01-01': '신정', '2027-01-18': '마틴 루터 킹 주니어 데이', '2027-02-15': '대통령의 날', '2027-03-26': '성금요일', '2027-05-31': '메모리얼 데이',
  '2027-06-18': '준틴스(대체)', '2027-07-05': '독립기념일(대체)', '2027-09-06': '노동절', '2027-11-25': '추수감사절', '2027-12-24': '크리스마스(대체)',
}
const earlyCloses = new Set(['2026-11-27', '2026-12-24', '2027-11-26'])

const parts = (date: Date, timeZone: string) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', timeZoneName: 'short',
}).formatToParts(date).map(part => [part.type, part.value]))

export function usSession(date = new Date()): UsSession {
  const ny = parts(date, 'America/New_York')
  const kst = parts(date, 'Asia/Seoul')
  const day = `${ny.year}-${ny.month}-${ny.day}`
  const minutes = Number(ny.hour) * 60 + Number(ny.minute)
  const weekend = ny.weekday === 'Sat' || ny.weekday === 'Sun'
  const holiday = holidays[day]
  const earlyClose = earlyCloses.has(day)
  const close = earlyClose ? 13 * 60 : 16 * 60
  const base = { nyTime: `${day} ${ny.hour}:${ny.minute} ${ny.timeZoneName}`, kstTime: `${kst.year}-${kst.month}-${kst.day} ${kst.hour}:${kst.minute} KST`,
    dst: ny.timeZoneName === 'EDT', earlyClose }
  if (weekend || holiday) return { ...base, id: 'closed', label: '휴장', reason: holiday ? `${holiday} 휴장` : '주말 휴장', nextChange: '다음 거래일 프리마켓 04:00 ET' }
  if (minutes < 4 * 60) return { ...base, id: 'closed', label: '장 시작 전', nextChange: '프리마켓 04:00 ET' }
  if (minutes < 9 * 60 + 30) return { ...base, id: 'premarket', label: '프리마켓', nextChange: '정규장 09:30 ET' }
  if (minutes < close) return { ...base, id: 'regular', label: '정규장', nextChange: `정규장 마감 ${earlyClose ? '13:00' : '16:00'} ET` }
  if (!earlyClose && minutes < 20 * 60) return { ...base, id: 'afterhours', label: '애프터마켓', nextChange: '애프터마켓 종료 20:00 ET' }
  if (earlyClose && minutes < 17 * 60) return { ...base, id: 'afterhours', label: '애프터마켓', nextChange: '애프터마켓 종료 17:00 ET' }
  return { ...base, id: 'closed', label: '장 마감', nextChange: '다음 거래일 프리마켓 04:00 ET' }
}
