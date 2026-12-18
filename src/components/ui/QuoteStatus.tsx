import { StatusDot } from '../shell/StatusDot'

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

/** A provider timestamp is evidence of an observation, not evidence of a real-time stream. */
export function QuoteStatus({ observedAt, tradingDate, mode }: {
  observedAt?: string | null
  tradingDate?: string | null
  mode: 'observed' | 'closed' | 'closeBasis' | 'holiday' | 'failed' | 'delayed' | 'judged'
}) {
  const stamp = observedAt && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(observedAt) ? new Date(observedAt) : null
  const time = stamp && Number.isFinite(stamp.getTime()) ? clock.format(stamp) : null
  const day = tradingDate && /^\d{4}-\d{2}-\d{2}$/.test(tradingDate) ? tradingDate.slice(5) : null
  const date = stamp && time ? new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit',
  }).format(stamp).replace('/', '-') : null
  if (!time && !day) return null
  const label = { observed: '시세', closed: '마감', closeBasis: '종가', holiday: '휴장', failed: '갱신 실패', delayed: '갱신 지연', judged: '판정' }[mode]
  const basis = mode === 'observed'
    ? time ?? day
    : date && time ? date + ' ' + time.slice(0, 5) : day
  return <p className="quote-status-line"><StatusDot tone={mode === 'failed' || mode === 'delayed' ? 'delayed' : 'closed'}
    label={label + ' · ' + basis + ' 기준' + (date ? ' KST' : '')} /></p>
}
