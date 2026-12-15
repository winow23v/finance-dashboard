import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { analyticsId, consentState, createAnalytics, legacyConsentKey, policyVersion, setActiveClient, withdrawnKey } from './analytics'
import { checkEveryMs, createConsentSession, type ConsentAnswer, type ConsentView } from './analyticsSession'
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

/** Stops sending while the stored answer is read again; unlike a stop, the screen already reported is remembered. */
function pause() {
  if (!id) return
  ;(window as unknown as Record<string, unknown>)['ga-disable-' + id] = true
  setActiveClient(undefined)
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
const stored = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const keep = (key: string, value: string | null) => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* Lasts for this page only. */ }
}
async function ask(choice?: { granted: boolean; revision: number }): Promise<ConsentAnswer> {
  try {
    const response = await fetchMemberApi(path, { signal: AbortSignal.timeout(8_000),
      ...(choice && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...choice, policyVersion }) }) }, false)
    const body = await response.json().catch(() => null) as { revision?: unknown } | null
    return { state: consentState(response.status, body), revision: typeof body?.revision === 'number' ? body.revision : 0 }
  } catch { return { state: 'unavailable', revision: 0 } }
}
const unknown: ConsentView = { state: 'unknown', saving: false, error: '' }

/** Off until the account's stored answer says otherwise, the owner included. The app mounts only for approved accounts,
 *  so the sign-in screen and unapproved users are never measured or asked. Nothing is sent after the fact. */
export function useAnalytics(page: string, userId?: string) {
  const available = Boolean(id && userId)
  const [answer, setAnswer] = useState<{ userId?: string; view: ConsentView }>({ view: unknown })
  const session = useRef<ReturnType<typeof createConsentSession>>(undefined)
  const current = useRef(page)
  current.current = page
  const view = answer.userId === userId ? answer.view : unknown
  // One session per signed-in account; sign-out (and any loss of access) disposes of it.
  useEffect(() => {
    try { localStorage.removeItem(legacyConsentKey) } catch { /* Nothing to clear. */ }
    if (!available || !userId) return
    const created = createConsentSession({
      ask, ga: { start: () => setRunning(true), pause, stop: () => setRunning(false), page: next => client?.page(next), forget },
      withdrawn: { get: () => stored(withdrawnKey(userId)), set: value => keep(withdrawnKey(userId), value) },
      now: () => Date.now(), change: next => setAnswer({ userId, view: next }),
    })
    session.current = created
    created.page(current.current)
    void created.load()
    const sync = (event: StorageEvent) => { if (event.key === withdrawnKey(userId) && event.newValue !== null) created.remoteWithdrawn() }
    const check = () => { if (document.visibilityState === 'visible') created.check() }
    window.addEventListener('storage', sync)
    document.addEventListener('visibilitychange', check)
    const timer = setInterval(check, checkEveryMs)
    return () => {
      clearInterval(timer)
      window.removeEventListener('storage', sync)
      document.removeEventListener('visibilitychange', check)
      created.dispose()
      session.current = undefined
    }
  }, [available, userId])
  // Layout effects run before any effect of the screen being opened, so an event it sends on mount carries its own address.
  useLayoutEffect(() => { client?.enter(page) }, [page])
  useEffect(() => { session.current?.page(page) }, [page])
  useEffect(() => { if (view.error) toast.error(view.error, { id: 'analytics-consent' }) }, [view.error])
  return { available, state: view.state, enabled: view.state === 'granted', saving: view.saving, error: view.error,
    setConsent: (granted: boolean) => session.current?.choose(granted) }
}
