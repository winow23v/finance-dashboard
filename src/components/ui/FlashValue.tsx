import { useEffect, useRef, useState, type ElementType, type ReactNode } from 'react'

/** Renders its text as-is and marks a short up/down highlight when the same series gets a different price.
 *  A new `scope` (another symbol) or the first value never flashes, and the text is never animated, only its background. */
export function FlashValue({ value, scope, as: Tag = 'span', children, ...rest }:
  { value: number | null | undefined; scope: string; as?: ElementType; children: ReactNode; className?: string; title?: string }) {
  const previous = useRef<{ scope: string; value: number | null | undefined }>({ scope, value })
  const [flash, setFlash] = useState<{ direction: 'up' | 'down'; id: number } | null>(null)
  useEffect(() => {
    const before = previous.current
    previous.current = { scope, value }
    if (before.scope !== scope) { setFlash(null); return }
    if (typeof value !== 'number' || typeof before.value !== 'number' || value === before.value) return
    setFlash(current => ({ direction: value > before.value! ? 'up' : 'down', id: (current?.id ?? 0) + 1 }))
    const timer = window.setTimeout(() => setFlash(null), 800)
    return () => window.clearTimeout(timer)
  }, [value, scope])
  return <Tag {...rest} data-flash={flash ? flash.direction + (flash.id % 2) : undefined}>{children}</Tag>
}
