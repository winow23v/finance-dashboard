import { useEffect, useState } from 'react'
import { clockKey, marketClock } from './marketSession'

/** Re-renders only when a session changes; it starts no data request. */
export function useMarketClock() {
  const [clock, setClock] = useState(() => marketClock())
  useEffect(() => {
    const timer = window.setInterval(() => setClock(previous => {
      const next = marketClock()
      return clockKey(next) === clockKey(previous) ? previous : next
    }), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  return clock
}
