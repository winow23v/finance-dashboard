import { href } from '../services/routes'

/** Sub-screens of a menu section, one address each. New features add an item; unbuilt ones are not listed. */
export function SectionNav({ label, items, current }: { label: string; items: readonly { id: string; label: string }[]; current: string }) {
  return <nav className="segmented section-nav" aria-label={label}>
    {items.map(item => <a key={item.id} href={href(item.id)} aria-current={item.id === current ? 'page' : undefined}>{item.label}</a>)}
  </nav>
}
