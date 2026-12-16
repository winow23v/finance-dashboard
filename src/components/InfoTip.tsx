import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from './Dialog'

const phoneQuery = '(max-width: 767.98px)'
const subscribe = (change: () => void) => {
  const media = matchMedia(phoneQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}
const isPhone = () => matchMedia(phoneQuery).matches
const stop = (event: SyntheticEvent) => event.stopPropagation()

// Only one of these is open at a time: opening another (click, keyboard or a hover preview) closes the previous one.
let closeOpen: (() => void) | undefined

/**
 * Small ⓘ button that reveals source, observation dates and other operator detail on demand.
 * Desktop: a non-modal Popover (click/tap/keyboard; non-modal avoids Radix's scroll-lock <style>, which the CSP blocks).
 * Phones: the same content in the shared native <dialog>, which renders as a bottom sheet there. The trigger keeps a 44px hit area.
 */
export function InfoTip({ label, children, icon, className }: { label: string; children: ReactNode; icon?: ReactNode; className?: string }) {
  const phone = useSyncExternalStore(subscribe, isPhone, () => false)
  const [open, setOpen] = useState(false)
  // Desktop: a mouse or keyboard focus previews it; a click keeps it open until a second click, Escape or a click outside.
  const pinned = useRef(false)
  const leaving = useRef<number>(undefined)
  const stay = () => window.clearTimeout(leaving.current)
  const [close] = useState(() => () => { pinned.current = false; window.clearTimeout(leaving.current); setOpen(false) })
  const leave = () => { stay(); if (!pinned.current) leaving.current = window.setTimeout(() => setOpen(false), 150) }
  useEffect(() => () => window.clearTimeout(leaving.current), [])
  useEffect(() => {
    if (!open) return
    closeOpen?.()
    closeOpen = close
    return () => { if (closeOpen === close) closeOpen = undefined }
  }, [open])
  const triggerClass = 'info-tip' + (className ? ' ' + className : '')
  const glyph = icon ?? <Info size={14} strokeWidth={1.75} aria-hidden="true" />
  if (phone) return <>
    <button type="button" className={triggerClass} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}
      onClick={event => { event.preventDefault(); event.stopPropagation(); setOpen(true) }}>{glyph}</button>
    {/* Portaled to <body>; React still bubbles portal events to the trigger's parents, so stop them at the boundary. */}
    {open && createPortal(<div className="info-sheet" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <Dialog title={label} onClose={() => setOpen(false)}><div className="info-tip-body">{children}</div></Dialog>
    </div>, document.body)}
  </>
  return <Popover.Root open={open} onOpenChange={next => { if (!next) close() }}>
    <Popover.Trigger className={triggerClass} aria-label={label} title={label}
      onClick={event => { event.preventDefault(); event.stopPropagation(); if (open && pinned.current) close(); else { stay(); pinned.current = true; setOpen(true) } }}
      onPointerEnter={event => { if (event.pointerType === 'mouse') { stay(); setOpen(true) } }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') leave() }}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setOpen(true) }} onBlur={leave}>{glyph}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="info-tip-content" side="bottom" align="end" sideOffset={6} collisionPadding={12} onClick={stop}
        onPointerEnter={stay} onPointerLeave={event => { if (event.pointerType === 'mouse') leave() }}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}>
        <strong className="info-tip-title">{label}</strong>
        <div className="info-tip-body">{children}</div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

/** The ⓘ for data source detail (provider, basis date, observation and collection time, calculation basis). One per card or section. */
export const DataSourceInfo = InfoTip
