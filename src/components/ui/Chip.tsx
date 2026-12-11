import type { ButtonHTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'

const chip = cva('chip', { variants: { size: { md: '', sm: 'chip-sm' } }, defaultVariants: { size: 'md' } })

/** Toggle chip for filters (aria-pressed); 36px on desktop, 44px on phones (cockpit.css). */
export function Chip({ pressed, size, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof chip> & { pressed?: boolean }) {
  return <button type="button" aria-pressed={pressed} className={cn(chip({ size }), className)} {...props} />
}
