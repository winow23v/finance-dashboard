import type { SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useRef, useState } from 'react'
import { BarChart3, Briefcase, Globe2, LockKeyhole, LogOut, Star } from 'lucide-react'
import { Dialog } from './Dialog'
import { App } from '../App'
import { dataMode } from '../services/financeService'
import { invalidateMemberData, setMemberOwner, setMemberSession } from '../services/memberTransport'
import { loadAuthClient, membershipApi, MemberApiError, type MemberSession } from '../services/membership'
import { decideGate } from '../services/memberGate'
import { providerStatuses } from '../services/providerStatus'
import { applyDocumentPreferences } from '../services/theme'
import { guestStorage } from '../storage/guestStorage'
import { informationPages, SiteInformation, type InformationPage } from './SiteInformation'

const statusMessage = {
  pending: '운영자 승인 대기 중입니다.',
  rejected: '가입 신청이 거절되었습니다.',
  suspended: '이 계정의 이용이 정지되었습니다.',
}

const gateFeatures = [
  { label: '지수·환율', icon: BarChart3 }, { label: '관심종목', icon: Star },
  { label: '포트폴리오', icon: Briefcase }, { label: '경제지표', icon: Globe2 },
]

export function Membership() {
  if (dataMode === 'api') return <MemberGate />
  // 'sample' and 'mock' bypass login; production builds use 'api'. The literal env check lets the bundler drop this preview path.
  // localStorage 'finance-sample-admin' = '1' opens the admin screens over fixed sample rows.
  if (import.meta.env.VITE_DATA_MODE === 'sample' && localStorage.getItem('finance-sample-admin') === '1') {
    setMemberSession('sample-token', 'sample-user') // sample transport only; lets the account watchlist path run on fixtures
    return <App member={{ userId: 'sample-user', email: 'sample@example.invalid', status: 'approved', admin: true }} />
  }
  return <App />
}

function MemberGate() {
  const [authClient, setAuthClient] = useState<SupabaseClient | null>()
  const [identity, setIdentity] = useState<string | null>()
  const [member, setMember] = useState<MemberSession>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState(() => location.hash.slice(1))
  const [revision, retry] = useState(0)
  const information = Object.hasOwn(informationPages, page) ? page as InformationPage : undefined
  const activeMember = member?.userId === identity ? member : undefined

  useEffect(() => {
    // Before sign-in the App is not mounted: keep following OS theme changes here.
    const apply = () => applyDocumentPreferences(guestStorage.loadSettings())
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    apply()
    scheme?.addEventListener('change', apply)
    const onHash = () => setPage(location.hash.slice(1))
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      scheme?.removeEventListener('change', apply)
    }
  }, [])

  useEffect(() => {
    let active = true
    void loadAuthClient().then(client => { if (active) setAuthClient(client) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!authClient) return
    if (new URLSearchParams(location.search).has('error')) setError('Google 로그인을 완료하지 못했습니다.')
    const { data: { subscription } } = authClient.auth.onAuthStateChange((event, session) => {
      if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
        try {
          const returnHash = sessionStorage.getItem('finance.oauth-return')
          sessionStorage.removeItem('finance.oauth-return')
          if (returnHash?.startsWith('#') && !location.hash) location.hash = returnHash
        } catch { /* The default dashboard route remains available. */ }
      }
      const id = session?.user.id
      setMemberSession(session?.access_token, id)
      setIdentity(id ?? null)
    })
    return () => subscription.unsubscribe()
  }, [authClient])

  const memberRef = useRef<MemberSession>(undefined)
  memberRef.current = member
  useEffect(() => {
    // A new account (or an explicit retry) starts from nothing. Later checks never blank an approved dashboard.
    setMember(undefined)
    memberRef.current = undefined
    providerStatuses.clear()
    if (!identity) return
    let controller: AbortController | undefined
    let again = false
    function check() {
      if (controller) { again = true; return } // one check at a time; a request that failed meanwhile triggers one more
      const request = new AbortController()
      controller = request
      void membershipApi.session(request.signal).then(value => {
        if (value.userId !== identity) throw new Error('Session identity changed')
        return decideGate(memberRef.current, { ok: true, session: value })
      }, error => decideGate(memberRef.current, { ok: false, httpStatus: error instanceof MemberApiError ? error.status : undefined }))
        .catch(() => decideGate(memberRef.current, { ok: false }))
        .then(decision => {
          if (request.signal.aborted) return
          if (decision.invalidate) {
            invalidateMemberData()
            providerStatuses.clear()
          }
          memberRef.current = decision.member
          setMemberOwner(decision.member?.status === 'approved' && decision.member.admin)
          setMember(decision.member)
          setError(decision.error === 'session' ? '로그인 세션을 확인할 수 없습니다. 다시 로그인해 주세요.'
            : decision.error === 'unavailable' ? '회원 상태를 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.' : '')
        }).finally(() => {
          if (controller === request) controller = undefined
          if (again && !request.signal.aborted) { again = false; check() }
        })
    }

    const timer = window.setInterval(check, 30_000)
    window.addEventListener('focus', check)
    window.addEventListener('finance:membership-changed', check)
    check()
    return () => {
      controller?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener('finance:membership-changed', check)
    }
  }, [identity, revision])

  async function signIn() {
    if (!authClient) return
    setBusy(true)
    setError('')
    try {
      const target = new URL(import.meta.env.BASE_URL, location.origin)
      try { sessionStorage.setItem('finance.oauth-return', location.hash) } catch { /* Optional return route. */ }
      const { error } = await authClient.auth.signInWithOAuth({
        provider: 'google', options: { redirectTo: target.href },
      })
      if (error) throw error
    } catch {
      setError('Google 로그인을 시작할 수 없습니다.')
      setBusy(false)
    }
  }

  async function signOut() {
    if (!authClient) return
    setBusy(true)
    try {
      const { error } = await authClient.auth.signOut({ scope: 'local' })
      if (error) throw error
      setError('')
    } catch {
      setError('로그아웃하지 못했습니다. 다시 시도해 주세요.')
    } finally {
      setBusy(false)
    }
  }

  if (activeMember?.status === 'approved') {
    return <App key={activeMember.userId} member={activeMember} signOut={signOut} accountBusy={busy} accountError={error} />
  }

  return <main className="member-gate">
    {/* Decorative cockpit silhouette: static shapes only, no market data and no requests before sign-in. */}
    <div className="gate-backdrop" aria-hidden="true">
      <div className="gate-ghost gate-ghost-ticker">{Array.from({ length: 5 }, (_, index) => <i key={index} />)}</div>
      <div className="gate-ghost gate-ghost-chart"><svg viewBox="0 0 400 120" preserveAspectRatio="none"><path d="M0 90 L40 70 L80 78 L120 50 L160 62 L200 35 L240 48 L280 30 L320 42 L360 20 L400 28" /></svg></div>
      <div className="gate-ghost gate-ghost-side">{Array.from({ length: 4 }, (_, index) => <i key={index} />)}</div>
      <div className="gate-ghost gate-ghost-heat">{Array.from({ length: 8 }, (_, index) => <i key={index} />)}</div>
    </div>
    <section className="gate-card" aria-labelledby="member-access-title">
      <div className="member-brand"><img src={import.meta.env.BASE_URL + 'favicon.svg?v=19k'} alt="" width={36} height={36} /> Finance</div>
      <h1 id="member-access-title">내 투자 현황을 한 화면에서</h1>
      <p className="gate-lead">국내외 지수와 환율, 관심종목, 포트폴리오를 매일 1분 안에 확인하는 개인 대시보드입니다.</p>
      <ul className="gate-features" aria-label="주요 기능">
        {gateFeatures.map(({ label, icon: Icon }) => <li key={label}><Icon size={14} strokeWidth={1.75} aria-hidden="true" />{label}</li>)}
      </ul>
      <div className="gate-action">
        {authClient === null ? <p role="status">Google 로그인 설정을 확인할 수 없습니다.</p>
          : (!authClient || identity === undefined && !error) ? <p role="status">로그인 상태 확인 중</p>
            : identity ? <>
              {activeMember?.status === 'pending' && <ol className="member-steps">
                <li>Google 로그인 완료</li><li aria-current="step">운영자 승인 대기</li><li>대시보드 이용 시작</li>
              </ol>}
              <p role="status">{activeMember ? statusMessage[activeMember.status] : '회원 상태 확인 중'}</p>
              <div className="member-actions">
                <button className="button" disabled={busy} onClick={() => retry(value => value + 1)}>승인 상태 다시 확인</button>
                <button className="button" disabled={busy} onClick={signOut}><LogOut size={16} aria-hidden="true" /> 로그아웃</button>
              </div>
            </> : <>
              <button className="button google-login" disabled={busy} onClick={signIn}><GoogleMark /> Google로 계속하기</button>
              <p className="gate-note"><LockKeyhole size={13} aria-hidden="true" /> 운영자가 승인한 계정만 금융 데이터를 볼 수 있습니다.</p>
            </>}
        {error && <p className="notice" role="alert">{error}</p>}
      </div>
    </section>
    {information && <Dialog title={informationPages[information]}
      onClose={() => { if (Object.hasOwn(informationPages, location.hash.slice(1))) location.hash = 'overview' }}>
      <SiteInformation page={information} />
    </Dialog>}
    <nav className="footer-links" aria-label="서비스 정보">
      {Object.entries(informationPages).map(([id, label]) => <a key={id} href={'#' + id}>{label}</a>)}
    </nav>
  </main>
}

function GoogleMark() {
  return <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.66-.34-3.92H24v7.43h11a9.4 9.4 0 0 1-4.08 6.17v5.14h6.62c3.87-3.56 6.07-8.8 6.07-14.82z"/>
    <path fill="#34A853" d="M24 44c5.51 0 10.13-1.83 13.51-4.72l-6.62-5.14c-1.83 1.22-4.17 1.95-6.89 1.95-5.33 0-9.85-3.6-11.47-8.44H5.7v5.3A20 20 0 0 0 24 44z"/>
    <path fill="#FBBC05" d="M12.53 27.65a12 12 0 0 1 0-7.3v-5.3H5.7a20.03 20.03 0 0 0 0 17.9z"/>
    <path fill="#EA4335" d="M24 11.91c3.02 0 5.71 1.04 7.84 3.08l5.87-5.87C34.1 5.76 29.51 4 24 4A20 20 0 0 0 5.7 15.05l6.83 5.3c1.62-4.84 6.14-8.44 11.47-8.44z"/>
  </svg>
}
