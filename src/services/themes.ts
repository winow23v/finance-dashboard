/** Theme strength (owner route) and cumulative investor trading, both shown only to the owner. */
export type ThemeRow = { name: string; members: string[]; median: Record<number, number | null>; rising: Record<number, number | null>
  relative: Record<number, number | null>; turnoverChange: number | null; strong: boolean }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function parseThemes(value: unknown): { themes: ThemeRow[] } {
  if (!object(value) || typeof value.status !== 'string') throw new Error('Invalid themes response')
  const themes = value.themes ?? []
  if (!Array.isArray(themes) || !themes.every(item => object(item) && typeof item.name === 'string' && Array.isArray(item.members)
    && object(item.median) && object(item.rising) && object(item.relative))) throw new Error('Invalid themes response')
  return { themes: themes as ThemeRow[] }
}

export const themesOf = (themes: readonly ThemeRow[], symbol: string) => themes.filter(theme => theme.members.includes(symbol))

type FlowRow = { tradingDate: string; foreign: number | null; institution: number | null; status?: string }
/** Every day of the response, a missing figure kept as null. The chart parser drops such days, which would shorten a window. */
export function parseFlowRows(value: unknown): { rows: FlowRow[] } {
  if (!object(value) || !Array.isArray(value.rows)) throw new Error('Invalid flows response')
  const number = (item: unknown) => typeof item === 'number' && Number.isFinite(item) ? item : null
  return { rows: value.rows.flatMap(row => object(row) && typeof row.tradingDate === 'string'
    ? [{ tradingDate: row.tradingDate, foreign: number(row.foreign), institution: number(row.institution), status: typeof row.status === 'string' ? row.status : undefined }] : [])
    .sort((a, b) => a.tradingDate.localeCompare(b.tradingDate)) }
}

/** Cumulative net buying over the latest confirmed days, oldest first in. A window with a missing figure is null, not a smaller sum. */
export function flowSummary(rows: readonly FlowRow[], windows: readonly number[] = [1, 5, 10, 20]) {
  const confirmed = rows.filter(row => row.status !== 'provisional')
  if (!confirmed.length) return null
  const sum = (days: number, key: 'foreign' | 'institution') => {
    const part = confirmed.slice(-days)
    return part.length === days && part.every(row => typeof row[key] === 'number') ? part.reduce((total, row) => total + row[key]!, 0) : null
  }
  const streak = (key: 'foreign' | 'institution') => {
    let count = 0
    while (count < confirmed.length && (confirmed[confirmed.length - 1 - count][key] ?? 0) > 0) count++
    return count
  }
  return { date: confirmed.at(-1)!.tradingDate, windows: windows.map(days => ({ days, foreign: sum(days, 'foreign'), institution: sum(days, 'institution') })),
    streak: { foreign: streak('foreign'), institution: streak('institution') } }
}
