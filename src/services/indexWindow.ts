// Which index bars a chart draws and what its change is measured from. Values are selected, never altered.
type Bar = { time: string; close: number }

const kstDate = (time: string) => new Date(Date.parse(time) + 9 * 3_600_000).toISOString().slice(0, 10)

/** Minute bars of the latest KST session only, plus the last close before it. A fixed bar count reaches into the previous day. */
export function latestSession<T extends Bar>(bars: T[]): { bars: T[]; date: string | null; previousClose: number | null } {
  const last = bars.at(-1)
  if (!last) return { bars, date: null, previousClose: null }
  const date = kstDate(last.time)
  const start = bars.findIndex(bar => kstDate(bar.time) === date)
  return { bars: bars.slice(start), date, previousClose: start > 0 ? bars[start - 1].close : null }
}

/** A period of N sessions is measured from the close before it, so N + 1 daily bars are drawn. */
export const periodBars = <T>(bars: readonly T[], sessions: number) => bars.slice(-(sessions + 1))

export const percentFrom = (base: number | null | undefined, value: number | undefined) =>
  base ? value === undefined ? null : (value - base) / base * 100 : null

/** The 1D base: the official previous close of the same session when the provider gives one, else the prior minute bar,
 *  else (labelled as such) the day's first bar. */
export function dayBase(session: { date: string | null; previousClose: number | null; bars: Bar[] },
  official?: { tradingDate: string | null; previousClose: number | null } | null): { value: number | undefined; fromPreviousClose: boolean } {
  const value = official && official.tradingDate === session.date ? official.previousClose ?? session.previousClose : session.previousClose
  return value === null ? { value: session.bars[0]?.close, fromPreviousClose: false } : { value, fromPreviousClose: true }
}
