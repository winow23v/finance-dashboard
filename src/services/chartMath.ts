// Pure chart arithmetic (no imports, so node:test can load it).

/** (current − previous close) / previous close × 100. Without a previous close there is no change to state. */
export function dailyChange(current: number | null | undefined, previousClose: number | null | undefined) {
  if (current === null || current === undefined || !previousClose || !Number.isFinite(current) || !Number.isFinite(previousClose)) return null
  return { amount: current - previousClose, percent: (current - previousClose) / previousClose * 100 }
}

/** The visible price range is the data's own; only a (near) flat series is widened so it does not fill the pane with noise. */
export function paddedRange(minValue: number, maxValue: number) {
  const span = Math.abs(maxValue) * 0.01 || 1
  if (maxValue - minValue >= span) return { minValue, maxValue }
  const middle = (minValue + maxValue) / 2
  return { minValue: middle - span / 2, maxValue: middle + span / 2 }
}

export type OhlcBar = { time: string; open?: number; high?: number; low?: number; close: number }
/** What the crosshair header states for one bar; the change is measured from the bar before it in the same series. */
export function barSummary(bars: readonly OhlcBar[], time?: string) {
  let index = time === undefined ? bars.length - 1 : bars.findIndex(bar => bar.time === time)
  if (index < 0) index = bars.length - 1
  const bar = bars[index]
  return bar ? { bar, change: dailyChange(bar.close, bars[index - 1]?.close) } : null
}
