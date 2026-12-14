import { track } from '../services/analytics'
import { navigate } from '../services/routes'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SparklineSvg } from './watch/Sparkline'
import { ChevronDown, ChevronRight, NotebookPen, Search, SlidersHorizontal, Star } from 'lucide-react'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { favoriteKey } from '../services/watchlist'
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import { stockHref } from '../services/marketListings'
import { registeredObservation, type Observation } from '../services/watchlistMetadata'
import { loadCompanyProfiles, type CompanyProfile } from '../services/companyProfiles'
import { toast } from 'sonner'
import { loadCompanyComments, type CompanyComment } from '../services/companyComments'
import { ksicDivision } from '../services/ksic'
import { cachedName, pendingNameLabel, useSymbolNames } from '../services/symbolNames'
import { categorize, categoryNames, PENDING } from '../services/autoCategory'
import { loadIndustries, type Industry } from '../services/industries'
import { defaultView, groupByNames, viewAvailable, watchViews, type WatchView } from '../services/watchlistViews'
import { guestPreferences } from '../storage/guestStorage'
import { useWorkspace } from '../storage/useWorkspace'
import { liveLabel } from '../services/liveQuotes'
import { useConfirm } from './ui/ConfirmDialog'
import { groupStats, setNote, type GroupStats } from '../storage/workspaceModel'

type Sort = 'custom' | 'change-desc' | 'change-asc' | 'turnover' | 'name'
type Props = {
  selected: MarketSymbol[]; onToggle: (item: MarketSymbol) => void; blocked?: boolean
  observations: Map<string, Observation>; live?: boolean; owner?: boolean; userId?: string; ready: boolean
  technical?: (item: MarketSymbol) => ReactNode
}
const dateTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const liveSession = { premarket: '프리마켓', regular: '장중', afterhours: '애프터마켓' } as const
const viewKey = 'finance.watchlist-view'
const viewNames: Record<WatchView, string> = { all: '전체', theme: '테마별', category: '대표 업종', official: '공식 업종' }
const etTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const direction = (value: number | null | undefined) => value === null || value === undefined ? undefined : value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

export function WatchlistWorkspace({ selected, onToggle, blocked, observations, live, owner, userId, ready, technical }: Props) {
  useSymbolNames()
  const [confirm, confirmDialog] = useConfirm()
  const watchedKeys = useMemo(() => selected.map(favoriteKey), [selected])
  const { workspace, update, saveFailed } = useWorkspace(userId, watchedKeys, ready)
  const listingOf = useMemo(() => new Map(selected.map(item => [favoriteKey(item), item])), [selected])
  const [focus, setFocus] = useState<string>('all')
  const [filter, setFilter] = useState('')
  const [region, setRegion] = useState<'all' | 'KR' | 'US'>('all')
  const [move, setMove] = useState<'all' | 'up' | 'down'>('all')
  const [sort, setSort] = useState<Sort>('custom')
  const [open, setOpen] = useState<string>()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [profiles, setProfiles] = useState(new Map<string, CompanyProfile>())
  const [profileState, setProfileState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [comments, setComments] = useState(new Map<string, CompanyComment>())
  const [commentState, setCommentState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [commentsFor, setCommentsFor] = useState<string>()
  // Search and filters start folded so the list is the first thing on screen.
  const [panel, setPanel] = useState({ search: false, filters: false })
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [savedView, setSavedView] = useState<unknown>(() => guestPreferences.load(viewKey))
  const [industries, setIndustries] = useState(new Map<string, Industry>())
  const [industriesFor, setIndustriesFor] = useState<string>()

  // Official industry codes, for every member. A failed read leaves those names unclassified.
  const industryKeys = watchedKeys.slice().sort().join(',')
  useEffect(() => {
    if (!live || !industryKeys) return
    let active = true
    void loadIndustries(industryKeys.split(',').map(key => listingOf.get(key)).filter((item): item is MarketSymbol => !!item))
      .then(map => { if (active) { setIndustries(map); setIndustriesFor(industryKeys) } },
        () => { if (active) setIndustriesFor(industryKeys) })
    return () => { active = false }
    // listingOf follows industryKeys
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [industryKeys, live])

  // Stored one-line business summaries are read once per symbol set (owner only). Opening the screen never writes one.
  const commentKeys = watchedKeys.slice().sort().join(',')
  useEffect(() => {
    if (!live || !owner || !commentKeys) return
    let active = true
    const listings = commentKeys.split(',').map(key => listingOf.get(key)).filter((item): item is MarketSymbol => !!item)
    const batches = [] as MarketSymbol[][]
    for (let start = 0; start < listings.length; start += 100) batches.push(listings.slice(start, start + 100))
    setCommentState('loading')
    void Promise.all(batches.map(loadCompanyComments)).then(maps => {
      if (!active) return
      setComments(new Map(maps.flatMap(map => [...map])))
      setCommentState('idle')
      setCommentsFor(commentKeys)
    }, () => { if (active) { setCommentState('error'); setCommentsFor(commentKeys) } })
    return () => { active = false }
    // listingOf follows commentKeys
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentKeys, live, owner])
  // Profiles are fetched once per KR symbol set (owner only; cached DART data, no live DART call).
  const krSymbols = selected.filter(item => item.market === 'KR').map(item => item.symbol).sort().join(',')
  useEffect(() => {
    if (!live || !owner || !krSymbols) return
    let active = true
    const symbols = krSymbols.split(',')
    setProfileState('loading')
    const batches = [] as string[][]
    for (let start = 0; start < symbols.length; start += 50) batches.push(symbols.slice(start, start + 50))
    void Promise.all(batches.map(loadCompanyProfiles)).then(maps => {
      if (!active) return
      setProfiles(new Map(maps.flatMap(map => [...map])))
      setProfileState('idle')
    }, () => { if (active) setProfileState('error') })
    return () => { active = false }
  }, [krSymbols, live, owner])

  const quoteOf = (key: string) => { const item = listingOf.get(key); return item ? observations.get(marketSymbolKey(item))?.quote : undefined }
  const nameOf = (key: string) => {
    const item = listingOf.get(key)
    if (!item) return key.split(':')[1]
    return observations.get(marketSymbolKey(item))?.name ?? registeredObservation(item).name ?? profiles.get(item.symbol)?.companyName
      ?? cachedName(item) ?? pendingNameLabel(item.symbol)
  }
  const words = filter.trim().toLocaleLowerCase('ko-KR').split(/\s+/).filter(Boolean)
  const matches = (key: string) => {
    const item = listingOf.get(key)
    if (!item || (region !== 'all' && item.market !== region)) return false
    const change = quoteOf(key)?.changePercent
    if (move !== 'all' && !(typeof change === 'number' && (move === 'up' ? change > 0 : change < 0))) return false
    const comment = comments.get(key)
    const text = [nameOf(key), item.symbol, workspace.notes[key]?.text ?? '', profiles.get(item.symbol)?.summary ?? '', comment?.sector ?? '', comment?.businessSummary ?? '', ...(comment?.themes ?? [])].join(' ').toLocaleLowerCase('ko-KR')
    return words.every(word => text.includes(word))
  }
  const ordered = (keys: string[]) => {
    const value = (key: string) => quoteOf(key)
    const sorted = [...keys]
    if (sort === 'name') sorted.sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ko-KR'))
    // Missing values always go last, whatever the direction.
    const by = (pick: (key: string) => number | null | undefined, sign: 1 | -1) => sorted.sort((a, b) => {
      const x = pick(a), y = pick(b)
      return x == null ? (y == null ? 0 : 1) : y == null ? -1 : sign * (y - x)
    })
    if (sort === 'change-desc') by(key => value(key)?.changePercent, 1)
    if (sort === 'change-asc') by(key => value(key)?.changePercent, -1)
    if (sort === 'turnover') by(key => value(key)?.turnover ?? value(key)?.confirmed?.turnover, 1)
    return sorted
  }
  // Automatic categories; nothing is saved, and manual groups kept from earlier versions are left untouched in storage.
  const officialOf = (key: string) => industries.get(key) // both sides use 'US:DELL' keys
  const categoryOf = (key: string) => {
    const item = listingOf.get(key)
    const comment = comments.get(key)
    const official = officialOf(key)
    return categorize({ key, segment: item && observations.get(marketSymbolKey(item))?.segment, kind: comment?.kind, sector: comment?.sector,
      themes: comment?.themes, ksicCode: official?.system === 'KSIC' ? official.code : undefined, sicCode: official?.system === 'SIC' ? official.code : undefined })
  }
  // The official industry name is a separate view, never mixed with the categories above.
  const industryOf = (key: string) => {
    const official = officialOf(key)
    return official?.system === 'KSIC' ? ksicDivision(official.code) : official ? official.name ?? 'SIC ' + official.code : null
  }
  const namesFor: Record<Exclude<WatchView, 'all'>, (key: string) => string[]> = {
    theme: key => categoryOf(key).themes,
    category: key => { const name = categoryOf(key).primary; return name === PENDING ? [] : [name] },
    official: key => { const name = industryOf(key); return name ? [name] : [] },
  }
  const counts = { theme: 0, category: 0, official: 0 }
  for (const key of watchedKeys) for (const name of ['theme', 'category', 'official'] as const) if (namesFor[name](key).length) counts[name]++
  // Until the classification data has answered (or failed), keep the saved choice instead of jumping between views.
  const settled = !live || industriesFor !== undefined && (!owner || commentsFor !== undefined)
  const view = settled ? defaultView(counts, savedView) : watchViews.find(name => name === savedView) ?? 'all'
  const chooseView = (next: WatchView) => { setSavedView(next); guestPreferences.save(viewKey, next); setFocus('all'); track('filter_change', { feature_name: 'watchlist_group' }) }
  const grouped = view === 'all' ? { groups: [{ name: '전체 관심종목', keys: watchedKeys }], unclassified: 0 } : groupByNames(watchedKeys, namesFor[view])
  const rank = (name: string) => view === 'category' ? (categoryNames as readonly string[]).indexOf(name) : 0
  const sections = [...grouped.groups].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, 'ko-KR'))
    .map(group => ({ id: view + ':' + group.name, name: group.name, keys: group.keys }))
  const unverifiedSummaries = [...comments.values()].some(comment => comment.verification === 'model-knowledge')
  const focused = sections.some(section => section.id === focus) ? focus : 'all'
  const statsFor = (keys: string[]) => groupStats(keys.flatMap(key => {
    const item = listingOf.get(key), quote = quoteOf(key)
    return item ? [{ key, market: item.market, changePercent: quote?.changePercent ?? null, turnover: quote?.turnover ?? null, tradingDate: quote?.tradingDate ?? null }] : []
  }))
  const turnoverFor = (keys: string[], stats: GroupStats) => {
    if (stats.market !== 'KR') return null
    const values = keys.filter(key => listingOf.get(key)?.market === 'KR').map(quoteOf)
      .filter(quote => quote?.tradingDate === stats.tradingDate && quote.turnover != null)
    return values.length ? { amount: values.reduce((sum, quote) => sum + quote!.turnover!, 0), count: values.length } : null
  }

  const toggle = (name: keyof typeof panel) => {
    const next = !panel[name]
    setPanel({ ...panel, [name]: next })
    // Closing a panel also clears what it filtered, so nothing stays hidden without a visible reason.
    if (!next && name === 'search') setFilter('')
    if (!next && name === 'filters') setMove('all')
  }
  const toolButton = (name: keyof typeof panel, label: string, Icon: typeof Search) => <button type="button" className="icon-button" aria-label={label} title={label}
    aria-expanded={panel[name]} onClick={() => toggle(name)}><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></button>
  const header = <div className="ws-toolbar">
    <div className="ws-tools" role="toolbar" aria-label="목록 도구">
      {toolButton('search', '목록 검색', Search)}
      {toolButton('filters', '필터·정렬', SlidersHorizontal)}
    </div>
    <div className="segmented segmented-sm ws-region" role="group" aria-label="시장 필터">
      {([['all', '전체'], ['KR', '국내'], ['US', '해외']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={region === id}
        onClick={() => { setRegion(id); track('filter_change', { feature_name: 'watchlist_filter' }) }}>{label}</button>)}
    </div>
    <div className="segmented segmented-sm ws-views" role="group" aria-label="묶어 보기">
      {watchViews.map(name => <button key={name} type="button" aria-pressed={view === name} disabled={!viewAvailable(name, counts)} onClick={() => chooseView(name)}>{viewNames[name]}</button>)}
    </div>
    {view !== 'all' && sections.length > 1 && <nav className="ws-chips" aria-label="분류 선택">
      <button type="button" aria-pressed={focused === 'all'} onClick={() => setFocus('all')}>모든 그룹 <small>{new Set(sections.flatMap(section => section.keys)).size}</small></button>
      {sections.map(section => <button type="button" key={section.id} aria-pressed={focused === section.id} onClick={() => setFocus(section.id)}>{section.name} <small>{section.keys.length}</small></button>)}
    </nav>}
    {(panel.search || panel.filters) && <div className="ws-filters terminal-filters">
      {panel.search && <label className="ws-search">검색 <input type="search" autoFocus value={filter} maxLength={40} placeholder="종목·코드·사업·메모" onChange={event => setFilter(event.target.value)} /></label>}
      {panel.filters && <>
        <label>등락 <select value={move} onChange={event => { setMove(event.target.value as typeof move); track('filter_change', { feature_name: 'watchlist_filter' }) }}><option value="all">전체</option><option value="up">상승</option><option value="down">하락</option></select></label>
        <label>정렬 <select value={sort} onChange={event => { setSort(event.target.value as Sort); track('filter_change', { feature_name: 'watchlist_sort' }) }}>
          <option value="custom">등록 순</option><option value="change-desc">등락률 높은 순</option><option value="change-asc">등락률 낮은 순</option>
          <option value="turnover">거래대금 순</option><option value="name">종목명</option></select></label>
      </>}
    </div>}
    <p className="heatmap-meta">{view === 'official' ? '국내는 DART 표준산업분류(KSIC) 중분류, 미국은 SEC SIC 분류입니다.'
      : view === 'theme' ? '관련 테마별로 묶으며 한 종목이 여러 테마에 나올 수 있습니다.'
      : view === 'category' ? '공시 업종코드를 먼저 따르는 대표 업종입니다.' : ''}
      {grouped.unclassified > 0 && <> {view === 'theme' ? '테마 없음' : '미분류'} {grouped.unclassified}개는 표시하지 않습니다. <button type="button" className="text-link" onClick={() => chooseView('all')}>전체에서 보기</button></>}
      {unverifiedSummaries && ' 핵심 사업 요약 일부는 공시 원문과 대조하지 않은 요약입니다.'}</p>
    {saveFailed && <p className="heatmap-meta ws-sync" data-state="error" role="alert"><strong>메모를 저장하지 못했습니다.</strong></p>}
  </div>

  const shown = sections.filter(section => focused === 'all' || section.id === focused)
  return <div className="ws">
    {confirmDialog}
    {header}
    <GroupOverview sections={sections} statsFor={statsFor} turnoverFor={turnoverFor} nameOf={nameOf} notes={workspace.notes} onFocus={setFocus} />
    {shown.map(section => {
      const keys = ordered(section.keys.filter(matches))
      const stats = statsFor(section.keys)
      const collapsed = closed.has(section.id) && focused === 'all'
      return <section className="ws-group" key={section.id} aria-label={section.name}>
        <header className="ws-group-head">
          <button type="button" className="icon-button" aria-expanded={!collapsed} aria-label={(collapsed ? '펼치기: ' : '접기: ') + section.name}
            onClick={() => setClosed(current => { const next = new Set(current); if (!next.delete(section.id)) next.add(section.id); return next })}>
            {collapsed ? <ChevronRight size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</button>
          <h3>{section.name} <small>{section.keys.length}개</small></h3>
          <StatsLine stats={stats} nameOf={nameOf} />
        </header>
        {!collapsed && (keys.length ? <table className="data-grid ws-table" aria-label={section.name + ' 관심종목'}>
          <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">현재가</th><th scope="col" className="num-col">등락</th><th scope="col" className="num-col">거래량</th><th scope="col" className="num-col">거래대금</th>
            <th scope="col">핵심 사업</th><th scope="col">메모</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{keys.map(key => {
            const item = listingOf.get(key)!
            const quote = quoteOf(key)
            const profile = item.market === 'KR' ? profiles.get(item.symbol) : undefined
            const note = workspace.notes[key]
            const expanded = open === section.id + key
            const currency = item.market === 'KR' ? 'KRW' : 'USD'
            const price = quote ? (currency === 'USD' ? '$' + financialNumber(quote.price, 2) : financialNumber(quote.price, 0) + '원') : '—'
            const themes = categoryOf(key).themes
            return <Fragment key={key}><tr data-open={expanded || undefined} className="ws-row" onClick={event => {
              // The whole card opens the stock; its own controls and links keep their action.
              if ((event.target as HTMLElement).closest('a,button,select,input,textarea,label') || window.getSelection()?.toString()) return
              navigate(stockHref(item))
            }}>
              <th scope="row"><a href={stockHref(item)} className="ws-name">{nameOf(key)}</a>
                <small>{item.symbol} · {observations.get(marketSymbolKey(item))?.segment ?? (item.market === 'KR' ? '국내' : '미국')}{themes.length > 0 && ` · 테마 ${themes.join(', ')}`}</small>
                {(() => { const recent = observations.get(marketSymbolKey(item))?.recent
                  return recent && <SparklineSvg values={recent.closes} from={recent.from} to={recent.to} /> })()}</th>
              <td data-label="현재가" className="num-col">{price}{quote && (() => {
                const live = observations.get(marketSymbolKey(item))?.live
                return <><small>{quote.live ? <><time dateTime={quote.live.observedAt}>{liveLabel(quote.live.observedAt)}</time>{quote.changePercent === null && ' · 등락 기준 미확인'}</>
                  : <><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가{quote.delayed && <b> · 공급 지연</b>}</>}</small>
                  {live && !quote.live && <small className="ws-live" data-live="true">{liveSession[live.session]} <time dateTime={live.observedAt}>{etTime(live.observedAt)}</time> ET ${financialNumber(live.price, 2)} ({financialPercent(live.changePercent, true)})</small>}</>
              })()}
</td>
              <td data-label="등락" className={'num-col ' + (direction(quote?.changePercent) ?? '')} data-market={item.market}>
                {quote?.changePercent != null ? <><span className="sr-only">{quote.changePercent > 0 ? '상승 ' : quote.changePercent < 0 ? '하락 ' : '보합 '}</span>{financialPercent(quote.changePercent, true)}</> : '—'}
                {quote?.change != null && <small>{financialNumber(quote.change, item.market === 'US' ? 2 : 0, true)}</small>}</td>
              <td data-label="거래량" data-empty={(quote?.volume ?? quote?.confirmed?.volume) == null || undefined} className="num-col">{(quote?.volume ?? quote?.confirmed?.volume) != null
                ? <>{financialNumber((quote!.volume ?? quote!.confirmed!.volume)!, 0)}{quote!.live && <small>{quote!.confirmed!.tradingDate.slice(5)}</small>}</> : <span className="muted" aria-label="자료 없음">—</span>}</td>
              <td data-label="거래대금" data-empty={(quote?.turnover ?? quote?.confirmed?.turnover) == null || undefined} className="num-col">{(quote?.turnover ?? quote?.confirmed?.turnover) != null
                ? <>{financialNumber(Math.round((quote!.turnover ?? quote!.confirmed!.turnover)! / 1e8), 0)}억원{quote!.live && <small>{quote!.confirmed!.tradingDate.slice(5)}</small>}</> : <span className="muted" aria-label="자료 없음">—</span>}</td>
              <td data-label="핵심 사업" data-empty={!owner || undefined} className="ws-summary">{!owner ? <small>—</small>
                : <BusinessLine comment={comments.get(key)} profile={profile} loading={commentState === 'loading'} />}</td>
              <td data-label="메모" className="ws-note">{note ? <span title={note.text}>{note.text}</span> : null}</td>
              <td className="ws-row-actions">
                <button type="button" className="icon-button" aria-expanded={expanded} aria-label={nameOf(key) + ' 상세·메모'} onClick={() => setOpen(expanded ? undefined : section.id + key)}><NotebookPen size={15} aria-hidden="true" /></button>
                {/* The whole row is the link; the arrow only says so (the name is the keyboard target). */}
                <ChevronRight className="ws-go" size={18} aria-hidden="true" />
              </td>
            </tr>
            {expanded && <tr className="ws-detail"><td colSpan={8}>
              <div className="ws-detail-grid">
                <section aria-label="기업 정보">
                  <h4>공시 기업 정보</h4>
                  {item.market === 'US' ? <p className="heatmap-meta">미국 종목의 공시 기업 자료는 아직 제공하지 않습니다.</p>
                    : !owner ? <p className="heatmap-meta">이 계정에서는 기업 정보를 제공하지 않습니다.</p>
                    : profileState === 'error' && !profile ? <p className="heatmap-meta">기업 정보를 조회하지 못했습니다. 잠시 후 다시 열어 주세요.</p>
                    : profile?.status === 'available' ? <>
                      {profile.summary ? <p>{profile.summary}</p> : <p className="heatmap-meta">공시 XBRL에 부문별 매출이 없어 사업 분야를 표시하지 않습니다.</p>}
                      {profile.industry && <p className="heatmap-meta">표준산업분류 코드 {profile.industry.code}{profile.industry.group && ` (${profile.industry.group})`} · {profile.industry.source}</p>}
                      <p className="heatmap-meta">출처 {profile.source?.name}{profile.source?.receiptId && <> · 접수번호 <a href={`https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${profile.source.receiptId}`} rel="noopener noreferrer">{profile.source.receiptId}</a></>}
                        {profile.asOf && <> · 기준 <time dateTime={profile.asOf}>{profile.asOf}</time></>}</p>
                    </> : <p className="heatmap-meta">공시 기업 정보가 아직 없습니다. 곧 자동으로 채워집니다.</p>}
                  <p className="heatmap-meta">대표 업종: {categoryOf(key).primary}{officialOf(key) && ` (${officialOf(key)!.system} ${officialOf(key)!.code}${officialOf(key)!.name ? ' ' + officialOf(key)!.name : ''})`}
                    {categoryOf(key).themes.length > 0 && ` · 관련 테마: ${categoryOf(key).themes.join(', ')}`}</p>
                  <p className="heatmap-meta">등록일 {workspace.addedAt[key] ? dateTime(workspace.addedAt[key]) : '기록 없음'}</p>
                  {technical?.(item)}
                  <a className="text-link" href={stockHref(item)}>기업 상세·분석 보기</a>
                  <button type="button" className="button" disabled={blocked} onClick={async () => { if (await confirm(nameOf(key) + '을(를) 관심종목에서 해제할까요? 메모는 남습니다.', { title: '관심종목 해제', confirmLabel: '해제', danger: true })) onToggle(item) }}>
                    <Star size={15} aria-hidden="true" /> 관심종목 해제</button>
                </section>
                <section aria-label="개인 메모">
                  <h4>개인 메모 <small>기업 정보와 별도로 저장됩니다</small></h4>
                  <textarea aria-label={nameOf(key) + ' 개인 메모'} rows={4} maxLength={2000} value={drafts[key] ?? note?.text ?? ''} onChange={event => setDrafts(current => ({ ...current, [key]: event.target.value }))} />
                  <div className="ws-note-actions">
                    <button type="button" className="button" disabled={drafts[key] === undefined || drafts[key] === (note?.text ?? '')}
                      onClick={() => { update((current, now) => setNote(current, key, drafts[key] ?? '', now)); setDrafts(({ [key]: _, ...rest }) => rest) }}>저장</button>
                    {note && <button type="button" className="button" onClick={async () => { if (await confirm('메모를 삭제할까요?', { title: '메모 삭제', confirmLabel: '삭제', danger: true })) { update((current, now) => setNote(current, key, '', now)); setDrafts(({ [key]: _, ...rest }) => rest) } }}>삭제</button>}
                    <small>{note ? '수정 ' + dateTime(note.updatedAt) : '메모 없음'}</small>
                  </div>
                </section>
              </div>
            </td></tr>}
            </Fragment>
          })}</tbody>
        </table> : <p className="state ws-empty">조건에 맞는 종목이 없습니다.</p>)}
      </section>
    })}
  </div>
}

function StatsLine({ stats, nameOf }: { stats: GroupStats[]; nameOf: (key: string) => string }) {
  if (!stats.length) return null
  return <p className="ws-stats">{stats.map(item => <span key={item.market}>
    {item.market === 'KR' ? '국내' : '미국'} {item.tradingDate} · 상승 {item.up} · 하락 {item.down}
    {item.averageChangePercent !== null && <> · 단순 평균 <b className={direction(item.averageChangePercent)} data-market={item.market}>{financialPercent(item.averageChangePercent, true)}</b></>}
    {item.excluded > 0 && <small> · 다른 거래일·미확인 {item.excluded}개 제외</small>}
    {item.topTurnover && <small> · 거래대금 1위 {nameOf(item.topTurnover)}</small>}
  </span>)}</p>
}

// Group-level market flow from confirmed closes. A simple average of the user's own list, never an official sector index.
function GroupOverview({ sections, statsFor, turnoverFor, nameOf, notes, onFocus }: {
  sections: { id: string; name: string; keys: string[] }[]; statsFor: (keys: string[]) => GroupStats[]; nameOf: (key: string) => string
  notes: Record<string, unknown>; onFocus: (id: string) => void
  turnoverFor: (keys: string[], stats: GroupStats) => { amount: number; count: number } | null
}) {
  const rows = sections.flatMap(section => statsFor(section.keys).map(stats => ({ section, stats })))
  if (!rows.length) return null
  return <details className="ws-overview">
    <summary><h3>분류별 시장 흐름 <small>전체 분류 비교 · 관심종목 단순 평균 · KRX/미국 확정 종가 · 공식 업종지수 아님</small></h3></summary>
    <div className="table-scroll"><table className="data-table">
      <thead><tr><th scope="col">분류</th><th scope="col">기준일</th><th scope="col">상승/하락</th><th scope="col">단순 평균</th>
        <th scope="col">거래대금 합계</th><th scope="col">상승률 상위</th><th scope="col">하락률 상위</th><th scope="col">거래대금 상위</th><th scope="col">메모</th></tr></thead>
      <tbody>{rows.map(({ section, stats }) => <tr key={section.id + stats.market}>
        <th scope="row"><button type="button" className="text-link" onClick={() => onFocus(section.id)}>{section.name}</button> <small>{stats.market === 'KR' ? '국내' : '미국'}</small></th>
        <td data-label="기준일">{stats.tradingDate}</td><td data-label="상승 / 하락" className="num">{stats.up} / {stats.down}{stats.excluded > 0 && <small> (제외 {stats.excluded})</small>}</td>
        <td data-label="단순 평균" className={'num ' + direction(stats.averageChangePercent)} data-market={stats.market}>{stats.averageChangePercent === null ? '—' : financialPercent(stats.averageChangePercent, true)}</td>
        <td data-label="거래대금 합계" className="num">{(() => {
          const turnover = turnoverFor(section.keys, stats)
          return turnover ? <>{financialNumber(turnover.amount / 1e8, 0)}억원<small>동일 기준일 확인 {turnover.count}종목</small></> : <small>미제공</small>
        })()}</td>
        <td data-label="상승률 상위">{stats.topGainer && stats.up ? nameOf(stats.topGainer) : '—'}</td><td data-label="하락률 상위">{stats.topLoser && stats.down ? nameOf(stats.topLoser) : '—'}</td>
        <td data-label="거래대금 상위">{stats.topTurnover ? nameOf(stats.topTurnover) : '—'}</td>
        <td data-label="메모" className="num">{section.keys.filter(key => notes[key]).length}개</td>
      </tr>)}</tbody>
    </table></div>
  </details>
}

// One line of business: the disclosure-based summary when there is one, else the stored summary with its checking level.
function BusinessLine({ comment, profile, loading }: { comment?: CompanyComment; profile?: CompanyProfile; loading: boolean }) {
  if (profile?.summary) return <div className="ws-comment"><strong>{profile.summary}</strong><small>DART 공시 기준</small></div>
  if (!comment) return <div className="ws-comment"><small>{loading ? '확인 중' : '사업 요약 없음'}</small></div>
  return <div className="ws-comment">
    <strong>{comment.kind === 'etf' && comment.etf ? `${comment.etf.index} 추종` : comment.businessSummary}</strong>
  </div>
}
