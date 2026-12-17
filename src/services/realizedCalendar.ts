import type { ClosedTrade } from './performance'
import type { Transaction } from './portfolio'

// Realized results by trading day, from executed records of ONE account. Open and cancelled orders are not records,
// deposits and order reservations are not trades, and a USD sale without its recorded rate is never converted at today's.
export type TradingDay = {
  date: string; trades: Transaction[]
  /** Sells of the day. 0 means the day has no realized result (not a losing day). */
  sells: number
  /** KRW sum of the day's sells that can be stated in KRW; null when none can. */
  pnlKrw: number | null
  unknown: number
}
const round = (value: number) => Math.round(value * 1e8) / 1e8

export function tradingDays(transactions: readonly Transaction[], closed: readonly ClosedTrade[], refused: readonly string[]): Map<string, TradingDay> {
  const days = new Map<string, TradingDay>()
  const of = (date: string) => {
    let day = days.get(date)
    if (!day) days.set(date, day = { date, trades: [], sells: 0, pnlKrw: null, unknown: 0 })
    return day
  }
  const skip = new Set(refused), seen = new Set<string>()
  for (const tx of transactions) {
    if (skip.has(tx.id) || seen.has(tx.id)) continue
    seen.add(tx.id)
    of(tx.date).trades.push(tx)
  }
  for (const sale of closed) {
    const day = of(sale.date)
    day.sells++
    if (sale.pnlKrw === null) day.unknown++
    else day.pnlKrw = round((day.pnlKrw ?? 0) + sale.pnlKrw)
  }
  return days
}

export type DayTone = 'none' | 'trade' | 'up' | 'down' | 'flat' | 'unknown'
export function dayTone(day: TradingDay | undefined): DayTone {
  if (!day) return 'none'
  if (!day.sells) return 'trade'
  if (day.pnlKrw === null) return 'unknown'
  return day.pnlKrw > 0 ? 'up' : day.pnlKrw < 0 ? 'down' : 'flat'
}

/** Running total of realized KRW results, one point per day that has one, counted from `from` (inclusive) when given. */
export function cumulativeRealized(days: ReadonlyMap<string, TradingDay>, from: string | null) {
  let total = 0
  const points: { time: string; close: number }[] = []
  for (const day of [...days.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    if (day.pnlKrw === null || (from && day.date < from)) continue
    total = round(total + day.pnlKrw)
    points.push({ time: day.date, close: total })
  }
  return points
}

/** Cells of a month (YYYY-MM): leading nulls up to the weekday of the 1st (Sunday first), then every date. */
export function monthCells(month: string): (string | null)[] {
  const [year, index] = month.split('-').map(Number)
  const first = new Date(Date.UTC(year, index - 1, 1)).getUTCDay()
  const length = new Date(Date.UTC(year, index, 0)).getUTCDate()
  return [...Array<null>(first).fill(null), ...Array.from({ length }, (_, day) => `${month}-${String(day + 1).padStart(2, '0')}`)]
}
export function shiftMonth(month: string, by: number) {
  const [year, index] = month.split('-').map(Number)
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7)
}
