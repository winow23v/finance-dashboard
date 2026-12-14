import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { analyticsId, consentState, createAnalytics, legacyConsentKey, policyVersion, setActiveClient, withdrawnKey, type ConsentState } from './analytics'
import { fetchMemberApi } from './memberTransport'

// Development, sample and demo builds never load it, whatever the variables say.
const id = import.meta.env.PROD && import.meta.env.VITE_DATA_MODE === 'api'
  ? analyticsId(import.meta.env.VITE_GA_ENABLED, import.meta.env.VITE_GA_MEASUREMENT_ID) : undefined
let client: ReturnType<typeof createAnalytics> | undefined

function load(measurementId: string) {
  const globals = window as unknown as Record<string, unknown>
  const queue: IArguments[] = []
  globals.dataLayer = queue
  // gtag.js reads the arguments object itself, not an array.
  function command() { queue.push(arguments) }
  const created = createAnalytics({ measurementId, origin: location.origin, command: command as (...args: unknown[]) => void })
  created.configure()
  const tag = document.createElement('script')
  tag.async = true
  tag.referrerPolicy = 'no-referrer'
  tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(measurementId)
  document.head.append(tag)
  return created
}

function setRunning(running: boolean) {
  if (!id) return
  ;(window as unknown as Record<string, unknown>)['ga-disable-' + id] = !running
  if (running) {
    client?.consent(true)
    setActiveClient(client ??= load(id))
  } else {
    client?.consent(false)
    client?.reset()
    setActiveClient(undefined)
  }
}

/** Removes the _ga cookies when consent is withdrawn. */
function forget() {
  for (const name of document.cookie.split(';').map(part => part.split('=')[0].trim()).filter(name => /^_ga(_|$)/.test(name))) {
    for (const domain of ['', '; domain=' + location.hostname, '; domain=.' + location.hostname.split('.').slice(-2).join('.')]) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain}`
    }
  }
}

const path = '/api/v1/consent/analytics'
const recheckMs = 60_000
const stored = (key: string) => { try { return localStorage.getItem(key) !== null } catch { return false } }
const keep = (key: string, value: boolean) => {
  try { if (value) localStorage.setItem(key, '1'); else localStorage.removeItem(key) } catch { /* Lasts for this page only. */ }
}
const ask = async (options: RequestInit) => {
  const response = await fetchMemberApi(path, { ...options, signal: AbortSignal.timeout(8_000) }, false)
  return consentState(response.status, await response.json().catch(() => null))
}

/** Off until the account's stored answer says otherwise, the owner included. The app mounts only for approved accounts,
 *  so the sign-in screen and unapproved users are never measured or asked. Nothing is sent after the fact. */
export function useAnalytics(page: string, userId?: string) {
  const available = Boolean(id && userId)
  const [answer, setAnswer] = useState<{ userId?: string; state: ConsentState }>({ state: 'unknown' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const checked = useRef(0)
  const state: ConsentState = answer.userId === userId ? answer.state : 'unknown'
  const running = available && state === 'granted'
  useEffect(() => {
    try { localStorage.removeItem(legacyConsentKey) } catch { /* Nothing to clear. */ }
    if (!available || !userId) return
    const request = ++sequence.current
    const settle = (next: ConsentState) => { if (request === sequence.current) setAnswer({ userId, state: stored(withdrawnKey(userId)) ? 'denied' : next }) }
    checked.current = Date.now()
    void ask({}).then(settle, () => settle('unavailable'))
    // A withdrawal in another tab stops this one at once.
    const sync = (event: StorageEvent) => {
      if (event.key === withdrawnKey(userId) && event.newValue !== null) { sequence.current++; setAnswer({ userId, state: 'denied' }) }
    }
    window.addEventListener('storage', sync)
    return () => { sequence.current++; window.removeEventListener('storage', sync) }
  }, [available, userId])
  useEffect(() => { setRunning(running) }, [running])
  // Sign-out (and any loss of access) unmounts the app: stop, and do not leave this account's cookie to the next one.
  useEffect(() => () => { if (id) { setRunning(false); forget() } }, [userId])
  useEffect(() => { if (running) client?.page(page) }, [running, page])
  // While collecting, the stored answer is read again when the tab comes back or the screen changes (at most once a
  // minute), so a withdrawal made on another device stops this session too.
  useEffect(() => {
    if (!running || !userId) return
    const recheck = () => {
      if (document.visibilityState !== 'visible' || Date.now() - checked.current < recheckMs) return
      checked.current = Date.now()
      const request = sequence.current
      const settle = (next: ConsentState) => { if (request === sequence.current && next !== 'granted') setAnswer({ userId, state: next }) }
      void ask({}).then(settle, () => settle('unavailable'))
    }
    recheck()
    document.addEventListener('visibilitychange', recheck)
    return () => document.removeEventListener('visibilitychange', recheck)
  }, [running, userId, page])
  return { available, state, enabled: running, saving, error, async setConsent(granted: boolean) {
    if (!userId || saving) return
    const request = ++sequence.current
    setSaving(true)
    setError('')
    // Withdrawal takes effect before the server is told; agreement only after it is stored.
    if (!granted) { keep(withdrawnKey(userId), true); setRunning(false); forget(); setAnswer({ userId, state: 'denied' }) }
    const saved = await ask({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ granted, policyVersion }) })
      .catch(() => 'unavailable' as const)
    setSaving(false)
    // A newer choice (another tab, another account) arrived while this one was on its way: it wins.
    if (request !== sequence.current) return
    if (saved === (granted ? 'granted' : 'denied')) {
      keep(withdrawnKey(userId), false)
      setAnswer({ userId, state: saved })
    } else {
      setAnswer({ userId, state: granted ? 'unavailable' : 'denied' })
      const message = '선택을 저장하지 못해 이용 통계를 수집하지 않습니다. 설정에서 다시 시도해 주세요.'
      setError(message)
      toast.error(message, { id: 'analytics-consent' })
    }
  } }
}
