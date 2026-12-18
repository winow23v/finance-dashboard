import { ArrowLeftRight, BarChart3, BookOpen, Briefcase, Building2, Calendar, FlaskConical, GitCompareArrows, Globe, Radar, Search, ServerCog, Settings, Star, Trophy, UserCheck, type LucideIcon } from 'lucide-react'
import { href } from './routes'

export type NavItem = { id: string; label: string; icon: LucideIcon }

/** The main menu, in investing order. Ids are menu sections, not addresses (see routes.ts). */
export const mainMenu = [
  { id: 'overview', label: '홈', icon: BarChart3 },
  { id: 'market', label: '시장', icon: Globe },
  { id: 'watchlist', label: '관심종목', icon: Star },
  { id: 'portfolio', label: '포트폴리오', icon: Briefcase },
  { id: 'challenge', label: '투자 챌린지', icon: Trophy },
  { id: 'journal', label: '투자 일지', icon: BookOpen },
  { id: 'compare', label: '분석·비교', icon: Search },
  { id: 'economy', label: '경제·일정', icon: Calendar },
  { id: 'settings', label: '설정', icon: Settings },
] as const satisfies readonly NavItem[]

/** On phones these sit in the bottom bar; the rest of the menu opens from 전체. */
export const bottomMenu = mainMenu.slice(0, 4)

export type MenuTile = { label: string; to: string; icon: LucideIcon }

/** The phone's full menu: every screen that exists for this viewer, grouped by what it is for. */
export function mobileMenuGroups({ signedIn, admin, live, extra = [] }: { signedIn: boolean; admin: boolean; live: boolean; extra?: readonly MenuTile[] }) {
  const tile = (id: string, label: string, icon: LucideIcon, query = ''): MenuTile => ({ label, icon, to: href(id) + query })
  return [
    { label: '시장 데이터', items: [tile('overview', '홈', BarChart3), tile('domestic', '국내 시장', Building2), tile('global', '해외 시장', Globe),
      ...(live ? [tile('economy/fx/USD/KRW', '환율', ArrowLeftRight)] : []), tile('economy', '경제지표', Calendar)] },
    { label: '투자 분석', items: [tile('compare', '투자 신호', Search, '?view=signals'), tile('compare', '자동발굴', Radar, '?view=discovery'), tile('compare', '백테스팅', FlaskConical, '?view=backtest'),
      tile('compare/ab', 'A vs B 비교', GitCompareArrows), ...extra] },
    { label: '투자 관리', items: [tile('watchlist', '관심종목', Star),
      ...(signedIn ? [tile('portfolio', '실전 계좌', Briefcase, '?account=real'), tile('portfolio', '모의 계좌', FlaskConical, '?account=paper')] : [tile('portfolio', '포트폴리오', Briefcase)]),
      tile('challenge', '투자 챌린지', Trophy), ...(signedIn ? [tile('journal', '투자 일지', BookOpen)] : [])] },
    { label: '설정', items: [tile('settings', '설정', Settings),
      ...(admin ? [tile('members', '회원 승인 관리', UserCheck), tile('providers', '공급자 운영 상태', ServerCog)] : [])] },
  ]
}
