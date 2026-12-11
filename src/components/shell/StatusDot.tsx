import type { ReactNode } from 'react'
import { InfoTip } from '../InfoTip'

export type DataTone = 'ok' | 'delayed' | 'closed' | 'error' | 'checking' | 'demo'
export const toneLabels: Record<DataTone, string> = {
  ok: '정상', delayed: '지연', closed: '장 마감', error: '오류', checking: '확인 중', demo: 'DEMO',
}

/** One dot + one or two words; the operator detail lives behind the ⓘ popover. */
export function StatusDot({ tone, label, children }: { tone: DataTone; label?: string; children?: ReactNode }) {
  const text = label ?? toneLabels[tone]
  const badge = <span className="status-dot" data-tone={tone}><i aria-hidden="true" /><span>{text}</span></span>
  if (!children) return badge
  return <InfoTip className="status-dot-trigger" label={'데이터 상태: ' + text} icon={badge}>{children}</InfoTip>
}
