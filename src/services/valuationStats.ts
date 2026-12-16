// Period returns and drawdown from the server's daily valuation records of one account. Only completed days are used;
// a day that was not recorded is not filled in. Deposits and withdrawals are taken out before anything is compared.

export type ValuationRow = { date: string; status: 'complete' | 'partial' | 'pending'; total: number | null; netFlow: number | null }
type Day = { date: string; total: number; netFlow: number; growth: number }
export type PeriodResult = { from: string; to: string; returnPercent: number; pnl: number }
export type ValuationStats = {
  days: number; incomplete: number; from: string | null; to: string | null
  daily: PeriodResult | null; weekly: PeriodResult | null; monthly: PeriodResult | null; cumulative: PeriodResult | null
  drawdown: { percent: number; peak: string; trough: string } | null
}

const dayMs = 86_400_000
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10)
function previousWeekday(date: string) {
  let day = shift(date, -1)
  while ([0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay())) day = shift(day, -1)
  return day
}

export function parseValuationRows(value: unknown): ValuationRow[] {
  const rows = typeof value === 'object' && value !== null && 'rows' in value ? (value as { rows: unknown }).rows : null
  if (!Array.isArray(rows)) throw new Error('Invalid valuation rows')
  return rows.map(row => {
    const number = (item: unknown) => typeof item === 'number' && Number.isFinite(item) ? item : null
    if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !['complete', 'partial', 'pending'].includes(row.status)) throw new Error('Invalid valuation row')
    return { date: row.date, status: row.status, total: number(row.total), netFlow: number(row.netFlow) }
  }).sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Time-weighted: each step between two records earns (change in value − money added) / (value before + money added),
 * and the steps are chain-linked. Money coming in counts from the start of the step, money going out at its end.
 */
export function valuationStats(rows: readonly ValuationRow[]): ValuationStats {
  const days: Day[] = []
  for (const row of rows) {
    if (row.status !== 'complete' || row.total === null || row.netFlow === null) continue
    const before = days.at(-1)
    let growth = 1
    if (before) {
      const flow = row.netFlow - before.netFlow
      const base = before.total + Math.max(flow, 0)
      const step = base > 0.5 ? (row.total - before.total - flow) / base : 0
      growth = before.growth * Math.max(0, 1 + step)
    }
    days.push({ date: row.date, total: row.total, netFlow: row.netFlow, growth })
  }
  const last = days.at(-1)
  const between = (start: Day | undefined): PeriodResult | null => !last || !start || start.date >= last.date || !(start.growth > 0) ? null : {
    from: start.date, to: last.date, returnPercent: (last.growth / start.growth - 1) * 100,
    pnl: last.total - start.total - (last.netFlow - start.netFlow),
  }
  // The base of a week or a month is the last record on or before that day, and only if one exists close to it.
  const base = (span: number) => {
    if (!last) return undefined
    const target = shift(last.date, -span)
    const found = days.filter(day => day.date <= target).at(-1)
    return found && found.date >= shift(target, -4) ? found : undefined
  }
  let drawdown: ValuationStats['drawdown'] = null
  if (days.length > 1) {
    let peak = days[0]!
    drawdown = { percent: 0, peak: peak.date, trough: peak.date }
    for (const day of days) {
      if (day.growth > peak.growth) peak = day
      const fall = (day.growth / peak.growth - 1) * 100
      if (fall < drawdown.percent) drawdown = { percent: fall, peak: peak.date, trough: day.date }
    }
  }
  const yesterday = last && days.at(-2)?.date === previousWeekday(last.date) ? days.at(-2) : undefined
  return {
    days: days.length, incomplete: rows.length - days.length, from: days[0]?.date ?? null, to: last?.date ?? null,
    daily: between(yesterday), weekly: between(base(7)), monthly: between(base(30)), cumulative: between(days[0]), drawdown,
  }
}
