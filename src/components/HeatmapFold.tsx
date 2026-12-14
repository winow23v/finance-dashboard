import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

const phone = '(max-width: 767.98px)'
const subscribe = (change: () => void) => {
  const media = matchMedia(phone)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}

/** Desktop: the overview heatmap starts folded and is drawn on first opening. Phones keep their list (no heatmap there). */
export function HeatmapFold({ children }: { children: ReactNode }) {
  const mobile = useSyncExternalStore(subscribe, () => matchMedia(phone).matches, () => false)
  const [opened, setOpened] = useState(false)
  if (mobile) return <>{children}</>
  return <details className="heatmap-fold" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary>히트맵 펼쳐보기 <ChevronDown size={16} aria-hidden="true" /></summary>
    {opened && children}
  </details>
}
