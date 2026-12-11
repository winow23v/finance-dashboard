import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode } from 'react'

// Shared dialog: centered modal on desktop, bottom sheet on phones (see .sheet in styles/motion.css).
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)
  const id = useId()
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!element.open) element.showModal()
    const scrollY = window.scrollY
    document.documentElement.classList.add('sheet-open')
    return () => {
      document.documentElement.classList.remove('sheet-open')
      window.scrollTo(0, scrollY)
      if (element.open) element.close()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={ref} className="sheet" aria-labelledby={id} onClose={event => {
    // StrictMode reopens the dialog before its synthetic cleanup's queued close event arrives.
    if (!event.currentTarget.open) onClose()
  }}
    onPointerDown={event => { backdropPress.current = event.target === event.currentTarget }}
    onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) event.currentTarget.close()
      backdropPress.current = false
    }}>
    <header className="sheet-header">
      <h2 id={id}>{title}</h2>
      <button type="button" className="sheet-close" aria-label="닫기" title="닫기" onClick={() => ref.current?.close()}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    <div className="sheet-body">{children}</div>
  </dialog>
}
