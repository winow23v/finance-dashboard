import { useEffect, useState } from 'react'
import { analyticsId, consentKey, createAnalytics, readConsent, saveConsent, setActiveClient } from './analytics'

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
  if (running) setActiveClient(client ??= load(id))
  else {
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

/** `excluded` is the owner: their visits are never measured, so nothing is loaded for them. */
export function useAnalytics(page: string, excluded: boolean) {
  const [consent, setConsent] = useState(readConsent)
  const available = Boolean(id) && !excluded
  const running = available && consent
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === consentKey) setConsent(readConsent()) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useEffect(() => { setRunning(running) }, [running])
  useEffect(() => () => setRunning(false), [])
  useEffect(() => { if (running) client?.page(page) }, [running, page])
  return { available, excluded: Boolean(id) && excluded, enabled: running, setConsent(granted: boolean) {
    saveConsent(granted)
    if (!granted) { setRunning(false); forget() }
    setConsent(granted)
  } }
}
