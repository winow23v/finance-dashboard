// Direction of one index over three horizons, from its confirmed daily closes. A comparison of the last close with its
// own moving averages: no score, no probability. A horizon without enough history is withheld.
export type Verdict = '상승 우위' | '하락 우위' | '혼조' | '판단 유보'
export type Horizon = { label: string; verdict: Verdict; basis: string }
type Point = { at: string; value: number }

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
function read(closes: number[], short: number, long: number): Verdict {
  if (closes.length < long) return '판단 유보'
  const last = closes.at(-1)!, fast = mean(closes.slice(-short)), slow = mean(closes.slice(-long))
  if (last > fast && fast > slow) return '상승 우위'
  if (last < fast && fast < slow) return '하락 우위'
  return '혼조'
}
function periodCloses(points: readonly Point[], key: (date: string) => string) {
  const last = new Map<string, number>()
  for (const point of points) last.set(key(point.at.slice(0, 10)), point.value)
  return [...last.values()]
}
const weekKey = (date: string) => {
  const time = Date.parse(date + 'T12:00:00Z'), weekday = new Date(time).getUTCDay()
  return new Date(time - (weekday + 6) % 7 * 86_400_000).toISOString().slice(0, 10)
}

export function judgeIndex(points: readonly Point[]): { date: string | null; horizons: Horizon[] } {
  const rows = points.filter(point => Number.isFinite(point.value) && point.value > 0).sort((a, b) => a.at.localeCompare(b.at))
  const daily = rows.map(point => point.value), weekly = periodCloses(rows, weekKey), monthly = periodCloses(rows, date => date.slice(0, 7))
  return { date: rows.at(-1)?.at.slice(0, 10) ?? null, horizons: [
    { label: '단기 (일봉)', verdict: read(daily, 20, 60), basis: '종가 · 20일 평균 · 60일 평균' },
    { label: '중기 (주봉)', verdict: read(weekly, 13, 26), basis: '주 종가 · 13주 평균 · 26주 평균 (이번 주 포함)' },
    { label: '장기 (월봉)', verdict: read(monthly, 6, 12), basis: '월 종가 · 6개월 평균 · 12개월 평균 (이번 달 포함)' },
  ] }
}
