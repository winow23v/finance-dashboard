import { useEffect, useState } from 'react'
import { usSession } from '../services/usSession'

/** Current NYSE/Nasdaq session from the exchange clock and holiday table, next to the US market heading. */
export function UsSessionBadge() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer) }, [])
  const session = usSession(now)
  return <span className="badge us-session-badge" data-session={session.id} title={session.reason ?? session.nextChange}>{session.label}</span>
}
