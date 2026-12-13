// Consent-gated GA4. Every event goes through track(): only the names and the fixed values below can leave the browser,
// so no account, holding, symbol, search text or real URL can be passed along by a caller. (Reuses the approach of PR #15.)
const measurementIdPattern = /^G-[A-Z0-9]{4,20}$/
export const consentKey = 'finance.analytics-consent.v1'

const values = {
  tab_name: ['overview', 'market', 'watchlist', 'portfolio', 'economy', 'compare', 'settings', 'stock_detail', 'index_detail', 'other'],
  market: ['KR', 'US'],
  chart_period: ['minute', '1D', '1W', '1M', '3M', '6M', '1Y', '3Y', '5Y', 'all'],
  view_mode: ['live', 'table', 'heatmap', 'sectors', 'list', 'grid', 'detail'],
  theme: ['system', 'dark', 'light'],
  account_type: ['real', 'paper'],
  feature_name: ['menu', 'command_palette', 'price_chart', 'index_chart', 'fx_chart', 'watchlist_filter', 'watchlist_sort',
    'watchlist_group', 'market_view', 'economy', 'fx'],
} as const
type Param = keyof typeof values

export const events = {
  page_view: [], navigation_click: ['tab_name'], stock_detail_view: ['market'], watchlist_add: ['market'], watchlist_remove: ['market'],
  stock_search: ['feature_name'], heatmap_view: ['market'], sector_bubble_view: ['market'], chart_interaction: ['feature_name', 'chart_period'],
  indicator_view: ['feature_name'], portfolio_view: ['account_type'], filter_change: ['feature_name', 'view_mode'], theme_change: ['theme'],
} as const satisfies Record<string, readonly Param[]>
export type EventName = keyof typeof events
export type EventParams = Partial<Record<Param, string>>

/** The measurement ID only when the build turned analytics on and the ID is well formed. */
export function analyticsId(enabled: unknown, measurementId: unknown) {
  return enabled === '1' && typeof measurementId === 'string' && measurementIdPattern.test(measurementId) ? measurementId : undefined
}

export function cleanParams(name: EventName, params: EventParams = {}) {
  return Object.fromEntries((events[name] as readonly Param[]).flatMap(key => {
    const value = params[key]
    return value !== undefined && (values[key] as readonly string[]).includes(value) ? [[key, value]] : []
  }))
}

/** Screen type and a made-up path for it: the real address (with its symbol and query) is never reported. */
export function pageKind(page: string) {
  if (page.startsWith('stock/')) return { tab_name: 'stock_detail', path: '/stock/detail' }
  if (page.startsWith('index/')) return { tab_name: 'index_detail', path: '/index/detail' }
  if (page === 'domestic') return { tab_name: 'market', path: '/market/kr' }
  if (page === 'global') return { tab_name: 'market', path: '/market/us' }
  if (page === 'market') return { tab_name: 'market', path: '/market' }
  const first = page.split('/')[0]
  return ['overview', 'watchlist', 'portfolio', 'economy', 'compare', 'settings'].includes(first)
    ? { tab_name: first, path: '/' + first } : { tab_name: 'other', path: '/other' }
}

type Command = (...args: unknown[]) => void

export function createAnalytics({ measurementId, origin, command }: { measurementId: string; origin: string; command: Command }) {
  let lastPage: string | undefined
  let location = origin + '/other'
  let title = 'other'
  const send = (name: EventName, params: EventParams) =>
    command('event', name, { ...cleanParams(name, params), page_location: location, page_title: title, page_referrer: '' })
  return {
    configure() {
      command('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' })
      // Order matters: the Google tag sends its own page_view while 'js' is processed. Anything not set by then is
      // taken from the browser (real address and title, no consent state), and send_page_view in 'config' is too late.
      command('set', { send_page_view: false, page_location: location, page_referrer: '', page_title: title })
      command('js', new Date())
      command('config', measurementId, { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
        page_location: location, page_referrer: '', page_title: title })
    },
    /** One page_view per screen change; the same screen reported twice is sent once. */
    page(page: string) {
      if (page === lastPage) return
      lastPage = page
      const kind = pageKind(page)
      location = origin + kind.path
      title = kind.tab_name
      command('set', { page_location: location, page_referrer: '', page_title: title })
      send('page_view', {})
      const market = page === 'domestic' || page.startsWith('stock/KR/') ? 'KR' : page === 'global' || page.startsWith('stock/US/') ? 'US' : undefined
      if (kind.tab_name === 'stock_detail') send('stock_detail_view', { market })
      if (kind.tab_name === 'economy') send('indicator_view', { feature_name: page.startsWith('economy/fx/') ? 'fx' : 'economy' })
    },
    event: send,
    reset() { lastPage = undefined },
  }
}

export function readConsent() {
  try { return localStorage.getItem(consentKey) === 'granted' } catch { return false }
}

export function saveConsent(granted: boolean) {
  try {
    if (granted) localStorage.setItem(consentKey, 'granted')
    else localStorage.removeItem(consentKey)
  } catch { /* The choice then lasts for this page only. */ }
}

// The one live client. It exists only after consent, in a build with analytics on, for a non-owner account.
let active: ReturnType<typeof createAnalytics> | undefined
export const setActiveClient = (client: ReturnType<typeof createAnalytics> | undefined) => { active = client }

export function track(name: EventName, params?: EventParams) {
  try { active?.event(name, params ?? {}) } catch { /* Statistics never affect the screen. */ }
}
