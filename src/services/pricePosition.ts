import type { DailyOhlcvBar } from '../types/marketDataProvider'

export const yearSessions = 250

/** Where the latest close sits between the lowest low and highest high of up to the last 250 daily bars. */
export function pricePosition(bars: readonly DailyOhlcvBar[]) {
  const window = bars.slice(-yearSessions)
  const close = window.at(-1)?.close
  if (window.length < 20 || close === undefined) return null
  const low = Math.min(...window.map(bar => bar.low)), high = Math.max(...window.map(bar => bar.high))
  if (!(high > low) || !(low > 0)) return null
  return { low, high, close, sessions: window.length, fullYear: window.length >= yearSessions - 5,
    from: window[0].tradingDate, to: window.at(-1)!.tradingDate, position: Math.min(1, Math.max(0, (close - low) / (high - low))) }
}
