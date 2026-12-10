import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * Small ⓘ button that reveals source, observation dates and other operator detail on demand.
 * A non-modal Popover (click/tap/keyboard) rather than a hover tooltip, so it also works on touch screens;
 * the trigger keeps a 44px hit area. Non-modal avoids Radix's scroll-lock <style>, which the CSP blocks.
 */
export function InfoTip({ label, children, icon, className }: { label: string; children: ReactNode; icon?: ReactNode; className?: string }) {
  return <Popover.Root>
    <Popover.Trigger className={'info-tip' + (className ? ' ' + className : '')} aria-label={label} title={label}>
      {icon ?? <Info size={15} strokeWidth={1.75} aria-hidden="true" />}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="info-tip-content" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
        <strong className="info-tip-title">{label}</strong>
        <div className="info-tip-body">{children}</div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
