import { X } from 'lucide-react'
import { followViewport } from '../services/viewport'
import { closeRequest } from '../services/modalHistory'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'

type Guard = { dirty: boolean; busy: boolean }
type Control = {
  register: (guard: Guard) => void
  /** Closes the dialog, asking first while it holds unsaved input. */
  close: () => void
  /** Runs `action` (which throws the input away without closing), asking first while there is input to lose. */
  discard: (action: () => void) => void
}
const DialogControl = createContext<Control | null>(null)

/**
 * For a form shown inside a Dialog: while `dirty`, every way of closing the dialog asks before the input is lost, and
 * while `busy` (a request is on its way) it does not close. Returns what the form's own 취소 button should call.
 */
export function useCloseGuard(dirty: boolean, busy: boolean, fallback: () => void) {
  const control = useContext(DialogControl)
  const register = control?.register
  useEffect(() => {
    if (!register) return
    register({ dirty, busy })
    return () => register({ dirty: false, busy: false })
  }, [register, dirty, busy])
  return control?.close ?? fallback
}

/** For a control inside a Dialog that replaces the form in it (시장가 ↔ 지정가). */
export function useDiscardGuard() {
  const control = useContext(DialogControl)
  return control?.discard ?? ((action: () => void) => action())
}

type Props = {
  title: string; onClose: () => void; children: ReactNode; variant?: 'document' | 'wide'
  /** The dialog is opened by the address (#privacy), so the browser's back already closes it. */
  ownHistory?: boolean
  /** Closed only by its own buttons: Escape and back call `onClose` without the native close request. */
  manualClose?: boolean
  /** A short question with two buttons. */
  compact?: boolean
}

// Shared dialog: centered modal on desktop, bottom sheet on phones (see .sheet in styles/motion.css).
// variant 'document' = reading layer (blurred dashboard behind, body scrolls inside 80vh).
// On phones the sheet has a grab handle: dragging the header down past a threshold closes it.
export function Dialog({ title, onClose, children, variant, ownHistory, manualClose, compact }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)
  const drag = useRef<{ y: number; id: number } | null>(null)
  const id = useId()
  const [guard, setGuard] = useState<Guard>({ dirty: false, busy: false })
  // What to do once the reader chooses to drop their input; set while the question is shown.
  const [asking, setAsking] = useState<{ then: () => void } | null>(null)
  const guarded = guard.dirty || guard.busy
  const state = useRef(guard)
  state.current = guard
  const [control] = useState<Control>(() => {
    const discard = (action: () => void) => {
      if (state.current.dirty || state.current.busy) setAsking({ then: action })
      else action()
    }
    return {
      register: next => setGuard(previous => previous.dirty === next.dirty && previous.busy === next.busy ? previous : next),
      close: () => discard(() => ref.current?.close()),
      discard,
    }
  })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!element.open) element.showModal()
    const scrollY = window.scrollY
    document.documentElement.classList.add('sheet-open')
    const unfollow = followViewport(element)
    return () => {
      unfollow()
      if (element.open) element.close()
      // A dialog stacked on another one leaves the page locked for the one below.
      if (!document.querySelector('dialog:modal')) document.documentElement.classList.remove('sheet-open')
      window.scrollTo(0, scrollY)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    const element = ref.current
    if (!element || !guarded && !manualClose) return
    const request = () => { if (manualClose) onClose(); else control.close() }
    const back = (event: Event) => { event.preventDefault(); request() }
    // Escape is taken on keydown: a browser may refuse to let a repeated `cancel` event be cancelled.
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target.closest('dialog') : null
      if (target && target !== element) return
      event.preventDefault()
      request()
    }
    element.addEventListener(closeRequest, back)
    document.addEventListener('keydown', key)
    return () => {
      element.removeEventListener(closeRequest, back)
      document.removeEventListener('keydown', key)
    }
  }, [guarded, manualClose, onClose, control])
  const release = (close: boolean) => {
    const element = ref.current
    drag.current = null
    if (!element) return
    element.style.removeProperty('translate')
    element.classList.remove('sheet-dragging')
    if (close) control.close()
  }
  const keep = () => setAsking(null)
  // closedby="none" keeps the platform's own close requests (Android back) away from input that would be lost.
  const closedby = guarded || manualClose ? { closedby: 'none' as const } : {}
  return <DialogControl.Provider value={control}>
    <dialog ref={ref} {...closedby} data-own-history={ownHistory || undefined}
      className={'sheet' + (variant ? ' sheet-' + variant : '') + (compact ? ' sheet-confirm' : '')} aria-labelledby={id} onClose={event => {
        // StrictMode reopens the dialog before its synthetic cleanup's queued close event arrives.
        if (event.target === event.currentTarget && !event.currentTarget.open) onClose()
      }}
      onCancel={event => {
        // A platform close request (Android back) where closedby is not supported.
        if (event.target !== event.currentTarget || !guarded && !manualClose) return
        event.preventDefault()
        if (manualClose) onClose()
        else control.close()
      }}
      onPointerDown={event => { backdropPress.current = event.target === event.currentTarget }}
      onClick={event => {
        if (backdropPress.current && event.target === event.currentTarget) control.close()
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
        <button type="button" className="sheet-close" aria-label="닫기" title="닫기" onClick={control.close}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="sheet-body">{children}</div>
    </dialog>
    {asking && <Dialog title={guard.busy ? '처리 중입니다' : '입력을 취소할까요?'} onClose={keep} manualClose compact>
      <p className="confirm-message">{guard.busy
        ? '결과를 받을 때까지 기다려 주세요. 이미 보낸 요청은 창을 닫아도 취소되지 않습니다.'
        : '입력한 내용은 저장되지 않습니다.'}</p>
      <div className="confirm-actions">
        <button type="button" className={'button' + (guard.busy ? ' button-primary' : '')} onClick={keep} autoFocus>{guard.busy ? '기다리기' : '취소'}</button>
        {!guard.busy && <button type="button" className="button button-primary" onClick={() => {
          const { then } = asking
          setAsking(null)
          setGuard({ dirty: false, busy: false })
          state.current = { dirty: false, busy: false }
          then()
        }}>확인</button>}
      </div>
    </Dialog>}
  </DialogControl.Provider>
}
