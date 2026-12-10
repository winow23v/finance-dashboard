import type { ButtonHTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'

const chip = cva('chip', { variants: { size: { md: '', sm: 'chip-sm' } }, defaultVariants: { size: 'md' } })

/** Toggle chip for filters (aria-pressed), sized for 44px touch targets on phones. */
export function Chip({ pressed, size, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof chip> & { pressed?: boolean }) {
  return <button type="button" aria-pressed={pressed} className={cn(chip({ size }), className)} {...props} />
}
