import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from './Dialog'

const phoneQuery = '(max-width: 780px)'
const subscribe = (change: () => void) => {
  const media = matchMedia(phoneQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}
const isPhone = () => matchMedia(phoneQuery).matches
const stop = (event: SyntheticEvent) => event.stopPropagation()

/**
 * Small ⓘ button that reveals source, observation dates and other operator detail on demand.
 * Desktop: a non-modal Popover (click/tap/keyboard; non-modal avoids Radix's scroll-lock <style>, which the CSP blocks).
 * Phones: the same content in the shared native <dialog>, which renders as a bottom sheet there. The trigger keeps a 44px hit area.
 */
export function InfoTip({ label, children, icon, className }: { label: string; children: ReactNode; icon?: ReactNode; className?: string }) {
  const phone = useSyncExternalStore(subscribe, isPhone, () => false)
  const [open, setOpen] = useState(false)
  const triggerClass = 'info-tip' + (className ? ' ' + className : '')
  const glyph = icon ?? <Info size={15} strokeWidth={1.75} aria-hidden="true" />
  if (phone) return <>
    <button type="button" className={triggerClass} aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>{glyph}</button>
    {/* Portaled to <body>; React still bubbles portal events to the trigger's parents, so stop them at the boundary. */}
    {open && createPortal(<div className="info-sheet" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <Dialog title={label} onClose={() => setOpen(false)}><div className="info-tip-body">{children}</div></Dialog>
    </div>, document.body)}
  </>
  return <Popover.Root>
    <Popover.Trigger className={triggerClass} aria-label={label} title={label}>{glyph}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="info-tip-content" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
        <strong className="info-tip-title">{label}</strong>
        <div className="info-tip-body">{children}</div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
