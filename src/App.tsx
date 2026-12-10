import { resolveIndexSnapshot } from './services/indexSnapshot'
import { useMarketEntry, type MarketAssessment } from './services/useMarketEntry'
import { CompactMarketQuote } from './components/CompactMarketQuote'
import { LoadingSkeleton } from "./components/LoadingSkeleton"
import { CommandSearch } from "./components/CommandSearch"
import { IndexCarousel } from "./components/IndexCarousel"
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Activity, ArrowLeftRight, BarChart3, ChevronDown, LayoutDashboard, Menu, MonitorSmartphone, Moon, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings, ShieldCheck, Star, Sun, TrendingUp, UserRound, Wallet, X } from 'lucide-react'
import { apiBacked, dataMode } from './services/financeService'
import { getKrxOverview, getMarketIndices } from './services/apiFinanceService'
import { mockFinanceService } from './mocks/mockFinance'
import type { MemberSession } from './services/membership'
import { MemberAdmin } from './components/MemberAdmin'
import { Dialog } from './components/Dialog'
import { ProviderHealth } from './components/ProviderHealth'
import { KoreaEconomy } from './components/KoreaEconomy'
import { DataStatus } from './components/DataStatus'
import { Economics } from './components/Economics'
import { informationPages, SiteInformation, type InformationPage } from './components/SiteInformation'
import { UsAnalysis } from './components/UsAnalysis'
import { marketListings, parseStockPage, stockHref } from './services/marketListings'
import { StockDetail } from './components/StockDetail'
import { KrxStocks, krxStateLabels } from './components/KrxStocks'
import { KrxBreadth, KrxHeatmap, KrxMovers, krxOverviewReason } from './components/KrxMarketOverview'
import { MarketHeatmap } from './components/MarketHeatmap'
import { TossMarketBoard } from './components/TossMarketBoard'
import { UsMarketPanel } from './components/UsMarketPanel'
import { KrSectorsFlows } from './components/MarketExtras'
import { Watchlist } from './components/Watchlist'
import { Portfolio } from './components/Portfolio'
import { useWatchlist } from './storage/useWatchlist'
import { favoriteKey, isWatchlistSymbol } from './services/watchlist'
import { ActivityNotice, WatchlistStatus } from './components/WatchlistStatus'
import { Change, marketNames } from './components/QuoteDisplay'
import { guestStorage, type SettingsState } from './storage/guestStorage'
import { applyDocumentPreferences, themeCycle, themeLabels, useResolvedTheme } from './services/theme'
import { type EquityMarket } from './types/marketSymbol'
import { financialNumber, financialPercent } from './services/financialNumbers'
import type { FinanceSnapshot, KrxOverview, MarketIndex } from './types/finance'

const FxDashboard = lazy(() => import('./components/FxDashboard'))
const HistoryChart = lazy(() => import('./components/HistoryChart'))
const KrIndexHistory = lazy(() => import('./components/KrIndexHistory'))
const isApi = apiBacked
const sampleMode = import.meta.env.VITE_DATA_MODE === 'sample' // literal so production builds drop the banner

const tabs = [
  { id: 'overview', label: '시장 개요', icon: LayoutDashboard },
  { id: 'market', label: '시장', icon: BarChart3 },
  { id: 'economy', label: '경제지표', icon: ArrowLeftRight },
  { id: 'watchlist', label: '관심종목', icon: Star },
  { id: 'portfolio', label: '포트폴리오', icon: Wallet },
  { id: 'settings', label: '설정', icon: Settings },
] as const
const memberAdminTab = { id: 'members', label: '회원 승인 관리', icon: ShieldCheck } as const
const providersTab = { id: 'providers', label: '공급자 운영 상태', icon: Activity } as const
const trendKeywords = ['반도체', '미국 금리', '환율', '코스피', '엔비디아', '배당주']
const trends = { id: 'trends', label: '키워드 트렌드', icon: TrendingUp } as const
const mobileTabs = [
  { ...tabs[0], label: '개요' }, tabs[1], { ...tabs[3], label: '관심' },
] as const
const refreshInterval = 30_000
const compactRailQuery = '(min-width: 781px) and (max-width: 1300px)'
const mobileQuery = '(max-width: 780px)'
type Tab = typeof tabs[number]['id']
const marketTabs = [{ id: 'domestic', label: '국내시장' }, { id: 'global', label: '해외시장' }] as const
type MarketPage = typeof marketTabs[number]['id']
type Page = Exclude<Tab, 'market'> | MarketPage | 'members' | 'providers' | 'trends' | 'economy/fx-settings' | `economy/fx/${string}` | InformationPage | `stock/${string}` | `index/${string}`

const marketIndices: readonly { id: string; name: string; market: EquityMarket }[] = [
  { id: 'kospi', name: 'KOSPI', market: 'KR' }, { id: 'kosdaq', name: 'KOSDAQ', market: 'KR' },
  { id: 'dow', name: 'Dow Jones Industrial Average', market: 'US' },
  { id: 'spx', name: 'S&P 500', market: 'US' }, { id: 'nasdaq', name: 'NASDAQ Composite', market: 'US' },
]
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

function MarketIndexValue({ quote, message, market }: { quote?: MarketIndex; message?: string; market: 'KR' | 'US' }) {
  if (message) return <small role="status">{message}</small>
  if (!quote) return <LoadingSkeleton message="지수 시세를 불러오는 중입니다." shape="value" />
  if (quote.status === 'unavailable') return <small>{indexUnavailable[quote.reason]}</small>
  return <>
    <strong>{financialNumber(quote.price)}</strong>
    {quote.change !== null && quote.changePercent !== null
      ? <Change market={market} quote={{ change: quote.change, percent: quote.changePercent }} detailed />
      : <small>{quote.change !== null ? '등락폭 ' + financialNumber(quote.change, 2, true)
        : quote.changePercent !== null ? '등락률 ' + financialPercent(quote.changePercent, true) : '등락 비교 불가'}</small>}
    <small className="quote-basis"><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가</small>
    {(quote.status === 'stale' || (quote.reason && quote.reason !== 'before-collection' && quote.reason !== 'weekend')) && <small className="muted-badge" data-stale={quote.status === 'stale'}>
      {quote.reason === 'provider-error' ? '갱신 실패 · 이전 정상 가격'
        : quote.status === 'stale' && quote.reason === 'rate-limited' ? '공급자 요청 제한 · 이전 정상 가격' : quote.status === 'stale' && quote.reason === 'not-published'
        ? '미공표 · 이전 정상 종가' : quote.reason && quote.reason !== 'weekend' && quote.reason !== 'before-collection' ? indexUnavailable[quote.reason] : '갱신 지연'}
    </small>}
  </>
}
function MarketQuote({ index, quote, message, missing }: {
  index: typeof marketIndices[number]; quote?: MarketIndex; message?: string; missing: boolean
}) {
  return <CompactMarketQuote market={index.market} title={<a className="stock-detail-link" href={'#index/' + index.id}>{index.name}</a>}>
    {missing ? <small>지수 응답 없음</small> : isApi ? <MarketIndexValue quote={quote} message={message} market={index.market} />
      : <small>지수 시세 공급자 미연결</small>}
  </CompactMarketQuote>
}

function hashPage(defaultMarket: SettingsState['market']): Page | undefined {
  const hash = location.hash.slice(1)
  if (hash === 'market') return defaultMarket === 'global' ? 'global' : 'domestic'
  if (hash === 'domestic' || hash === 'global') return hash
  if (hash === 'companies/us') return 'global'
  // The standalone DART search page was removed: old links land on the market overview.
  if (hash === 'companies') {
    history.replaceState(null, '', '#overview')
    return 'overview'
  }
  if (parseStockPage(hash)) return hash as `stock/${string}`
  if (indexPage(hash)) return hash as `index/${string}`
  if (Object.hasOwn(informationPages, hash)) return hash as InformationPage
  if (/^economy\/fx\/[A-Z]{3}\/[A-Z]{3}$/.test(hash)) return hash as `economy/fx/${string}`
  if (hash === 'members' || hash === 'providers' || hash === 'trends' || hash === 'economy/fx-settings') return hash
  const route = tabs.find(item => item.id === hash)?.id
  return route === 'market' ? undefined : route
}
export function App({ member, signOut, accountBusy, accountError }: {
  member?: MemberSession; signOut?: () => void; accountBusy?: boolean; accountError?: string
} = {}) {
  const [settings, setSettings] = useState(guestStorage.loadSettings)
  const [tab, setTab] = useState<Page>(() => hashPage(settings.market) ?? settings.market)
  const { selected: watchlist, toggle, localError, blocked, pending: pendingFavorites, sync } = useWatchlist(member?.userId)
  const [settingsFailure, setSettingsFailure] = useState(false)
  const [snapshot, setSnapshot] = useState<FinanceSnapshot>()
  const [revision, setRevision] = useState(0)
  const [request, setRequest] = useState(0)
  const [fxReady, setFxReady] = useState(false)
  const [ecosReady, setEcosReady] = useState(false)
  const [fredReady, setFredReady] = useState(false)
  const [compactRail, setCompactRail] = useState(() => matchMedia(compactRailQuery).matches)
  const [railOverride, setRailOverride] = useState<boolean>()
  const [menuOpen, setMenuOpen] = useState(false)
  const collapsed = railOverride ?? compactRail
  const [refreshUntil, setRefreshUntil] = useState(0)
  const [refreshingPage, setRefreshingPage] = useState<Page>()
  const refreshLock = useRef(0)
  const refreshWork = useRef<{ page: Page; keys: Set<string>; failed: boolean } | null>(null)
  const [notice, setNotice] = useState<{ message: string; failed?: boolean }>()
  const clearNotice = useCallback(() => setNotice(undefined), [])
  const onRefreshResult = useCallback((key: string, failed: boolean) => {
    const current = refreshWork.current
    if (!current?.keys.delete(key)) return
    current.failed ||= failed
    if (current.keys.size) return
    refreshWork.current = null
    setRefreshingPage(undefined)
    setNotice({ message: current.failed ? '일부 데이터를 갱신하지 못했습니다.' : '데이터를 갱신했습니다.', failed: current.failed })
  }, [])
  const menuDialog = useRef<HTMLDialogElement>(null)
  const menuScroll = useRef<{ top: number; hash: string }>(null)
  const backdropPress = useRef(false)
  const openMobileMenu = () => {
    const dialog = menuDialog.current
    if (!dialog || dialog.open) return
    menuScroll.current = { top: window.scrollY, hash: location.hash }
    document.body.style.setProperty('--mobile-menu-scroll', `-${window.scrollY}px`)
    dialog.showModal()
    setMenuOpen(true)
  }
  const onMobileMenuClose = () => {
    const saved = menuScroll.current
    menuScroll.current = null
    document.body.style.removeProperty('--mobile-menu-scroll')
    if (saved) window.scrollTo({ top: location.hash === saved.hash ? saved.top : 0, behavior: 'instant' })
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
  const showFx = overview || economyPage
  const market = tab === 'domestic' ? 'KR' : tab === 'global' ? 'US' : undefined
  const isMarket = tab === 'overview' || market !== undefined
  const showKrxOverview = isMarket && market !== 'US'
  const indices = useMarketEntry(isApi && (overview || market !== undefined) ? tab : undefined, request,
    getMarketIndices, assessIndices, '시장지수 조회 실패', 'indices', onRefreshResult, resolveIndexSnapshot)
  const krx = useMarketEntry(isApi && showKrxOverview ? tab : undefined, request,
    getKrxOverview, assessKrx, 'KRX 조회 실패', 'krx', onRefreshResult)
  const marketQuotes = indices.entry?.display
  const krxOverview = krx.entry
  const quoteProps = (index: typeof marketIndices[number]) => ({
    index, message: marketQuotes === null ? '지수 응답 없음' : undefined, quote: marketQuotes?.find(quote => quote.id === index.id),
    missing: !!marketQuotes && !marketQuotes.some(quote => quote.id === index.id),
  })
  // Toss data is personal-use: only the owner account (or the fixture-only sample preview) renders or requests it.
  const tossBoard = isApi && (sampleMode || !!member?.admin)
  const section = market ? 'market' : economyPage ? 'economy' : tab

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
  const [visitedFx, setVisitedFx] = useState(showFx)
  const [visitedEconomy, setVisitedEconomy] = useState(economyPage)
  useEffect(() => {
    if (showFx) setVisitedFx(true)
    if (economyPage) setVisitedEconomy(true)
  }, [showFx, economyPage])
  useEffect(() => {
    const change = () => {
      const { market: defaultMarket } = guestStorage.loadSettings()
      setTab(hashPage(defaultMarket) ?? defaultMarket)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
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
      onRefreshResult("demo", false)
    }, () => {
      if (!active) return
      setError(true)
      setPending(false)
      onRefreshResult("demo", true)
    })
    return () => { active = false }
  }, [request])
  const stock = parseStockPage(tab)
  const canRefresh = isApi ? !!stock || overview || showKrxOverview || economyPage : showFx || tab === 'trends'
  const loading = pending || (isApi && (indices.loading || krx.loading || (showFx && !fxReady) || (economyPage && !(ecosReady && fredReady))))
  const refreshing = canRefresh && (loading || refreshingPage === tab)
  const refreshDisabled = !canRefresh || refreshing || !!refreshUntil
  const refresh = () => {
    if (refreshDisabled || Date.now() < refreshLock.current) return
    refreshLock.current = Date.now() + refreshInterval
    setRefreshUntil(refreshLock.current)
    const keys = !isApi ? ['demo'] : [
      ...(overview ? ['indices'] : []), ...(showKrxOverview ? ['krx'] : []),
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
    if (showFx) setEconomyRevision(value => value + 1)
  }

  const current = [...tabs, trends].find(item => item.id === section)
  const index = indexPage(tab)
  const detailMarket = stock?.market ?? index?.market
  const navSection = detailMarket ? 'market' : section
  const previousHash = useRef('#overview')
  useEffect(() => { if (!Object.hasOwn(informationPages, tab)) previousHash.current = location.hash || '#overview' }, [tab])
  const closeInformation = () => { if (Object.hasOwn(informationPages, location.hash.slice(1))) location.hash = previousHash.current }
  const information = Object.hasOwn(informationPages, tab) ? tab as InformationPage : undefined
  const pageLabel = tab === 'members' ? '회원 승인 관리' : tab === 'providers' ? '공급자 운영 상태' : index?.name ?? current?.label ?? (information && informationPages[information])
  const fx = snapshot?.quotes.find(quote => quote.kind === 'fx')
  const watchlistProps = { selected: watchlist, onToggle: toggle, blocked, pending: pendingFavorites, loading: sync?.status === 'loading' || sync?.failure === 'load', live: isApi }
  const navigationLinks = (
    items: readonly (typeof tabs[number] | typeof trends | typeof memberAdminTab | typeof providersTab | typeof mobileTabs[number])[],
    beforeNavigate?: () => void,
  ) =>
    items.map(({ id, label, icon: Icon }) => <a key={id} href={'#' + id} title={label} aria-label={label}
      aria-current={id === navSection ? (id === section ? 'page' : 'location') : undefined}
      onClick={event => {
        beforeNavigate?.()
        if (id === 'market' && market && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault()
          window.scrollTo(0, 0)
        } else if (id === tab) window.scrollTo(0, 0)
      }}>
      <Icon className="navigation-icon" size={19} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
    </a>)
  const themeLabel = `테마: ${themeLabels[settings.theme]} · ${themeLabels[themeCycle[settings.theme]]}(으)로 전환`
  const ThemeIcon = settings.theme === 'system' ? MonitorSmartphone : settings.theme === 'dark' ? Moon : Sun
  const refreshLabel = refreshing ? '데이터 새로고침 진행 중'
    : canRefresh && refreshUntil ? '데이터 새로고침 제한 시간 대기 중'
      : refreshDisabled ? '새로고침할 데이터 없음' : '데이터 새로고침'
  const RailIcon = collapsed ? PanelLeftOpen : PanelLeftClose

  return <div className={collapsed ? 'app rail-collapsed' : 'app'}>
    {notice && <ActivityNotice key={notice.message} {...notice} onClose={clearNotice} />}
    <a className="skip-link" href="#main-content" onClick={event => {
      event.preventDefault()
      document.getElementById('main-content')?.focus()
    }}>본문으로 이동</a>
    <header className="topbar">
      <a className="brand" href="#overview" aria-label={isApi ? "Finance Dashboard" : "Finance Dashboard (DEMO 모드)"}>
        <img className="brand-icon" src={import.meta.env.BASE_URL + 'favicon.svg?v=19k'} alt="" width={30} height={30} />
        <span className="brand-copy">
          <span className="brand-name">Finance Dashboard</span>
          {!isApi && <small className="brand-demo">DEMO 모드</small>}
          {sampleMode && <small className="brand-demo">SAMPLE 데이터</small>}
        </span>
      </a>
      <nav className="breadcrumb" aria-label="현재 위치">{stock ? <>
        <a href={stock.market === 'KR' ? '#domestic' : '#global'}>{stock.market === 'KR' ? '국내시장' : '해외시장'}</a>
        <span aria-hidden="true">/</span><strong aria-current="page">{stock.symbol}</strong></>
        : <><a href="#overview">워크스페이스</a> <span aria-hidden="true">/</span> <strong aria-current="page">{pageLabel}</strong></>}</nav>
      <div className="top-actions">
        <CommandSearch entries={[
          ...[...tabs, ...(!isApi || tab === 'trends' ? [trends] : []), ...(member?.admin ? [memberAdminTab, providersTab] : [])]
            .map(item => ({ label: item.label, href: '#' + item.id, detail: '메뉴' })),
          ...marketTabs.map(({ id, label }) => ({ label, href: '#' + id, detail: '시장' })),
          ...marketIndices.map(item => ({ label: item.name, href: '#index/' + item.id, detail: marketNames[item.market] + ' 지수', keywords: item.id })),
          ...marketListings.map(({ listing, name }) => ({ label: name, href: stockHref(listing), detail: listing.symbol + ' · ' + marketNames[listing.market], keywords: listing.symbol })),
          ...watchlist.filter(listing => !marketListings.some(entry => favoriteKey(entry.listing) === favoriteKey(listing)))
            .map(listing => ({ label: listing.symbol, href: stockHref(listing), detail: marketNames[listing.market] + ' 관심종목', keywords: listing.symbol })),
        ]} />
        {!stock && <button className="icon-button" onClick={refresh} disabled={refreshDisabled}
          aria-label={refreshLabel} title={refreshLabel}><RefreshCw className={refreshing ? "refresh-spin" : undefined} size={17} /></button>}
        <button className="icon-button" aria-label={themeLabel} title={themeLabel}
          onClick={() => setSettings(previous => ({ ...previous, theme: themeCycle[previous.theme] }))}>
          <ThemeIcon size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <a className="icon-button" href="#settings" aria-label={member ? '승인 회원 계정 및 설정' : '설정'}
          title={member ? '승인 회원 계정 및 설정' : '설정'}>
          {member ? <UserRound size={18} aria-hidden="true" /> : <Settings size={18} aria-hidden="true" />}
        </a>
      </div>
    </header>
    <aside className="sidebar">
      <button className="rail-toggle" type="button" aria-expanded={!collapsed} aria-controls="desktop-navigation"
        aria-label={collapsed ? '메뉴 펼치기' : '메뉴 접기'} title={collapsed ? '메뉴 펼치기' : '메뉴 접기'}
        onClick={() => setRailOverride(!collapsed)}><RailIcon size={18} aria-hidden="true" />
        <span>{collapsed ? '메뉴 펼치기' : '메뉴 접기'}</span></button>
      <nav className="side-navigation" id="desktop-navigation" aria-label="주 메뉴">{navigationLinks(tabs)}</nav>
      {member?.admin && <nav className="side-navigation admin-group" aria-label="관리자 메뉴"><small className="nav-group-label">관리자</small>{navigationLinks([memberAdminTab, providersTab])}</nav>}
      {(!isApi || tab === 'trends') && <nav className="side-navigation" aria-label="추가 메뉴">{navigationLinks([trends])}</nav>}
    </aside>
    <div className="workspace">
      <main id="main-content" ref={mainContent} className={overview ? 'market-overview' : market ? 'market-explorer'
        : economyPage ? 'economy-workspace' : tab === 'settings' ? 'settings-workspace' : undefined} tabIndex={-1}>
        {sampleMode && <p className="sample-banner" role="note">샘플 데이터 미리보기 — 화면 확인용 가상 데이터이며 실제 시세·공시·재무가 아닙니다.</p>}
        {!stock && <div className="page-heading"><h1>{pageLabel}</h1></div>}
        {market && <nav className="periods market-switch" aria-label="시장 구분">
          {marketTabs.map(({ id, label }) => <a key={id} href={'#' + id}
            aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
        </nav>}
        {sync && !information && <WatchlistStatus sync={sync} email={member?.email} compact={!!stock} />}
        {information ? <Dialog title={informationPages[information]} onClose={closeInformation}>
          <SiteInformation page={information} />
          {information === 'sources' && <section className="provider-status-panel" aria-label="공급자별 데이터 상태">
            <DataStatus api={isApi} indices={marketQuotes} indexCheck={indices.check} krx={krxOverview?.display} krxCheck={krx.check} />
          </section>}
        </Dialog>
        : stock ?
          <StockDetail userId={member?.userId} revision={request} onRefreshResult={onRefreshResult} refreshing={refreshing} refreshLabel={refreshLabel} onRefresh={refresh} refreshDisabled={refreshDisabled} favoriteDisabled={blocked || !!member && !isWatchlistSymbol(stock)} listing={stock} saved={watchlist.some(item => favoriteKey(item) === favoriteKey(stock))}
            onToggle={() => toggle(stock)} fundamentalAccess={member?.admin ? 'admin' : member ? 'member' : 'guest'} usQuote={isApi && stock.market === 'US'} liveQuote={isApi && stock.market === 'KR' && stock.exchange === 'XKRX'} />
          : index ? <section className="panel stock-detail" aria-label="지수 상세">
            <div className="section-heading"><h2>지수 추이</h2>
              <a href={index.market === 'KR' ? '#domestic' : '#global'}>시장으로 돌아가기</a>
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
        {!overview && error && (!isApi || !economyPage) && <div className="panel state"><p role="alert">{isApi ? 'API 데이터를 불러오지 못했습니다.' : '데이터 갱신에 실패했습니다.'}</p><button className="button" onClick={refresh} disabled={!!refreshUntil}>다시 시도</button></div>}
        <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}>
        {overview && <section className="market-index-section" aria-label="핵심 시장지수">
            <div className="section-heading"><h2>핵심 시장지수</h2></div>
            {indices.entry?.lastCheck.message && <p className="heatmap-meta" role="status">{indices.entry.lastCheck.message}</p>}
            <IndexCarousel slides={marketIndices.map(index => ({
              label: index.name, content: <MarketQuote {...quoteProps(index)} />,
            }))} />
            {!!marketQuotes?.some(quote => quote.status !== 'unavailable') && <details className="heatmap-meta">
              <summary>지수 데이터 기준</summary>
              <ul>{marketQuotes.map(quote => quote.status !== 'unavailable' && <li key={quote.id}>
                {quote.name} · <time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가 · {quote.source}
              </li>)}</ul>
            </details>}
          </section>}
        {overview && !isApi && <section aria-label="환율">
          <div className="section-heading"><h2>환율</h2></div>
          <IndexCarousel label="환율" slides={[{ label: 'USD/KRW', content: <CompactMarketQuote market="FX" title="USD/KRW · DEMO">
            {fx ? <><strong>{financialNumber(fx.price)}</strong><Change quote={fx} detailed />
              {fx.delayed && <small>갱신 지연</small>}</> : <small>환율 데이터가 없습니다.</small>}
          </CompactMarketQuote> }]} />
        </section>}
        {(showFx || visitedFx) && isApi && <div hidden={!showFx}>
          <Suspense fallback={<LoadingSkeleton message="환율을 준비하는 중입니다." shape="chart" />}>
            <FxDashboard revision={economyRevision} detailed={economyPage} requestedPair={fxPair} onRefreshReady={setFxReady} onRefreshResult={onRefreshResult} showSettings={tab === 'economy/fx-settings'} />
          </Suspense>
        </div>}
        {showKrxOverview && krxOverview?.lastValid && krxOverview.lastCheck.message && <p className="heatmap-meta" role="status">{krxOverview.lastCheck.message}</p>}
        {isMarket && <>
          {overview ? <>
            {tossBoard && <div className="overview-session-grid">
              <TossMarketBoard revision={request} closes={marketQuotes ?? []} summary />
              <KrSectorsFlows summary />
            </div>}
            {!isApi && error && <p role="alert">데이터 갱신에 실패했습니다.</p>}
            <div className="overview-market-grid">
              <KrxMovers data={isApi ? krxOverview?.display : null}
                message={isApi ? krxOverview?.lastCheck.message : 'KRX 공급자 미연결'} summary />
              {isApi ? <KrxHeatmap data={krxOverview?.display} message={krxOverview?.lastCheck.message} summary />
                : <MarketHeatmap market="KR" favorites={watchlist} summary />}
            </div>
            {isApi && <KrxBreadth data={krxOverview?.display} />}
          </> : <>
            {market === 'KR' && <>
              {tossBoard && <TossMarketBoard revision={request} closes={marketQuotes ?? []} />}
              {isApi && <KrxBreadth data={krxOverview?.display} />}
              {tossBoard && <KrSectorsFlows />}
              {isApi && <KrxStocks {...watchlistProps} />}
              <KrxMovers data={isApi ? krxOverview?.display : null}
                message={isApi ? krxOverview?.lastCheck.message : 'KRX 공급자 미연결'} />
              {isApi ? <KrxHeatmap data={krxOverview?.display} message={krxOverview?.lastCheck.message} />
                : <MarketHeatmap market="KR" favorites={watchlist} />}
              <Watchlist key={'watchlist:' + tab} {...watchlistProps} market="KR" />
            </>}
            {market === 'US' && <>
              <section className="panel" aria-label="미국 주요 지수"><div className="panel-heading"><h2>미국 주요 지수</h2></div>
                <div className="index-grid">{marketIndices.filter(index => index.market === 'US').map(index => <MarketQuote key={index.id} {...quoteProps(index)} />)}</div></section>
              <UsMarketPanel />
              <Watchlist key={'watchlist:' + tab} {...watchlistProps} market="US" />
              {!isApi && <MarketHeatmap market="US" favorites={watchlist} />}
            </>}
          </>}
        </>}
        {tab === 'portfolio' && <Portfolio live={isApi} storage={member ? 'account' : 'browser'} userId={member?.userId} />}
        {tab === 'watchlist' && <Watchlist {...watchlistProps} standalone storage={member ? 'account' : 'browser'} owner={!!member?.admin} userId={member?.userId} />}
        {tab === 'trends' && isApi && <HistoryChart simulated={false} items={trendKeywords.map(name => ({ id: name, name }))} revision={revision} />}
        {snapshot && tab === 'trends' && <HistoryChart simulated items={snapshot.trendTopics.map(name => ({ id: name, name }))} revision={revision} />}
        </Suspense>
        </>}
        {(economyPage || visitedEconomy || (overview && !isApi)) && (isApi || snapshot) &&
          <div className="economy-stack" hidden={!economyPage && !(overview && !isApi)}>
          {isApi && <KoreaEconomy revision={economyRevision} visible={economyPage} onRefreshReady={setEcosReady} onRefreshResult={onRefreshResult} />}
          <Economics api={isApi && economyPage} demo={snapshot?.indicators} detailed={economyPage} revision={economyRevision} onRefreshReady={setFredReady} onRefreshResult={onRefreshResult} />
        </div>}
        {overview && <Watchlist {...watchlistProps} summary />}
        {tab === 'members' && (member?.admin ? <MemberAdmin userId={member.userId} />
          : <p className="panel state">관리자 전용 화면입니다.</p>)}
        {tab === 'providers' && (member?.admin ? <ProviderHealth />
          : <p className="panel state">관리자 전용 화면입니다.</p>)}
        {tab === 'settings' && <>
          {member && <section className="panel member-panel">
            <h2>회원 계정</h2>
            <p>{member.email} · 승인됨</p>
            <div className="member-actions">
              {member.admin && <a className="button" href="#members">회원 승인 관리</a>}
              <button className="button" disabled={accountBusy} onClick={signOut}>로그아웃</button>
            </div>
            {accountError && <p className="notice" role="alert">{accountError}</p>}
          </section>}
          <section className="panel settings-panel">
            <div className="panel-heading">
              <h2>화면 설정</h2>
              {settingsFailure && <p className="settings-save" data-state="error" role="status">저장 실패 · 현재 화면에만 적용됨</p>}
            </div>
            <div className="setting"><strong>테마</strong>
              <div className="periods" role="group" aria-label="테마">
                <button aria-pressed={settings.theme === 'system'} onClick={() => setSettings({ ...settings, theme: 'system' })}><MonitorSmartphone size={15} /> 시스템 설정 따르기</button>
                <button aria-pressed={settings.theme === 'dark'} onClick={() => setSettings({ ...settings, theme: 'dark' })}><Moon size={15} /> 다크</button>
                <button aria-pressed={settings.theme === 'light'} onClick={() => setSettings({ ...settings, theme: 'light' })}><Sun size={15} /> 라이트</button>
              </div>
            </div>
            <SettingSelect label="글자 크기" value={settings.fontSize}
              options={{ normal: '기본', large: '크게' }} onChange={fontSize => setSettings(previous => ({ ...previous, fontSize }))} />
            <SettingSelect label="기본 표시 시장" value={settings.market} options={{ overview: '개요', domestic: '국내시장', global: '해외시장' }} onChange={market => setSettings({ ...settings, market })} />
            <SettingSelect label="상승·하락 색상" value={settings.colors} options={{ red: '한국형 · 상승 빨강 · 하락 파랑', green: '글로벌 · 상승 초록 · 하락 빨강' }} onChange={colors => setSettings({ ...settings, colors })} />
            {isApi && <div className="setting"><strong>환율 설정</strong><a href="#economy/fx-settings" className="button">환율 설정 열기</a></div>}
          </section>
        </>}
      </main>
      <footer className="app-footer">
        <div className="footer-top">
          <strong>Finance Dashboard</strong>
          <nav className="footer-links" aria-label="서비스 정보">
            {Object.entries(informationPages).map(([id, label]) =>
              <a key={id} href={'#' + id} aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
          </nav>
        </div>
        <p>금융 데이터는 공급자에 따라 지연될 수 있으며 정확성과 완전성을 보장하지 않습니다. 투자 참고용 정보이며 투자 권유가 아닙니다.</p>
        <p>데이터 출처: 한국거래소 통계정보(KRX OPEN API), Yahoo Finance, 한국은행 ECOS, FRED, ECB/Frankfurter, OPEN DART <a href="#sources">이용안내</a></p>
        <small>© Finance Dashboard</small>
      </footer>
    </div>
    <nav className="mobile-navigation" aria-label="모바일 주 메뉴">
      {navigationLinks(mobileTabs)}
      <button type="button" aria-haspopup="dialog" aria-controls="mobile-menu" aria-expanded={menuOpen}
        className={mobileTabs.some(item => item.id === navSection) ? undefined : 'mobile-menu-active'}
        onClick={openMobileMenu}><Menu className="navigation-icon" size={19} aria-hidden="true" /><span>전체</span></button>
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
      <nav className="side-navigation" aria-label="전체 메뉴">{navigationLinks(
        [...tabs, ...(!isApi ? [trends] : [])]
          .filter(item => !mobileTabs.some(mobileTab => mobileTab.id === item.id)),
        closeMobileMenuForNavigation,
      )}</nav>
      {member?.admin && <nav className="side-navigation admin-group" aria-label="모바일 관리자 메뉴"><small className="nav-group-label">관리자</small>
        {navigationLinks([memberAdminTab, providersTab], closeMobileMenuForNavigation)}</nav>}
    </dialog>
  </div>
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
