import { useEffect, useState } from 'react'
import { marketClock } from './marketSession'

const key = (clock: ReturnType<typeof marketClock>) => [clock.focus, clock.kr.id, clock.us.id].join('|')

/** Re-renders only when a session changes; it starts no data request. */
export function useMarketClock() {
  const [clock, setClock] = useState(() => marketClock())
  useEffect(() => {
    const timer = window.setInterval(() => setClock(previous => {
      const next = marketClock()
      return key(next) === key(previous) ? previous : next
    }), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  return clock
}
