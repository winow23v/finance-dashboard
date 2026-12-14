import { BarChart3, Briefcase, Calendar, Globe, Search, Settings, Star, type LucideIcon } from 'lucide-react'

export type NavItem = { id: string; label: string; icon: LucideIcon }

/** The main menu, in investing order. Ids are menu sections, not addresses (see routes.ts). */
export const mainMenu = [
  { id: 'overview', label: '홈', icon: BarChart3 },
  { id: 'market', label: '시장', icon: Globe },
  { id: 'watchlist', label: '관심종목', icon: Star },
  { id: 'portfolio', label: '포트폴리오', icon: Briefcase },
  { id: 'compare', label: '분석·비교', icon: Search },
  { id: 'economy', label: '경제·일정', icon: Calendar },
  { id: 'settings', label: '설정', icon: Settings },
] as const satisfies readonly NavItem[]

/** On phones these sit in the bottom bar; the rest of the menu opens from 전체. */
export const bottomMenu = mainMenu.slice(0, 4)
