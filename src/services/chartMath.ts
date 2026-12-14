// Pure chart arithmetic (no imports, so node:test can load it).

/** (current − previous close) / previous close × 100. Without a previous close there is no change to state. */
export function dailyChange(current: number | null | undefined, previousClose: number | null | undefined) {
  if (current === null || current === undefined || !previousClose || !Number.isFinite(current) || !Number.isFinite(previousClose)) return null
  return { amount: current - previousClose, percent: (current - previousClose) / previousClose * 100 }
}

/** The visible price range is the data's own, however narrow; only identical prices get a span so there is an axis at all. */
export function paddedRange(minValue: number, maxValue: number) {
  if (maxValue - minValue > Math.abs(maxValue) * 1e-9) return { minValue, maxValue }
  const half = Math.abs(maxValue) * 0.005 || 0.5
  return { minValue: minValue - half, maxValue: maxValue + half }
}

export type OhlcBar = { time: string; open?: number; high?: number; low?: number; close: number }
/** What the crosshair header states for one bar; the change is measured from the bar before it in the same series. */
export function barSummary(bars: readonly OhlcBar[], time?: string) {
  let index = time === undefined ? bars.length - 1 : bars.findIndex(bar => bar.time === time)
  if (index < 0) index = bars.length - 1
  const bar = bars[index]
  return bar ? { bar, change: dailyChange(bar.close, bars[index - 1]?.close) } : null
}
