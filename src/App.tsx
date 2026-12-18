import { FxBasis } from './components/FxBasis'
import { resolveIndexSnapshot } from './services/indexSnapshot'
import { useMarketEntry, type MarketAssessment } from './services/useMarketEntry'
import { LoadingSkeleton } from './components/LoadingSkeleton'
import { DisplayCurrencyProvider } from './components/DisplayCurrency'
import { CommandPalette, type PaletteEntry } from './components/CommandPalette'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ChevronDown, Ellipsis, Flame, LayoutGrid, MonitorSmartphone, Moon, PanelLeftClose, PanelLeftOpen, RefreshCw, Sun, UserRound, X, Settings,
} from 'lucide-react'
import { apiBacked } from './services/financeService'
import { getKrxOverview, getMarketIndices } from './services/apiFinanceService'
import { DataSourceInfo } from './components/InfoTip'
import { kstStamp, krxIndexNote, tossIndexGap, tossIndexNote, tossIndexShort, type KrSession } from './services/tossMarket'
import { awaitingKrIndexClose, lastClosedKrDay } from './services/marketSession'
import { kstDate } from './services/priceBasis'
import { mockFinanceService } from './mocks/mockFinance'
import type { MemberSession } from './services/membership'
import { Dialog } from './components/Dialog'
import { KoreaEconomy } from './components/KoreaEconomy'
import { DataStatus } from './components/DataStatus'
import { Economics } from './components/Economics'
const MarketCalendar = lazy(() => import('./components/economy/MarketCalendar').then(module => ({ default: module.MarketCalendar })))
import { AnalyticsConsent } from './components/AnalyticsConsent'
import { informationPages, SiteInformation, type InformationPage } from './components/SiteInformation'
import { UsAnalysis } from './components/UsAnalysis'
import { marketListings, parseStockPage, stockHref } from './services/marketListings'
import { KrxHeatmap, KrxMovers, krxOverviewReason } from './components/KrxMarketOverview'
import { MarketHeatmap } from './components/MarketHeatmap'
import { TossMarketStatus, TossRankings } from './components/TossMarketBoard'
import { WorkspaceBackup } from './components/WorkspaceBackup'
import { Toaster, toast } from 'sonner'
import { listingLabel } from './services/listingLabel'
import { UsMarketPanel } from './components/UsMarketPanel'
import { UsSessionBadge } from './components/UsSessionBadge'
import { KrSectorsFlows } from './components/MarketExtras'
import { Watchlist } from './components/Watchlist'
import { useWatchlist } from './storage/useWatchlist'
import { favoriteKey, isWatchlistSymbol } from './services/watchlist'
import { ActivityNotice, WatchlistStatus } from './components/WatchlistStatus'
import { marketNames } from './components/QuoteDisplay'
import { guestPreferences, guestStorage, type SettingsState } from './storage/guestStorage'
import { applyDocumentPreferences, themeCycle, themeLabels, useResolvedTheme } from './services/theme'
import { type EquityMarket } from './types/marketSymbol'
import { financialNumber, financialPercent } from './services/financialNumbers'
import { latestRate, useFxLatest } from './services/fxRates'
import { EconomyCompare, type KoreaRow } from './components/economy/EconomyCompare'
import { MacroThermometer } from './components/economy/MacroThermometer'
import { FxConverter } from './components/economy/FxConverter'
import type { FinanceSnapshot, FredIndicator, KrxOverview, MarketIndex } from './types/finance'
import { TickerStrip, type TickerItem } from './components/shell/TickerStrip'
import { ScrollTop } from './components/ScrollTop'
import { WatchContext } from './components/watch/WatchStar'
import { StatusDot, type DataTone } from './components/shell/StatusDot'
import { SectionNav } from './components/SectionNav'
import { LazySection } from './components/LazySection'
import { setMemberSession } from './services/memberTransport'
import { bottomMenu, mainMenu, mobileMenuGroups, type NavItem } from './services/navigation'
import { PortfolioSnapshot } from './components/overview/PortfolioSnapshot'
import { EconomySummary } from './components/overview/EconomySummary'
import { IndicatorGroups } from './components/economy/IndicatorGroups'
import { MarketBriefing, type Mover } from './components/overview/MarketBriefing'
import { usSession } from './services/usSession'
import { focusMarket } from './services/marketSession'
import { useMarketClock } from './services/useMarketClock'
import type { Observation } from './services/watchlistMetadata'
import { cachedName, defaultUsNames, koreanAliases, ownerName, pendingNameLabel, useSymbolNames } from './services/symbolNames'
import { searchKrxListings } from './services/krxSearch'
import { setUsOwner, useOwnerUsNames } from './services/usOwnerData'
import { tossIndexFor, useTossIndices } from './services/tossIndicesShared'
import type { MarketSymbol } from './types/marketSymbol'
import { useCardTilt, useNavIndicator } from './services/useInteractions'
import { goBack, href, pageOfPath, parentOf } from './services/routes'
import { pageKind, track } from './services/analytics'
import { useAnalytics } from './services/useAnalytics'

// Its table library is only needed when the KR market table is on screen, so it stays out of the first load.
const KrxTable = lazy(() => import('./components/market/KrxTable').then(module => ({ default: module.KrxTable })))
const FxDashboard = lazy(() => import('./components/FxDashboard'))
const FxSettings = lazy(() => import('./components/FxDashboard').then(module => ({ default: module.FxSettings })))
// Screens reached by navigation load on first use, so the overview does not ship them. Access is still checked by role.
const MemberAdmin = lazy(() => import('./components/MemberAdmin').then(module => ({ default: module.MemberAdmin })))
const ProviderHealth = lazy(() => import('./components/ProviderHealth').then(module => ({ default: module.ProviderHealth })))
const StockDetail = lazy(() => import('./components/StockDetail').then(module => ({ default: module.StockDetail })))
const Screener = lazy(() => import('./components/screener/Screener').then(module => ({ default: module.Screener })))
const SignalWidget = lazy(() => import('./components/screener/SignalWidget').then(module => ({ default: module.SignalWidget })))
const Compare = lazy(() => import('./components/Compare').then(module => ({ default: module.Compare })))
const Portfolio = lazy(() => import('./components/Portfolio').then(module => ({ default: module.Portfolio })))
const Journal = lazy(() => import('./components/Journal').then(module => ({ default: module.JournalHub })))
const Challenge = lazy(() => import('./components/Challenge').then(module => ({ default: module.Challenge })))
const HistoryChart = lazy(() => import('./components/HistoryChart'))
const KrIndexHistory = lazy(() => import('./components/KrIndexHistory'))
const isApi = apiBacked
const sampleMode = import.meta.env.VITE_DATA_MODE === 'sample' // literal so production builds drop the banner

const trendKeywords = ['반도체', '미국 금리', '환율', '코스피', '엔비디아', '배당주']
const trends = { id: 'trends', label: '키워드 트렌드', icon: Flame } as const
const refreshInterval = 30_000
// Tablet portrait/landscape and the Steam Deck (1280): icon rail by default; PC (1366+) keeps the full menu.
const compactRailQuery = '(min-width: 768px) and (max-width: 1365.98px)'
const railKey = 'finance.rail'
const mobileQuery = '(max-width: 767.98px)'
type Tab = typeof mainMenu[number]['id']
const marketTabs = [{ id: 'domestic', label: '국내' }, { id: 'global', label: '해외' }] as const
const adminPages = [{ id: 'settings', label: '일반' }, { id: 'members', label: '회원 승인 관리' }, { id: 'providers', label: '공급자 운영 상태' }] as const
type MarketPage = typeof marketTabs[number]['id']
type Page = Exclude<Tab, 'market'> | MarketPage | 'compare/ab' | 'members' | 'providers' | 'trends' | `economy/fx/${string}` | `stock/${string}` | `index/${string}`

type IndexId = 'kospi' | 'kosdaq' | 'spx' | 'nasdaq' | 'dow'
const marketIndices: readonly { id: IndexId; name: string; short: string; market: EquityMarket }[] = [
  { id: 'kospi', name: 'KOSPI', short: 'KOSPI', market: 'KR' }, { id: 'kosdaq', name: 'KOSDAQ', short: 'KOSDAQ', market: 'KR' },
  { id: 'dow', name: 'Dow Jones Industrial Average', short: 'DOW', market: 'US' },
  { id: 'spx', name: 'S&P 500', short: 'S&P 500', market: 'US' }, { id: 'nasdaq', name: 'NASDAQ Composite', short: 'NASDAQ', market: 'US' },
]
const tickerIndices = ['kospi', 'kosdaq', 'spx', 'nasdaq'] as const
function tossNote(toss: { tradingDate: string; observedAt: string | null }, session: KrSession | null | undefined, failed: boolean) {
  return { note: tossIndexNote(toss, session) + (failed ? ' · 갱신 지연' : ''),
    short: failed ? `${toss.tradingDate.slice(5)} 지연` : tossIndexShort(toss, session, kstDate(Date.now())),
    basis: `토스증권 Open API · 거래일 ${toss.tradingDate} · 관측 ${kstStamp(toss.observedAt)} · 등락률은 토스 전일 종가 대비 · 확정 종가 아님` }
}
/** The index days stay on the line; provider names, observation and collection times are behind one ⓘ. */
function IndexBasisLine({ items }: { items: TickerItem[] }) {
  if (!items.length) return null
  return <p className="heatmap-meta index-basis-line"><span>{items.map(item => `${item.label} ${item.note ?? '값 미확인'}`).join(' / ')}</span>
    <DataSourceInfo label="지수 데이터 출처">{items.map(item => <p key={item.id}><strong>{item.label}</strong> {item.basis ?? '확인된 값이 없습니다.'}</p>)}</DataSourceInfo></p>
}
const indexPage = (path: string) => marketIndices.find(index => path === 'index/' + index.id)

const indexUnavailable = {
  'provider-not-configured': '지수 시세 공급자 미연결',
  'no-observation': '유효한 관측값 없음',
  'provider-error': '지수 공급자 조회 실패',
  'not-published': '기준일 자료 미확인',
  'rate-limited': '공급자 요청 제한',
  weekend: '주말 휴장',
  'before-collection': '종가 미확인',
}

function assessIndices(quotes: MarketIndex[]): MarketAssessment {
  const unpublished = quotes.filter(quote => quote.reason === 'not-published')
  const unsuccessful = quotes.filter(quote => quote.reason !== 'not-published'
    && (quote.status === 'unavailable' || quote.reason === 'provider-error' || quote.reason === 'rate-limited'))
  const allUnpublished = unpublished.length > 0 && unpublished.length === quotes.length
  const usable = quotes.some(quote => quote.status !== 'unavailable')
  const partial = usable && !allUnpublished && unsuccessful.length < quotes.length && unsuccessful.length + unpublished.length > 0
  return {
    usable,
    outcome: !quotes.length || unsuccessful.length > 0 ? 'failure' : 'success',
    completeness: partial ? 'partial' : usable ? 'complete' : 'missing',
    publication: allUnpublished
      ? unpublished.some(quote => quote.status === 'stale') ? 'unpublished-previous' : 'unpublished'
      : 'confirmed',
    previous: unsuccessful.length === quotes.length && quotes.some(quote => quote.status === 'stale'),
    unconfigured: quotes.length > 0 && quotes.every(quote => quote.reason === 'provider-not-configured'),
  }
}

function assessKrx(data: KrxOverview): MarketAssessment {
  const usable = !!data.tradingDate
  return {
    usable,
    outcome: data.reason === 'provider-error' || data.reason === 'provider-not-configured' ? 'failure' : 'success',
    completeness: data.reason === 'same-date-data-unavailable' ? 'partial' : usable ? 'complete' : 'missing',
    publication: data.reason === 'not-published' ? usable && data.usingPreviousClose
      ? 'unpublished-previous' : 'unpublished' : 'confirmed',
    previous: data.usingPreviousClose,
    unconfigured: data.reason === 'provider-not-configured',
    reason: krxOverviewReason(data.reason) ?? (!usable ? 'KRX 자료 미확인' : undefined),
  }
}

/** Price and change lead; the trading date stays one line below, never a provider diagnosis beside the number. */

// Footer documents open as a layer over the current page; they never replace the route.
const informationHash = () => {
  const hash = location.hash.slice(1)
  return Object.hasOwn(informationPages, hash) ? hash as InformationPage : undefined
}

function routePage(defaultMarket: SettingsState['market']): Page | undefined {
  const hash = pageOfPath(location.pathname) ?? ''
  if (hash === 'market') return defaultMarket === 'global' ? 'global' : 'domestic'
  if (hash === 'domestic' || hash === 'global') return hash
  if (hash === 'companies/us') return 'global'
  // The standalone DART search page was removed: old links land on the market overview.
  if (hash === 'companies') {
    history.replaceState(history.state, '', href('overview'))
    return 'overview'
  }
  // FX display settings moved to 설정; keep the old link working.
  if (hash === 'economy/fx-settings') {
    history.replaceState(history.state, '', href('settings/fx'))
    return 'settings'
  }
  if (hash === 'settings/fx') return 'settings'
  if (parseStockPage(hash)) return hash as `stock/${string}`
  if (indexPage(hash)) return hash as `index/${string}`
  if (/^economy\/fx\/[A-Z]{3}\/[A-Z]{3}$/.test(hash)) return hash as `economy/fx/${string}`
  if (hash === 'members' || hash === 'providers' || hash === 'trends' || hash === 'compare/ab') return hash
  const route = mainMenu.find(item => item.id === hash)?.id
  return route === 'market' ? undefined : route
}

/** One status word for the market feed; the full provider message moves into the ⓘ popover. */
function feedTone(status: string | undefined, loading: boolean): DataTone {
  if (!isApi) return 'demo'
  if (loading && !status) return 'checking'
  if (status === 'failed' || status === 'unconfigured') return 'error'
  if (status === 'retained' || status === 'partial' || status === 'unpublished-previous') return 'delayed'
  if (status === 'unpublished') return 'closed'
  return status ? 'ok' : 'checking'
}

export function App({ member, signOut, accountBusy, accountError }: {
  member?: MemberSession; signOut?: () => void; accountBusy?: boolean; accountError?: string
} = {}) {
  const [settings, setSettings] = useState(guestStorage.loadSettings)
  const [tab, setTab] = useState<Page>(() => routePage(settings.market) ?? settings.market)
  const [information, setInformation] = useState(informationHash)
  // Sample preview only (the literal flag is dropped from production builds): a fixed fixture member so the member screens can be tried.
  // Set while rendering: child effects, which start the US reads, run before this component's own effects.
  setUsOwner(isApi && !sampleMode && !!member?.admin)
  const screenUser = member?.userId ?? (sampleMode ? 'sample-member' : undefined)
  useCardTilt()
  useEffect(() => { if (sampleMode && !member) setMemberSession('sample', 'sample-member') }, [member])
  const analytics = useAnalytics(tab, member?.userId)
  const { selected: watchlist, toggle, localError, blocked, pending: pendingFavorites, sync } = useWatchlist(screenUser)
  const [settingsFailure, setSettingsFailure] = useState(false)
  const [snapshot, setSnapshot] = useState<FinanceSnapshot>()
  const [revision, setRevision] = useState(0)
  const [request, setRequest] = useState(0)
  const [fxReady, setFxReady] = useState(false)
  const [ecosReady, setEcosReady] = useState(false)
  const [fredReady, setFredReady] = useState(false)
  const [compactRail, setCompactRail] = useState(() => matchMedia(compactRailQuery).matches)
  // The user's explicit choice (collapsed or not) wins over the width default and survives reloads.
  const [railOverride, setRailOverride] = useState<boolean | undefined>(() => {
    const saved = guestPreferences.load(railKey)
    return typeof saved === 'boolean' ? saved : undefined
  })
  const chooseRail = (next: boolean) => { setRailOverride(next); guestPreferences.save(railKey, next) }
  const [menuOpen, setMenuOpen] = useState(false)
  const collapsed = railOverride ?? compactRail
  useNavIndicator(tab + (collapsed ? ':c' : ''))
  const [refreshUntil, setRefreshUntil] = useState(0)
  const [refreshingPage, setRefreshingPage] = useState<Page>()
  const refreshLock = useRef(0)
  const refreshWork = useRef<{ page: Page; keys: Set<string>; failed: boolean } | null>(null)
  const [notice, setNotice] = useState<{ message: string; failed?: boolean }>()
  const clearNotice = useCallback(() => setNotice(undefined), [])
  const [movers, setMovers] = useState<Mover[]>([])
  const onWatchObservations = useCallback((rows: { listing: MarketSymbol; observation?: Observation }[]) => {
    setMovers(rows.flatMap(({ listing, observation }) => {
      const percent = observation?.quote?.changePercent
      return typeof percent === 'number' && Math.abs(percent) >= 3
        ? [{ name: observation?.name ?? listing.symbol, href: stockHref(listing), percent }] : []
    }).sort((a, b) => Math.abs(b.percent) - Math.abs(a.percent)))
  }, [])
  const onRefreshResult = useCallback((key: string, failed: boolean) => {
    const current = refreshWork.current
    if (!current?.keys.delete(key)) return
    current.failed ||= failed
    if (current.keys.size) return
    refreshWork.current = null
    setRefreshingPage(undefined)
    setNotice({ message: current.failed ? '일부 데이터를 갱신하지 못했습니다. 잠시 후 새로고침을 다시 눌러 주세요.' : '데이터를 갱신했습니다.', failed: current.failed })
  }, [])
  const menuDialog = useRef<HTMLDialogElement>(null)
  const menuScroll = useRef<{ top: number; path: string }>(null)
  const backdropPress = useRef(false)
  const openMobileMenu = () => {
    const dialog = menuDialog.current
    if (!dialog || dialog.open) return
    menuScroll.current = { top: window.scrollY, path: location.pathname }
    document.body.style.setProperty('--mobile-menu-scroll', `-${window.scrollY}px`)
    dialog.showModal()
    setMenuOpen(true)
  }
  const onMobileMenuClose = () => {
    const saved = menuScroll.current
    menuScroll.current = null
    document.body.style.removeProperty('--mobile-menu-scroll')
    if (saved) window.scrollTo({ top: location.pathname === saved.path ? saved.top : 0, behavior: 'instant' })
    setMenuOpen(false)
  }
  const closeMobileMenuForNavigation = () => {
    menuScroll.current = null
    menuDialog.current?.close()
  }
  const onMenuBackdrop = (event: React.MouseEvent<HTMLDialogElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom)
  }
  const mainContent = useRef<HTMLElement>(null)
  const previousTab = useRef(tab)
  useEffect(() => {
    const compact = matchMedia(compactRailQuery)
    const mobile = matchMedia(mobileQuery)
    const updateRail = () => setCompactRail(compact.matches)
    const closeMenu = () => { if (!mobile.matches) menuDialog.current?.close() }
    compact.addEventListener('change', updateRail)
    mobile.addEventListener('change', closeMenu)
    return () => {
      compact.removeEventListener('change', updateRail)
      mobile.removeEventListener('change', closeMenu)
    }
  }, [])
  const [economyRevision, setEconomyRevision] = useState(0)
  const [pending, setPending] = useState(!isApi)
  const [error, setError] = useState(false)
  const economyPage = tab === 'economy' || tab.startsWith('economy/')
  const fxPair = tab.startsWith('economy/fx/') ? tab.slice('economy/fx/'.length) : undefined
  const overview = tab === 'overview'
  // The full FX dashboard lives under 경제지표 only; the top strip carries USD/KRW elsewhere.
  const showFx = economyPage
  const market = tab === 'domestic' ? 'KR' : tab === 'global' ? 'US' : undefined
  const isMarket = tab === 'overview' || market !== undefined
  const showKrxOverview = isMarket && market !== 'US'
  // The ticker strip shows the core indices on every page, so the index feed is always active in API mode.
  // The index feed alone is re-read while a KRX close is awaited: the shared counter would reload every screen.
  const [indexPoll, setIndexPoll] = useState(0)
  const indices = useMarketEntry(isApi ? tab : undefined, request + indexPoll,
    getMarketIndices, assessIndices, '시장지수 조회 실패', 'indices', onRefreshResult, resolveIndexSnapshot)
  const krx = useMarketEntry(isApi && showKrxOverview ? tab : undefined, request,
    getKrxOverview, assessKrx, 'KRX 조회 실패', 'krx', onRefreshResult)
  const fxLatest = useFxLatest(request, isApi)
  const [koreaRows, setKoreaRows] = useState<KoreaRow[]>()
  const [usRows, setUsRows] = useState<FredIndicator[]>()
  const [usState, setUsState] = useState<'loading' | 'error' | 'off' | 'ready'>('loading')
  const usdKrw = isApi ? latestRate(fxLatest?.data, 'USD', 'KRW') : undefined
  const usdKrwBasis = usdKrw && { observationDate: usdKrw.observationDate, collectedAt: usdKrw.collectedAt,
    delayed: !!fxLatest?.data?.refreshError || !!fxLatest?.refreshFailed }
  const marketQuotes = indices.entry?.display
  const krxOverview = krx.entry
  const kospiQuote = isApi ? marketQuotes?.find(quote => quote.id === 'kospi') : undefined
  const kospiClose = kospiQuote && kospiQuote.status !== 'unavailable' && kospiQuote.tradingDate && kospiQuote.price
    ? { date: kospiQuote.tradingDate, close: kospiQuote.price } : undefined
  // Toss data is personal-use: only the owner account (or the fixture-only sample preview) renders or requests it.
  const tossBoard = isApi && (sampleMode || !!member?.admin)
  // Shared with the market board's index cards (one cached request per ~30 s), owner only.
  const tossIndices = useTossIndices(tossBoard, request)
  const clock = useMarketClock()
  const section = market ? 'market' : economyPage ? 'economy' : tab === 'members' || tab === 'providers' ? 'settings' : tab === 'compare/ab' ? 'compare' : tab
  useEffect(() => {
    if (!refreshUntil) return
    const timer = window.setTimeout(() => setRefreshUntil(0), Math.max(0, refreshUntil - Date.now()))
    return () => window.clearTimeout(timer)
  }, [refreshUntil])
  useEffect(() => {
    if (previousTab.current === tab) return
    previousTab.current = tab
    if (refreshWork.current && refreshWork.current.page !== tab) {
      refreshWork.current = null
      setRefreshingPage(undefined)
    }
    const main = mainContent.current
    if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true })
  }, [tab])
  const [visitedEconomy, setVisitedEconomy] = useState(economyPage)
  useEffect(() => {
    if (economyPage) setVisitedEconomy(true)
  }, [economyPage])
  useEffect(() => {
    let shown = location.pathname
    const change = () => {
      const page = informationHash()
      setInformation(page)
      if (page) return
      const { market: defaultMarket } = guestStorage.loadSettings()
      setTab(routePage(defaultMarket) ?? defaultMarket)
      // Closing an information layer leaves the page, and its scroll position, where it was.
      if (location.pathname !== shown) window.scrollTo(0, 0)
      shown = location.pathname
    }
    window.addEventListener('popstate', change)
    window.addEventListener('hashchange', change)
    return () => {
      window.removeEventListener('popstate', change)
      window.removeEventListener('hashchange', change)
    }
  }, [])
  // #settings/fx (and the old #economy/fx-settings) opens 설정 at the FX section.
  useEffect(() => {
    if (tab !== 'settings' || pageOfPath(location.pathname) !== 'settings/fx') return
    const timer = window.setTimeout(() => document.getElementById('fx-settings')?.scrollIntoView({ block: 'start' }), 120)
    return () => window.clearTimeout(timer)
  }, [tab])
  const previousTheme = useRef(settings.theme)
  useEffect(() => {
    if (previousTheme.current === settings.theme) return
    previousTheme.current = settings.theme
    track('theme_change', { theme: settings.theme })
  }, [settings.theme])
  const previousSettings = useRef(settings)
  const resolvedTheme = useResolvedTheme(settings.theme)
  useEffect(() => { applyDocumentPreferences(settings, resolvedTheme) }, [settings, resolvedTheme])
  useEffect(() => {
    const saved = guestStorage.saveSettings(settings)
    setSettingsFailure(!saved)
    if (previousSettings.current !== settings) {
      previousSettings.current = settings
      setNotice({ message: saved ? '화면 설정을 저장했습니다.' : '화면 설정을 저장하지 못했습니다. 현재 화면에만 적용됩니다.', failed: !saved })
    }
  }, [settings])
  useEffect(() => {
    if (isApi) return
    let active = true
    mockFinanceService.getSnapshot().then(data => {
      if (!active) return
      setSnapshot(data)
      setRevision(value => value + 1)
      setPending(false)
      onRefreshResult('demo', false)
    }, () => {
      if (!active) return
      setError(true)
      setPending(false)
      onRefreshResult('demo', true)
    })
    return () => { active = false }
  }, [request])
  const stock = parseStockPage(tab)
  const canRefresh = isApi ? !!stock || overview || showKrxOverview || economyPage : overview || economyPage || tab === 'trends'
  const loading = pending || (isApi && (((overview || !!market) && indices.loading) || krx.loading || (showFx && !fxReady) || (economyPage && !(ecosReady && fredReady))))
  const refreshing = canRefresh && (loading || refreshingPage === tab)
  const refreshDisabled = !canRefresh || refreshing || !!refreshUntil
  const refresh = () => {
    if (refreshDisabled || Date.now() < refreshLock.current) return
    refreshLock.current = Date.now() + refreshInterval
    setRefreshUntil(refreshLock.current)
    const keys = !isApi ? ['demo'] : [
      ...(overview || market ? ['indices'] : []), ...(showKrxOverview ? ['krx'] : []),
      ...(stock ? ['stock'] : []),
      ...(showFx ? ['fx'] : []), ...(economyPage ? ['ecos', 'fred'] : []),
    ]
    refreshWork.current = { page: tab, keys: new Set(keys), failed: false }
    setRefreshingPage(tab)
    setError(false)
    if (!isApi) {
      setPending(true)
      setRequest(value => value + 1)
    }
    if (isApi && (isMarket || stock)) setRequest(value => value + 1)
    if (economyPage) setEconomyRevision(value => value + 1)
  }
  // Optional automatic refresh of the visible page (설정 → 자동 새로고침), paused while the tab is hidden.
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  useEffect(() => {
    if (settings.autoRefresh === 'off') return
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') refreshRef.current() }, Number(settings.autoRefresh) * 1000)
    return () => window.clearInterval(timer)
  }, [settings.autoRefresh])

  const current = [...mainMenu, trends].find(item => item.id === section)
  const index = indexPage(tab)
  const detailMarket = stock?.market ?? index?.market
  const navSection = detailMarket ? 'market' : section
  // Closing returns to the page underneath without a route change (no reload, no scroll jump).
  const closeInformation = () => {
    if (informationHash()) history.replaceState(history.state, '', location.pathname + location.search)
    setInformation(undefined)
  }
  const pageLabel = index?.name ?? current?.label
  const parent = parentOf(tab)
  // The phone header names the screen; the page's own h1 stays in the document for assistive technology.
  const headerTitle = stock ? cachedName(stock) ?? stock.symbol : market ? (market === 'KR' ? '국내 시장' : '해외 시장') : fxPair ? '환율'
    : tab === 'compare/ab' ? 'A vs B 비교' : adminPages.find(page => page.id === tab && page.id !== 'settings')?.label ?? pageLabel
  const fx = snapshot?.quotes.find(quote => quote.kind === 'fx')
  const toggleWatch: typeof toggle = (listing) => {
    if (!blocked) track(watchlist.some(item => favoriteKey(item) === favoriteKey(listing)) ? 'watchlist_remove' : 'watchlist_add', { market: listing.market })
    // Members get the message after the server answers; a browser-only list is saved at once.
    if (!member && !blocked) toast.success(listingLabel(listing) + ': ' + (watchlist.some(item => favoriteKey(item) === favoriteKey(listing)) ? '관심종목에서 삭제했습니다.' : '관심종목에 추가했습니다.'))
    return toggle(listing)
  }
  const watchlistProps = { selected: watchlist, onToggle: toggleWatch, blocked, pending: pendingFavorites, loading: sync?.status === 'loading' || sync?.failure === 'load', live: isApi }
  const navigationLinks = (items: readonly NavItem[], beforeNavigate?: () => void) =>
    items.map(({ id, label, icon: Icon }) => <a key={id} href={href(id)}
      aria-current={id === navSection ? (id === section && id === tab ? 'page' : 'location') : undefined}
      onClick={event => {
        beforeNavigate?.()
        track('navigation_click', { tab_name: pageKind(id).tab_name })
        if (id === 'market' && market && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault()
          window.scrollTo(0, 0)
        } else if (id === tab) window.scrollTo(0, 0)
      }}>
      <Icon className="navigation-icon" size={18} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
    </a>)
  const themeLabel = `테마: ${themeLabels[settings.theme]} · ${themeLabels[themeCycle[settings.theme]]}(으)로 전환`
  const ThemeIcon = settings.theme === 'system' ? MonitorSmartphone : settings.theme === 'dark' ? Moon : Sun
  const refreshLabel = refreshing ? '데이터 새로고침 진행 중'
    : canRefresh && refreshUntil ? '데이터 새로고침 제한 시간 대기 중'
      : refreshDisabled ? '새로고침할 데이터 없음' : '데이터 새로고침'
  const RailIcon = collapsed ? PanelLeftOpen : PanelLeftClose
  const tone = feedTone(indices.entry?.lastCheck.status, indices.loading)
  useSymbolNames()
  useOwnerUsNames([...marketListings.map(entry => entry.listing), ...watchlist])
  const paletteEntries: PaletteEntry[] = [
    ...[...mainMenu, ...(!isApi || tab === 'trends' ? [trends] : []), ...(member?.admin ? adminPages.slice(1) : [])]
      .map(item => ({ label: item.label, href: href(item.id), detail: '메뉴', group: '메뉴' })),
    ...marketTabs.map(({ id, label }) => ({ label: label + ' 시장', href: href(id), detail: '시장', group: '메뉴' })),
    // Names people type for the figures on the economy screen; no data is read for the search itself.
    ...([['rates', '기준금리·국채 금리', '금리 기준금리 국채 국고채 장단기 FOMC 한국은행 연준'], ['prices', '소비자물가(CPI)', '물가 CPI PCE 인플레이션'],
      ['activity', '경기·고용', 'GDP 성장률 실업률 고용 경기'], ['liquidity', '통화량·유동성', 'M2 통화량 유동성'],
      ['calendar', '경제 일정', '발표 일정 FOMC 금통위 캘린더']] as const).map(([id, label, keywords]) =>
      ({ id: 'indicator-' + id, label, href: href('economy'), detail: '경제·일정 화면', keywords, group: '경제지표' })),
    ...marketIndices.map(item => ({ label: item.name, href: href('index/' + item.id), detail: marketNames[item.market] + ' 지수', keywords: item.id + item.short, group: '지수·환율' })),
    ...['USD/KRW', 'JPY/KRW', 'EUR/KRW', 'USD/JPY'].map(pair => ({ label: pair, href: href('economy/fx/' + pair), detail: '환율', keywords: pair.replace('/', ''), group: '지수·환율' })),
    ...marketListings.map(({ listing, name }) => ({ label: ownerName(listing) ?? name, href: stockHref(listing), detail: listing.symbol + ' · ' + marketNames[listing.market],
      keywords: [listing.symbol, name, listing.market === 'US' && koreanAliases[listing.symbol]].filter(Boolean).join(' '), group: '종목' })),
    ...defaultUsNames.filter(({ symbol }) => ![...marketListings.map(entry => entry.listing), ...watchlist].some(item => item.market === 'US' && item.symbol === symbol))
      .map(({ symbol, name }) => ({ label: ownerName({ market: 'US', symbol }) ?? name, href: stockHref({ market: 'US', exchange: 'XNAS', symbol }), detail: symbol + ' · ' + marketNames.US,
        keywords: symbol + ' ' + koreanAliases[symbol], group: '종목' })),
    ...watchlist.filter(listing => !marketListings.some(entry => favoriteKey(entry.listing) === favoriteKey(listing)))
      .map(listing => {
        const name = cachedName(listing)
        return { label: name ?? pendingNameLabel(listing.symbol), href: stockHref(listing), detail: listing.symbol + ' · ' + marketNames[listing.market] + ' 관심종목', keywords: [listing.symbol, listing.market === 'US' && koreanAliases[listing.symbol]].filter(Boolean).join(' '), group: '종목' }
      }),
  ]
  const demoIndex = (id: typeof tickerIndices[number]): MarketIndex | undefined => {
    const item = marketIndices.find(entry => entry.id === id)!
    const quote = snapshot?.quotes.find(entry => entry.id === id)
    return quote && { id, name: item.name, status: 'available', price: quote.price, change: quote.change, changePercent: quote.percent,
      observedAt: quote.asOf, tradingDate: quote.asOf.slice(0, 10), collectedAt: quote.asOf, source: 'DEMO' } as MarketIndex
  }

  const closedKrDay = lastClosedKrDay()
  const tradingKrDay = clock.kr.id === 'regular' ? clock.kr.date : null
  // While the latest closed session has no KRX close yet, the index snapshot is read again every 10 minutes, so the
  // official value replaces a Toss or previous reading without the viewer pressing refresh.
  const awaitingKrxClose = isApi && !!marketQuotes && awaitingKrIndexClose(marketQuotes, closedKrDay)
  useEffect(() => {
    if (!awaitingKrxClose) return
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') setIndexPoll(value => value + 1) }, 600_000)
    return () => window.clearInterval(timer)
  }, [awaitingKrxClose])

  const tickerItems: TickerItem[] = tickerIndices.map(id => {
    const item = marketIndices.find(entry => entry.id === id)!
    const quote = isApi ? marketQuotes?.find(quote => quote.id === id) ?? (marketQuotes === null ? null : undefined) : demoIndex(id)
    // KR indices: the owner's Toss value replaces an older KRX close; otherwise the KRX close is marked with its day.
    const korean = id === 'kospi' || id === 'kosdaq'
    const toss = isApi && korean ? tossIndexFor(tossIndices?.data, id, quote?.status === 'unavailable' ? null : quote?.tradingDate) : null
    // The owner's newer reading did not arrive while the session runs: the close stays, and the line says why.
    const gap = isApi && tossBoard && korean && !toss && tradingKrDay && !(quote && quote.status !== 'unavailable' && quote.tradingDate >= tradingKrDay)
      ? tossIndexGap(tossIndices, id) : null
    const close = isApi && quote && quote.status !== 'unavailable' ? quote : null
    // KRX closes arrive after the evening collection, so every close names its trading day and is not read as live.
    // The two KR indices also name the provider, as either one can be shown.
    const note = close && (korean ? krxIndexNote(close.tradingDate, closedKrDay, tradingKrDay) + (gap ? ' · ' + gap : '')
      : close.tradingDate.slice(5) + ' 종가' + (close.status === 'stale' ? ' 이전 값' : ''))
    return { id, label: item.short, href: href('index/' + id), quote,
      ...(toss ? { live: toss, ...tossNote(toss, tossIndices?.data?.session, !!tossIndices?.failed) }
        : close ? { note: note!, short: close.tradingDate.slice(5) + (close.status === 'stale' || korean && close.tradingDate < (tradingKrDay ?? closedKrDay) ? ' 이전' : ' 종가'), basis: `${close.tradingDate} 종가 · ${korean ? 'KRX 일별 확정 자료' : close.source} · 수집 ${kstStamp(close.collectedAt)} · 전일 종가 대비${gap ? ` · ${gap} · 실시간 지수 대신 최근 확정 종가를 표시` : ''}`,
          ...(gap && { short: `${close.tradingDate.slice(5)} ${gap.includes('실패') ? '실패' : '이전'}` }) } : {}) }
  })
  // The top strip shows the values; the briefing only names their sources.
  const indexSourceNotes = tickerItems.map(item => ({ id: item.id, label: item.label, source: item.basis }))
  // Home briefing: states worth knowing only; normal operation adds no line.
  const briefingNotes = !isApi ? [] : [
    indices.entry?.lastCheck.message, krxOverview?.lastCheck.message && 'KRX: ' + krxOverview.lastCheck.message,
    tossBoard && tossIndices?.failed && '토스 지수 조회 실패 · 상단에는 확인된 값을 표시합니다.',
    usdKrwBasis?.delayed && '환율 갱신 지연', tossIndices?.data?.session?.phase === 'holiday' && '국내 증시 휴장일',
    usSession().reason && '미국 ' + usSession().reason,
  ].filter((note): note is string => !!note)
  // The market pages no longer repeat the index cards, so the source and time of the top figures are written out here.
  const indexSources = market ? tickerItems.filter(item => marketIndices.find(entry => entry.id === item.id)!.market === market) : []
  const dow = market === 'US' ? marketQuotes?.find(quote => quote.id === 'dow') : undefined

  // The judged summary leads the economy screen. One position, so moving to an FX address does not remount or re-read it.
  const thermometer = economyPage && isApi && <MacroThermometer usdKrw={usdKrwBasis && { rate: usdKrw?.rate ?? null, ...usdKrwBasis }} tenYear={usRows?.find(row => row.seriesId === 'DGS10')} admin={!sampleMode && !!member?.admin} />

  return <DisplayCurrencyProvider basis={{ ...usdKrwBasis, rate: usdKrw?.rate ?? null, observationDate: usdKrw?.observationDate ?? null }}><WatchContext.Provider value={{ selected: watchlist, onToggle: toggleWatch, blocked, pending: pendingFavorites }}>
    {/* Outside .app: the toaster renders an empty <section>, which would take a row of the app grid. */}
    <Toaster position="bottom-center" theme={resolvedTheme} closeButton duration={2000} offset={{ bottom: 24 }} mobileOffset={{ bottom: 120 }}
      toastOptions={{ className: 'fd-toast' }} containerAriaLabel="알림" />
    <div className={['app', 'ticker-slim', collapsed && 'rail-collapsed'].filter(Boolean).join(' ')}>
    {notice && <ActivityNotice key={notice.message} {...notice} onClose={clearNotice} />}
    <ScrollTop />
    <a className="skip-link" href="#main-content" onClick={event => {
      event.preventDefault()
      document.getElementById('main-content')?.focus()
    }}>본문으로 이동</a>
    <header className="topbar">
      <div className="mobile-header-lead">
        {parent ? <button type="button" className="icon-button" aria-label="이전 화면" title="이전 화면" onClick={() => goBack(parent)}><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          : <a className="icon-button" href={href('overview')} aria-label="홈"><img src={import.meta.env.BASE_URL + 'favicon.svg?v=19k'} alt="" width={28} height={28} /></a>}
        <span className="mobile-title" aria-hidden="true">{headerTitle}</span>
      </div>
      <a className="brand" href={href('overview')} aria-label={isApi ? 'Finance Dashboard' : 'Finance Dashboard (DEMO 모드)'}>
        <img className="brand-icon" src={import.meta.env.BASE_URL + 'favicon.svg?v=19k'} alt="" width={28} height={28} />
        <span className="brand-copy">
          <span className="brand-name">Finance</span>
          {!isApi && <small className="brand-demo">DEMO</small>}
          {sampleMode && <small className="brand-demo">SAMPLE</small>}
        </span>
      </a>
      <TickerStrip loading={isApi ? indices.loading : pending}
        fx={isApi ? usdKrw : fx ? { rate: fx.price, observationDate: null } : undefined}
        items={tickerItems} />
      <div className="top-actions">
        <CommandPalette entries={paletteEntries} canTrade={!!screenUser} searchListings={isApi ? searchKrxListings : undefined} />
        <StatusDot tone={tone}>
          {!isApi ? <p>DEMO 모드: 가상 데이터로 화면만 확인합니다.</p> : <>
            {indices.entry?.lastCheck.message && <p>{indices.entry.lastCheck.message}</p>}
            {!!marketQuotes?.length && <ul className="info-list">{marketQuotes.map(quote => <li key={quote.id}>
              <span>{quote.name}</span>{quote.status === 'unavailable' ? <span>{indexUnavailable[quote.reason]}</span>
                : <span><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가 · {quote.source}{quote.status === 'stale' ? ' · 이전 값' : ''}</span>}
            </li>)}</ul>}
            {usdKrwBasis?.observationDate && <p>USD/KRW <FxBasis basis={usdKrwBasis} /></p>}
            {member?.admin && <p><a className="text-link" href={href('providers')}>공급자 운영 상태 보기</a></p>}
          </>}
        </StatusDot>
        {/* Kept in place on stock pages (they have their own), so the header never reflows. */}
        <button className={stock ? 'icon-button stock-refresh' : 'icon-button'} onClick={refresh} disabled={refreshDisabled}
          aria-label={refreshLabel} title={refreshLabel}><RefreshCw className={refreshing ? 'refresh-spin' : undefined} size={17} strokeWidth={1.75} /></button>
        <button type="button" className="icon-button mobile-menu-trigger" aria-label="전체 메뉴" title="전체 메뉴"
          aria-haspopup="dialog" aria-controls="mobile-menu" aria-expanded={menuOpen} onClick={openMobileMenu}>
          <LayoutGrid size={19} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button className="icon-button theme-button" aria-label={themeLabel} title={themeLabel}
          onClick={() => setSettings(previous => ({ ...previous, theme: themeCycle[previous.theme] }))}>
          <ThemeIcon size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <a className="icon-button account-button" href={href('settings')} aria-label={member ? '계정 및 설정' : '설정'}
          title={member ? '계정 및 설정' : '설정'}>
          {member ? <UserRound size={18} strokeWidth={1.75} aria-hidden="true" /> : <Settings size={18} strokeWidth={1.75} aria-hidden="true" />}
        </a>
      </div>
    </header>
    <aside className="sidebar">
      <nav className="side-navigation" id="desktop-navigation" aria-label="주 메뉴">{navigationLinks(mainMenu)}</nav>
      {(!isApi || tab === 'trends') && <nav className="side-navigation" aria-label="추가 메뉴">{navigationLinks([trends])}</nav>}
      <button className="rail-toggle" type="button" aria-expanded={!collapsed} aria-controls="desktop-navigation"
        aria-label={collapsed ? '메뉴 펼치기' : '메뉴 접기'} title={collapsed ? '메뉴 펼치기' : '메뉴 접기'}
        onClick={() => chooseRail(!collapsed)}><RailIcon size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>{collapsed ? '메뉴 펼치기' : '메뉴 접기'}</span></button>
    </aside>
    <div className="workspace">
      <main id="main-content" ref={mainContent} className={overview ? 'market-overview' : market ? 'market-explorer'
        : economyPage ? 'economy-workspace' : tab === 'settings' ? 'settings-workspace' : undefined} tabIndex={-1}>
        {sampleMode && <p className="sample-banner" role="note">샘플 데이터 미리보기 — 화면 확인용 가상 데이터이며 실제 시세·공시·재무가 아닙니다.</p>}
        {!stock && <div className="page-heading"><div className="page-title"><h1>{market ? (market === 'KR' ? '국내 시장' : '해외 시장') : pageLabel}</h1>
          {market === 'US' && <UsSessionBadge />}</div>
          {market && <nav className="segmented market-switch" aria-label="시장 구분">
            {marketTabs.map(({ id, label }) => <a key={id} href={href(id)}
              aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
          </nav>}
        </div>}
        {!stock && section === 'compare' && <SectionNav label="분석·비교 화면" current={tab} items={[{ id: 'compare', label: '신호 스크리너' }, { id: 'compare/ab', label: 'A vs B 비교' }]} />}
        {!stock && section === 'economy' && <SectionNav label="경제·일정 화면" current="economy" items={[{ id: 'economy', label: '환율·금리·물가' }]} />}
        {!stock && section === 'settings' && member?.admin && <SectionNav label="설정 화면" current={tab} items={adminPages} />}
        {sync && <WatchlistStatus sync={sync} email={member?.email} compact={!!stock} />}
        {stock ?
          <Suspense fallback={<LoadingSkeleton message="종목 화면을 불러오는 중입니다." shape="detail" />}><StockDetail userId={member?.userId} revision={request} onRefreshResult={onRefreshResult} refreshing={refreshing} refreshLabel={refreshLabel} onRefresh={refresh} refreshDisabled={refreshDisabled} favoriteDisabled={blocked || !!member && !isWatchlistSymbol(stock)} listing={stock} saved={watchlist.some(item => favoriteKey(item) === favoriteKey(stock))}
            onToggle={() => toggleWatch(stock)} fundamentalAccess={member?.admin ? 'admin' : member ? 'member' : 'guest'} usQuote={isApi && stock.market === 'US'} liveQuote={isApi && stock.market === 'KR' && stock.exchange === 'XKRX'} /></Suspense>
          : index ? <section className="panel stock-detail" aria-label="지수 상세">
            <div className="section-heading"><a className="icon-button back-link" href={href(index.market === 'KR' ? 'domestic' : 'global')} aria-label="시장으로 돌아가기" title="시장으로 돌아가기"><ArrowLeft size={18} aria-hidden="true" /></a>
            </div>
            {isApi && index.market === 'US' ? <UsAnalysis key={index.id} symbol={index.name} indexId={index.id} />
              : tossBoard && (index.name === 'KOSPI' || index.name === 'KOSDAQ')
                ? <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}><KrIndexHistory key={index.id} symbol={index.name as 'KOSPI' | 'KOSDAQ'} /></Suspense>
                : <p className="state" role="status">국내 지수 시계열은 KRX 확정 종가 최근 2거래일만 보관하고 있어 차트를 제공하지 않습니다.</p>}
          </section> : <>
        {localError && <p className="notice data-message" data-state="error" role="status">
          관심종목을 이 브라우저에 저장하지 못했습니다. 변경은 현재 화면에서만 유지됩니다.
        </p>}
        {settingsFailure && tab !== 'settings' && <p className="notice data-message" data-state="error" role="status">
          화면 설정을 저장하지 못했습니다. 변경은 현재 화면에서만 유지됩니다.
        </p>}
        {!overview && pending && (!isApi || !economyPage) && <LoadingSkeleton message="데이터를 불러오는 중입니다." shape="rows" />}
        {error && (!isApi || !economyPage) && <div className="panel state"><p role="alert">{isApi ? 'API 데이터를 불러오지 못했습니다.' : '데이터 갱신에 실패했습니다.'}</p><button className="button" onClick={refresh} disabled={!!refreshUntil}>다시 시도</button></div>}
        <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}>
        {overview && <div className="home-flow">
          <MarketBriefing revision={request} krx={isApi ? krxOverview?.display : null} movers={movers} notes={briefingNotes} sectors={tossBoard} clock={clock} indices={indexSourceNotes} />
          <LazySection title="투자 신호"><SignalWidget live={isApi} signedIn={!!member || sampleMode} first={focusMarket(clock.focus)}
            trading={clock.focus === 'kr-regular' || clock.focus === 'kr-after' || clock.focus === 'us-regular'} /></LazySection>
          <Watchlist {...watchlistProps} summary onObservations={onWatchObservations} />
          <PortfolioSnapshot userId={screenUser} live={isApi} usdKrw={isApi ? usdKrw?.rate ?? null : fx?.price ?? null} />
          <EconomySummary revision={request} live={isApi} />
        </div>}
        {market === 'KR' && <>
          <IndexBasisLine items={indexSources} />
          {krxOverview?.lastValid && krxOverview.lastCheck.message && <p className="heatmap-meta" role="status">{krxOverview.lastCheck.message}</p>}
          {/* Ranking first, then flows and sectors, the heatmap and the rest. Lower sections mount when scrolled near. */}
          <div className={tossBoard ? 'market-grid' : undefined}>
            {tossBoard
              ? <TossRankings revision={request} fallback={<KrxMovers data={krxOverview?.display} message={krxOverview?.lastCheck.message} />} />
              : <KrxMovers data={isApi ? krxOverview?.display : null} message={isApi ? krxOverview?.lastCheck.message : 'KRX 공급자 미연결'} />}
            {tossBoard && <LazySection title="시장 수급 · 업종 강약"><KrSectorsFlows /></LazySection>}
          </div>
          <LazySection title="국내 시장 히트맵" onShow={() => track('heatmap_view', { market: 'KR' })}>
            {isApi ? <KrxHeatmap data={krxOverview?.display} message={krxOverview?.lastCheck.message} sectorBubbles={tossBoard} />
              : <MarketHeatmap market="KR" favorites={watchlist} />}
          </LazySection>
          {isApi && <LazySection title="시총 테이블"><Suspense fallback={<LoadingSkeleton message="시총 테이블을 불러오는 중입니다." shape="chart" />}><KrxTable data={krxOverview?.display} /></Suspense></LazySection>}
          {tossBoard && <LazySection title="장 상태 · 국고채 금리"><TossMarketStatus revision={request} /></LazySection>}
        </>}
        {market === 'US' && <>
          <IndexBasisLine items={indexSources} />
          {isApi ? <UsMarketPanel owner={tossBoard} vixEnabled={!sampleMode && !!member?.admin} /> : <MarketHeatmap market="US" favorites={watchlist} />}
          {dow && <p className="heatmap-meta us-dow"><a className="text-link" href={href('index/dow')}>Dow Jones</a>{dow.status === 'unavailable' ? ' 값 미확인'
            : <> <b className="num">{financialNumber(dow.price)}</b>{dow.changePercent !== null && <span className="num"> {financialPercent(dow.changePercent, true)}</span>} · {dow.tradingDate} 종가 · {dow.source}{dow.status === 'stale' ? ' · 이전 값' : ''}</>}</p>}
        </>}
        {tab === 'compare' && <Screener live={isApi} signedIn={!!member || sampleMode} owner={isApi && !sampleMode && !!member?.admin} />}
        {tab === 'compare/ab' && <Compare live={isApi} access={member?.admin ? 'admin' : member ? 'member' : 'guest'} />}
        {tab === 'portfolio' && <Portfolio key={screenUser ?? ''} kospi={kospiClose} live={isApi} userId={screenUser} usdKrw={isApi ? usdKrw?.rate ?? null : fx?.price ?? null} usdKrwDate={isApi ? usdKrw?.observationDate ?? undefined : undefined} fxBasis={usdKrwBasis} />}
        {tab === 'journal' && (screenUser ? <Journal userId={screenUser} live={isApi} usdKrw={isApi ? usdKrw?.rate ?? null : fx?.price ?? null} /> : <section className="portfolio" aria-label="투자 일지"><p className="state" role="status">투자 일지는 로그인한 회원이 사용할 수 있습니다.</p></section>)}
        {tab === 'challenge' && <Challenge live={isApi} userId={screenUser} usdKrw={isApi ? usdKrw?.rate ?? null : fx?.price ?? null} />}
        {tab === 'watchlist' && <Watchlist {...watchlistProps} standalone storage={member ? 'account' : 'browser'} owner={!!member?.admin} userId={member?.userId} />}
        {tab === 'trends' && isApi && <HistoryChart simulated={false} items={trendKeywords.map(name => ({ id: name, name }))} revision={revision} />}
        {snapshot && tab === 'trends' && <HistoryChart simulated items={snapshot.trendTopics.map(name => ({ id: name, name }))} revision={revision} />}
        {thermometer}
        {economyPage && isApi && <FxDashboard revision={economyRevision} requestedPair={fxPair} onRefreshReady={setFxReady} onRefreshResult={onRefreshResult} />}
        {economyPage && isApi && <FxConverter revision={economyRevision} />}
        {economyPage && !fxPair && <Suspense fallback={<LoadingSkeleton message="일정을 불러오는 중입니다." shape="rows" />}><MarketCalendar live={isApi} revision={economyRevision} /></Suspense>}
        </Suspense>
        </>}
        {(economyPage || visitedEconomy) && (isApi || snapshot) &&
          <div className="economy-stack" hidden={!economyPage}>
          {isApi && economyPage && <IndicatorGroups revision={economyRevision} />}
          {isApi && <EconomyCompare koreaRows={koreaRows} usRows={usRows} usState={usState} />}
          {isApi && <KoreaEconomy revision={economyRevision} visible={economyPage} onRefreshReady={setEcosReady} onRefreshResult={onRefreshResult} onData={setKoreaRows} />}
          <Economics api={isApi && economyPage} demo={snapshot?.indicators} detailed={economyPage} revision={economyRevision} onRefreshReady={setFredReady} onRefreshResult={onRefreshResult} onData={setUsRows} onState={setUsState} />
        </div>}
        {tab === 'members' && (member?.admin ? <Suspense fallback={<LoadingSkeleton message="화면을 불러오는 중입니다." shape="rows" />}><MemberAdmin userId={member.userId} /></Suspense>
          : <p className="panel state">접근할 수 없는 화면입니다.</p>)}
        {tab === 'providers' && (member?.admin ? <Suspense fallback={<LoadingSkeleton message="화면을 불러오는 중입니다." shape="rows" />}><ProviderHealth /></Suspense>
          : <p className="panel state">접근할 수 없는 화면입니다.</p>)}
        {tab === 'settings' && <>
          {member && <section className="panel member-panel">
            <h2>계정</h2>
            <p>{member.email}</p>
            <div className="member-actions">
              <button className="button" disabled={accountBusy} onClick={signOut}>로그아웃</button>
            </div>
            {accountError && <p className="notice" role="alert">{accountError}</p>}
          </section>}
          <section className="panel settings-panel">
            <div className="panel-heading">
              <h2>화면</h2>
              {settingsFailure && <p className="settings-save" data-state="error" role="status">저장 실패 · 현재 화면에만 적용됨</p>}
            </div>
            <div className="setting"><strong>테마</strong>
              <div className="segmented" role="group" aria-label="테마">
                <button aria-pressed={settings.theme === 'system'} onClick={() => setSettings({ ...settings, theme: 'system' })}><MonitorSmartphone size={15} aria-hidden="true" /> 시스템</button>
                <button aria-pressed={settings.theme === 'dark'} onClick={() => setSettings({ ...settings, theme: 'dark' })}><Moon size={15} aria-hidden="true" /> 다크</button>
                <button aria-pressed={settings.theme === 'light'} onClick={() => setSettings({ ...settings, theme: 'light' })}><Sun size={15} aria-hidden="true" /> 라이트</button>
              </div>
            </div>
            <SettingSelect label="상승·하락 색상" value={settings.colors} options={{ red: '한국형 · 상승 빨강 · 하락 파랑', green: '글로벌 · 상승 초록 · 하락 빨강' }} onChange={colors => setSettings({ ...settings, colors })} />
            <SettingSelect label="글자 크기" value={settings.fontSize}
              options={{ normal: '기본', large: '크게' }} onChange={fontSize => setSettings(previous => ({ ...previous, fontSize }))} />
            <SettingSelect label="시작 화면" value={settings.market} options={{ overview: '홈', domestic: '국내 시장', global: '해외 시장' }} onChange={market => setSettings({ ...settings, market })} />
            <SettingSelect label="자동 새로고침" value={settings.autoRefresh} options={{ off: '끄기 (수동)', '60': '1분마다', '300': '5분마다' }} onChange={autoRefresh => setSettings({ ...settings, autoRefresh })} />
          </section>
          {isApi && <section className="panel settings-panel" id="fx-settings" aria-labelledby="fx-settings-title" tabIndex={-1}>
            <div className="panel-heading"><h2 id="fx-settings-title">환율 표시</h2></div>
            <Suspense fallback={<LoadingSkeleton message="환율 설정을 불러오는 중입니다." shape="rows" />}><FxSettings /></Suspense>
          </section>}
          {analytics.available && <section className="panel settings-panel" aria-labelledby="analytics-title">
            <div className="panel-heading"><h2 id="analytics-title">개인정보 및 데이터 수집</h2></div>
            <label className="setting"><strong>서비스 이용 통계 수집</strong>
              <span className="consent-setting"><span role="status">{analytics.state === 'granted' ? '동의함' : analytics.state === 'denied' ? '동의하지 않음'
                : analytics.state === 'unanswered' ? '선택 전' : analytics.state === 'unknown' ? '확인 중' : '확인 불가 · 수집 안 함'}</span>
                <input type="checkbox" checked={analytics.enabled} disabled={analytics.saving || analytics.state === 'unknown'}
                  onChange={event => void analytics.setConsent(event.target.checked)} /></span></label>
            {analytics.error && <p className="data-message" data-state="error" role="alert">{analytics.error}</p>}
            <p className="heatmap-meta">동의한 동안에만 Google Analytics에 화면 종류와 사용한 기능을 보냅니다. 종목코드·검색어·포트폴리오 내용은 보내지 않습니다. <a href="#privacy">개인정보처리방침</a></p>
          </section>}
          <WorkspaceBackup userId={member?.userId} />
        </>}
      </main>
      {/* Hidden while the privacy page it links to is being read. */}
      {analytics.state === 'unanswered' && information !== 'privacy' && <AnalyticsConsent saving={analytics.saving} onAnswer={granted => void analytics.setConsent(granted)} />}
      <footer className="app-footer">
        <nav className="footer-links" aria-label="안내">
          {Object.entries(informationPages).map(([id, label]) =>
            <a key={id} href={'#' + id} aria-current={information === id ? 'page' : undefined}>{label}</a>)}
        </nav>
      </footer>
      {information && <Dialog key={information} title={informationPages[information]} variant="document" ownHistory onClose={closeInformation}>
        <SiteInformation page={information} />
        {information === 'sources' && <section className="provider-status-panel" aria-label="공급자별 데이터 상태">
          <DataStatus api={isApi} indices={marketQuotes} indexCheck={indices.check} krx={krxOverview?.display} krxCheck={krx.check} />
        </section>}
      </Dialog>}
    </div>
    <nav className="mobile-navigation" aria-label="모바일 주 메뉴">
      {navigationLinks(bottomMenu, () => undefined)}
      <button type="button" aria-haspopup="dialog" aria-controls="mobile-menu" aria-expanded={menuOpen}
        className={bottomMenu.some(item => item.id === navSection) ? undefined : 'mobile-menu-active'}
        onClick={openMobileMenu}><Ellipsis className="navigation-icon" size={18} strokeWidth={1.75} aria-hidden="true" /><span>더보기</span></button>
    </nav>
    <dialog id="mobile-menu" ref={menuDialog} aria-labelledby="mobile-menu-title" onClose={onMobileMenuClose}
      onPointerDown={event => { backdropPress.current = onMenuBackdrop(event) }}
      onClick={event => {
        if (backdropPress.current && onMenuBackdrop(event))
          event.currentTarget.close()
        backdropPress.current = false
      }}>
      <div className="panel-heading"><h2 id="mobile-menu-title">전체 메뉴</h2>
        <button type="button" className="icon-button" aria-label="닫기" title="닫기"
          onClick={() => menuDialog.current?.close()}><X size={18} /></button>
      </div>
      <nav className="mobile-menu-groups" aria-label="전체 메뉴">
        {mobileMenuGroups({ signedIn: !!screenUser, admin: !!member?.admin, live: isApi, extra: !isApi ? [{ ...trends, to: href(trends.id) }] : [] }).map(group =>
          <section key={group.label}><h3>{group.label}</h3>
            <ul>{group.items.map(({ label, to, icon: Icon }) => <li key={to}>
              <a href={to} aria-current={to === href(tab) ? 'page' : undefined} onClick={() => {
                closeMobileMenuForNavigation()
                const page = pageOfPath(to.split('?')[0])
                if (page) track('navigation_click', { tab_name: pageKind(page).tab_name })
              }}><span className="mobile-menu-icon"><Icon size={22} strokeWidth={1.75} aria-hidden="true" /></span><span>{label}</span></a>
            </li>)}</ul>
          </section>)}
      </nav>
    </dialog>
  </div></WatchContext.Provider></DisplayCurrencyProvider>
}

function SettingSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Record<T, string>; onChange: (value: T) => void
}) {
  return <label className="setting"><strong>{label}</strong>
    <span className="select-wrap"><select value={value} onChange={event => onChange(event.target.value as T)}>
      {(Object.keys(options) as T[]).map(key => <option key={key} value={key}>{options[key]}</option>)}
    </select><ChevronDown aria-hidden="true" size={16} /></span>
  </label>
}
