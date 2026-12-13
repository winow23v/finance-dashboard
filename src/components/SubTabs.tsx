import { track } from '../services/analytics'
import * as Tabs from '@radix-ui/react-tabs'
import { useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export type SubTab = { id: string; label: string; icon?: LucideIcon; content: ReactNode }

/** Section sub-tabs (Radix Tabs: roving focus, arrow keys). Only the selected panel is mounted, so hidden tabs fetch nothing. */
export function SubTabs({ label, items, defaultTab, sticky, market }: { label: string; items: SubTab[]; defaultTab?: string; sticky?: boolean; market?: 'KR' | 'US' }) {
  const [value, setValue] = useState(defaultTab ?? items[0]?.id)
  const active = items.some(item => item.id === value) ? value : items[0]?.id
  const select = (id: string) => {
    setValue(id)
    if (!market) return
    track('filter_change', { feature_name: 'market_view', view_mode: id })
    if (id === 'heatmap') track('heatmap_view', { market })
  }
  return <Tabs.Root className="sub-tabs" value={active} onValueChange={select}>
    <Tabs.List className={'segmented sub-tabs-list' + (sticky ? ' sticky' : '')} aria-label={label}>
      {items.map(({ id, label, icon: Icon }) => <Tabs.Trigger key={id} value={id}>
        {Icon && <Icon size={15} strokeWidth={1.75} aria-hidden="true" />}{label}
      </Tabs.Trigger>)}
    </Tabs.List>
    {items.map(item => <Tabs.Content key={item.id} value={item.id} className="sub-tabs-panel">{item.content}</Tabs.Content>)}
  </Tabs.Root>
}
