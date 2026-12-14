import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode } from 'react'

// Shared dialog: centered modal on desktop, bottom sheet on phones (see .sheet in styles/motion.css).
// variant 'document' = reading layer (blurred dashboard behind, body scrolls inside 80vh).
// On phones the sheet has a grab handle: dragging the header down past a threshold closes it.
export function Dialog({ title, onClose, children, variant }: { title: string; onClose: () => void; children: ReactNode; variant?: 'document' | 'wide' }) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)
  const drag = useRef<{ y: number; id: number } | null>(null)
  const id = useId()
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!element.open) element.showModal()
    const scrollY = window.scrollY
    document.documentElement.classList.add('sheet-open')
    // iOS Safari draws the keyboard over the layout viewport: follow the visual one so the footer stays reachable.
    const viewport = window.visualViewport
    const fit = () => {
      if (!viewport) return
      element.style.setProperty('--sheet-viewport', viewport.height + 'px')
      element.style.setProperty('--sheet-keyboard', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      document.documentElement.classList.remove('sheet-open')
      window.scrollTo(0, scrollY)
      if (element.open) element.close()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  const release = (close: boolean) => {
    const element = ref.current
    drag.current = null
    if (!element) return
    element.style.removeProperty('translate')
    element.classList.remove('sheet-dragging')
    if (close) element.close()
  }
  return <dialog ref={ref} className={'sheet' + (variant ? ' sheet-' + variant : '')} aria-labelledby={id} onClose={event => {
    // StrictMode reopens the dialog before its synthetic cleanup's queued close event arrives.
    if (!event.currentTarget.open) onClose()
  }}
    onPointerDown={event => { backdropPress.current = event.target === event.currentTarget }}
    onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) event.currentTarget.close()
      backdropPress.current = false
    }}>
    <header className="sheet-header"
      onPointerDown={event => {
        // Touch drag only, and never from the close button.
        if (event.pointerType !== 'touch' || (event.target as HTMLElement).closest('button')) return
        drag.current = { y: event.clientY, id: event.pointerId }
        event.currentTarget.setPointerCapture(event.pointerId)
        ref.current?.classList.add('sheet-dragging')
      }}
      onPointerMove={event => {
        if (drag.current?.id !== event.pointerId) return
        ref.current?.style.setProperty('translate', `0 ${Math.max(0, event.clientY - drag.current.y)}px`)
      }}
      onPointerUp={event => { if (drag.current?.id === event.pointerId) release(event.clientY - drag.current.y > 90) }}
      onPointerCancel={() => release(false)}>
      <span className="sheet-handle" aria-hidden="true" />
      <h2 id={id}>{title}</h2>
      <button type="button" className="sheet-close" aria-label="닫기" title="닫기" onClick={() => ref.current?.close()}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    <div className="sheet-body">{children}</div>
  </dialog>
}
