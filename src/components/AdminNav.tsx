import { href } from '../services/routes'
export type AdminPage = 'members' | 'providers'
const items: readonly { id: AdminPage; label: string }[] = [
  { id: 'members', label: '회원 승인 관리' }, { id: 'providers', label: '데이터 공급자 운영 상태' },
]

export function AdminNav({ current }: { current: AdminPage }) {
  return <nav className="periods admin-nav" aria-label="관리자 메뉴">
    {items.map(({ id, label }) => <a key={id} href={href(id)} aria-current={id === current ? 'page' : undefined}>{label}</a>)}
  </nav>
}
