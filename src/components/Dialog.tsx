import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode } from 'react'

// Shared dialog: centered modal on desktop, bottom sheet on phones (see .sheet in motion.css).
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (!element.open) element.showModal()
    const scrollY = window.scrollY
    document.documentElement.classList.add('sheet-open')
    return () => {
      document.documentElement.classList.remove('sheet-open')
      window.scrollTo(0, scrollY)
      if (element.open) element.close()
    }
  }, [])
  return <dialog ref={ref} className="sheet" aria-labelledby={id} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
    <header className="sheet-header">
      <h2 id={id}>{title}</h2>
      <button type="button" className="sheet-close" aria-label="닫기" title="닫기" onClick={() => ref.current?.close()}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    <div className="sheet-body">{children}</div>
  </dialog>
}
