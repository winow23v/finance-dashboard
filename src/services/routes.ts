// History routes. Screens keep their page ids ('overview', 'domestic', 'stock/KR/XKRX/005930', ...); this module is the
// only place that turns an id into a URL path and back, and the only place that writes to history.
const base: string = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'

const paths: Record<string, string> = { domestic: 'market/kr', global: 'market/us' }
const ids: Record<string, string> = { 'market/kr': 'domestic', 'market/us': 'global' }
const plainIds = ['overview', 'market', 'domestic', 'global', 'watchlist', 'compare', 'compare/ab', 'portfolio', 'challenge', 'journal', 'economy', 'settings',
  'settings/fx', 'economy/fx-settings', 'companies', 'companies/us', 'members', 'providers', 'trends']
const plain = new RegExp(`^(${plainIds.join('|')})$`)
/** Screens with a fixed address: the build writes a page for each, so the host answers them directly. */
export const staticPageIds: readonly string[] = [...plainIds, ...['kospi', 'kosdaq', 'spx', 'nasdaq', 'dow'].map(id => 'index/' + id)]
const detail = /^(stock\/(KR|US)\/[A-Z0-9]{2,10}\/[A-Za-z0-9.%_-]{1,20}|index\/[a-z0-9]{2,10}|economy\/fx\/[A-Z]{3}\/[A-Z]{3})$/

export const isPageId = (id: string) => plain.test(id) || detail.test(id)

/** Path under the site base for a page id. KOSPI/KOSDAQ listings (XKRX) need no exchange in the address. */
export function pagePath(id: string) {
  const stock = /^stock\/(KR|US)\/([^/]+)\/([^/]+)$/.exec(id)
  if (stock) return `stock/${stock[1].toLowerCase()}/` + (stock[1] === 'KR' && stock[2] === 'XKRX' ? stock[3] : `${stock[2]}/${stock[3]}`)
  return paths[id] ?? id
}

export const href = (id: string) => base + pagePath(id)

/** Page id of a pathname; undefined for the root (the chosen start screen) and for unknown paths. */
export function pageOfPath(pathname: string, root = base): string | undefined {
  if (!pathname.startsWith(root)) return
  const path = pathname.slice(root.length).replace(/\/+$/, '')
  const stock = /^stock\/(kr|us)\/([^/]+)(?:\/([^/]+))?$/.exec(path)
  if (stock) {
    const [, market, first, second] = stock
    if (!second && market !== 'kr') return
    const id = `stock/${market.toUpperCase()}/${second ? `${first}/${second}` : `XKRX/${first}`}`
    return isPageId(id) ? id : undefined
  }
  const id = ids[path] ?? path
  return isPageId(id) ? id : undefined
}

/**
 * Where a link saved under the old hash routing now lives. Only known page ids are rewritten: information layers
 * ('#privacy'), in-page anchors and anything the sign-in provider returns in the fragment are left untouched.
 */
export function legacyHashPath(hash: string) {
  const id = hash.replace(/^#/, '')
  return isPageId(id) ? href(id) : undefined
}

const announce = () => window.dispatchEvent(new PopStateEvent('popstate'))
const depth = () => Number((history.state as { financeDepth?: unknown } | null)?.financeDepth) || 0

export function navigate(url: string, { replace = false } = {}) {
  if (url === location.pathname + location.search + location.hash) return
  // A link followed from an open sheet takes over the entry the sheet was holding (services/modalHistory.ts).
  const sheet = !!(history.state as { financeModal?: boolean } | null)?.financeModal
  // A tab or account on the screen already open is not another place to go back to. The state is kept, so an open
  // sheet's entry is still released by modalHistory.
  if (new URL(url, location.href).pathname === location.pathname && url.includes('?')) {
    history.replaceState(history.state, '', url)
    return announce()
  }
  const next = depth() + (replace && !sheet ? 0 : 1)
  history[replace || sheet ? 'replaceState' : 'pushState'](next ? { financeDepth: next } : null, '', url)
  announce()
}

/** Where the header's back button leads when this visit has no earlier in-app entry; undefined on top-level screens. */
export function parentOf(id: string): string | undefined {
  if (id.startsWith('stock/KR/')) return 'domestic'
  if (id.startsWith('stock/US/')) return 'global'
  if (/^index\/(kospi|kosdaq)$/.test(id)) return 'domestic'
  if (id.startsWith('index/')) return 'global'
  if (id.startsWith('economy/fx/')) return 'economy'
  if (id === 'compare/ab') return 'compare'
  if (id === 'members' || id === 'providers') return 'settings'
  if (id === 'trends') return 'overview'
}

/** Back to the previous screen of this visit; a direct visit goes to the parent instead of leaving the site. */
export function goBack(parent: string) {
  if (depth() > 0) history.back()
  else navigate(href(parent), { replace: true })
}

/**
 * A tab or account named in the address ('?view=discovery'), read for a screen's initial state and followed while the
 * screen stays mounted. It is removed once taken, so the same menu link works again after the reader switched away.
 */
export function readEntry<T extends string>(key: string, allowed: readonly T[]): T | undefined {
  if (typeof location === 'undefined') return
  const value = new URLSearchParams(location.search).get(key) ?? entries()[key]
  return allowed.find(item => item === value)
}

const entries = () => (typeof history === 'undefined' ? null : (history.state as { financeEntry?: Record<string, string> } | null)?.financeEntry) ?? {}

/** Keeps the screen's selection on its history entry, so coming back to that entry restores it. */
export function rememberEntry(key: string, value: string) {
  if (entries()[key] === value) return
  history.replaceState({ ...(history.state as object | null), financeEntry: { ...entries(), [key]: value } }, '')
}

export function followEntry<T extends string>(key: string, allowed: readonly T[], take: (value: T) => void) {
  const apply = () => {
    const query = new URLSearchParams(location.search)
    if (!query.has(key)) return
    const value = readEntry(key, allowed)
    query.delete(key)
    const rest = query.toString()
    history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '') + location.hash)
    if (value) take(value)
  }
  apply()
  window.addEventListener('popstate', apply)
  return () => window.removeEventListener('popstate', apply)
}

function upgradeHash() {
  const path = legacyHashPath(location.hash)
  if (!path) return
  history.replaceState(history.state, '', path + location.search)
  announce()
}

/** Rewrites old hash links and turns clicks on in-app links into history entries. Call once before rendering. */
export function installRouter() {
  upgradeHash()
  window.addEventListener('hashchange', upgradeHash)
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!link || link.target && link.target !== '_self' || link.hasAttribute('download')) return
    const raw = link.getAttribute('href') ?? ''
    if (raw.startsWith('#') || link.origin !== location.origin || !pageOfPath(link.pathname)) return
    event.preventDefault()
    navigate(link.pathname + link.search + link.hash)
  })
}
