import { createContext, useContext } from 'react'
import { Star } from 'lucide-react'
import { favoriteKey } from '../../services/watchlist'
import type { MarketSymbol } from '../../types/marketSymbol'

// The one watchlist state, shared with rows deep inside market lists.
export const WatchContext = createContext<{ selected: MarketSymbol[]; onToggle: (item: MarketSymbol) => void; blocked?: boolean; pending?: ReadonlySet<string> } | null>(null)

/** Quick add/remove on a list row; separate from the row's link to the stock. */
export function WatchStar({ item, name }: { item: MarketSymbol; name: string }) {
  const watch = useContext(WatchContext)
  if (!watch) return null
  const key = favoriteKey(item)
  const saved = watch.selected.some(entry => favoriteKey(entry) === key)
  const label = name + (saved ? ' 관심 해제' : ' 관심 추가')
  return <button type="button" className="icon-button watch-star" aria-pressed={saved} aria-label={label} title={label}
    disabled={watch.blocked || watch.pending?.has(key)} onClick={() => watch.onToggle(item)}>
    <Star size={16} aria-hidden="true" fill={saved ? 'currentColor' : 'none'} /></button>
}
