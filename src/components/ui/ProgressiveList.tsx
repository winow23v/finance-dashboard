import { useId, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { listPreview } from './progressiveListModel'
import './progressiveList.css'

export { listPreviewSize } from './progressiveListModel'

/** Fold only rows already available in this section; pagination and total result counts stay separate. */
export function ProgressiveList<T>({ rows, children }: { rows: readonly T[]; children: (visible: readonly T[]) => ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const contents = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const { remaining, open, visible } = listPreview(rows, expanded)

  function toggle() {
    if (open) {
      requestAnimationFrame(() => {
        const control = button.current
        if (!control) return
        const rect = control.getBoundingClientRect()
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          const heading = contents.current?.closest('section')?.querySelector('h2, h3')
          const target = heading ?? control
          target.scrollIntoView({ block: 'nearest', behavior: 'instant' })
        }
      })
    }
    setExpanded(!open)
  }

  return <>
    <div id={id} ref={contents}>{children(visible)}</div>
    {remaining > 0 && <div className="progressive-list-actions">
      <button type="button" ref={button} className="button progressive-list-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {open ? '접기' : `나머지 ${remaining}개 보기`}
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>
    </div>}
  </>
}
