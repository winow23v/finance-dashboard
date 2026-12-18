import { DisplayPrice } from './DisplayCurrency'
import { track } from '../services/analytics'
import { navigate } from '../services/routes'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { SparklineSvg } from './watch/Sparkline'
import { ChevronDown, ChevronRight, Info, Search, SlidersHorizontal, Star } from 'lucide-react'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { favoriteKey } from '../services/watchlist'
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import { stockHref } from '../services/marketListings'
import { registeredObservation, type Observation } from '../services/watchlistMetadata'
import { loadCompanyProfiles, type CompanyProfile } from '../services/companyProfiles'
import { loadCompanyComments, type CompanyComment } from '../services/companyComments'
import { ksicDivision } from '../services/ksic'
import { cachedName, ownerName, pendingNameLabel, useSymbolNames } from '../services/symbolNames'
import { categorize, categoryNames, PENDING } from '../services/autoCategory'
import { loadIndustries, type Industry } from '../services/industries'
import { groupByNames } from '../services/watchlistViews'
import { useWorkspace } from '../storage/useWorkspace'
import { liveLabel } from '../services/liveQuotes'
import { useConfirm } from './ui/ConfirmDialog'
import { groupStats, type GroupStats } from '../storage/workspaceModel'

type Sort = 'custom' | 'change-desc' | 'change-asc' | 'turnover' | 'name'
type Props = {
  selected: MarketSymbol[]; onToggle: (item: MarketSymbol) => void; blocked?: boolean
  observations: Map<string, Observation>; live?: boolean; owner?: boolean; userId?: string; ready: boolean
  technical?: (item: MarketSymbol) => ReactNode
}
const dateTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const liveSession = { premarket: '프리마켓', regular: '장중', afterhours: '애프터마켓' } as const
const etTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const direction = (value: number | null | undefined) => value === null || value === undefined ? undefined : value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

export function WatchlistWorkspace({ selected, onToggle, blocked, observations, live, owner, userId, ready, technical }: Props) {
  useSymbolNames()
  const [confirm, confirmDialog] = useConfirm()
  const watchedKeys = useMemo(() => selected.map(favoriteKey), [selected])
  const { workspace, saveFailed } = useWorkspace(userId, watchedKeys, ready)
  const listingOf = useMemo(() => new Map(selected.map(item => [favoriteKey(item), item])), [selected])
  // An optional filter such as theme + name; a stock is listed once however many themes it has.
  const [kind, setKind] = useState('all')
  const [filter, setFilter] = useState('')
  const [region, setRegion] = useState<'all' | 'KR' | 'US'>('all')
  const [move, setMove] = useState<'all' | 'up' | 'down'>('all')
  const [sort, setSort] = useState<Sort>('custom')
  const [open, setOpen] = useState<string>()
  const [profiles, setProfiles] = useState(new Map<string, CompanyProfile>())
  const [profileState, setProfileState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [comments, setComments] = useState(new Map<string, CompanyComment>())
  const [commentState, setCommentState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [commentsFor, setCommentsFor] = useState<string>()
  // Search and filters start folded so the list is the first thing on screen.
  const [panel, setPanel] = useState({ search: false, filters: false })
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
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
    return ownerName(item) ?? observations.get(marketSymbolKey(item))?.name ?? registeredObservation(item).name ?? profiles.get(item.symbol)?.companyName
      ?? cachedName(item) ?? pendingNameLabel(item.symbol)
  }
  const words = filter.trim().toLocaleLowerCase('ko-KR').split(/\s+/).filter(Boolean)
  const matches = (key: string) => {
    const item = listingOf.get(key)
    if (!item || (region !== 'all' && item.market !== region)) return false
    const change = quoteOf(key)?.changePercent
    if (move !== 'all' && !(typeof change === 'number' && (move === 'up' ? change > 0 : change < 0))) return false
    const comment = comments.get(key)
    const text = [nameOf(key), item.symbol, profiles.get(item.symbol)?.summary ?? '', comment?.sector ?? '', comment?.businessSummary ?? '', ...(comment?.themes ?? [])].join(' ').toLocaleLowerCase('ko-KR')
    if (kind !== 'all') {
      const [group, name] = kind.split('|')
      if (!namesFor[group as keyof typeof namesFor](key).includes(name)) return false
    }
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
  const namesFor: Record<'theme' | 'category' | 'official', (key: string) => string[]> = {
    theme: key => categoryOf(key).themes,
    category: key => { const name = categoryOf(key).primary; return name === PENDING ? [] : [name] },
    official: key => { const name = industryOf(key); return name ? [name] : [] },
  }
  const filterGroups = ([['category', '대표 업종'], ['theme', '테마'], ['official', '공식 업종']] as const).map(([id, label]) => ({ id, label,
    names: groupByNames(watchedKeys, namesFor[id]).groups.map(group => group.name).sort((a, b) =>
      (id === 'category' ? (categoryNames as readonly string[]).indexOf(a) - (categoryNames as readonly string[]).indexOf(b) : 0) || a.localeCompare(b, 'ko-KR')) }))
    .filter(group => group.names.length)
  const section = { id: 'all', name: '전체 관심종목', keys: watchedKeys }
  const unverifiedSummaries = [...comments.values()].some(comment => comment.verification === 'model-knowledge')
  const statsFor = (keys: string[]) => groupStats(keys.flatMap(key => {
    const item = listingOf.get(key), quote = quoteOf(key)
    return item ? [{ key, market: item.market, changePercent: quote?.changePercent ?? null, turnover: quote?.turnover ?? null, tradingDate: quote?.tradingDate ?? null }] : []
  }))

  const toggle = (name: keyof typeof panel) => {
    const next = !panel[name]
    setPanel({ ...panel, [name]: next })
    // Closing a panel also clears what it filtered, so nothing stays hidden without a visible reason.
    if (!next && name === 'search') setFilter('')
    if (!next && name === 'filters') { setMove('all'); setKind('all') }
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
    {(panel.search || panel.filters) && <div className="ws-filters terminal-filters">
      {panel.search && <label className="ws-search">검색 <input type="search" autoFocus value={filter} maxLength={40} placeholder="종목·코드·사업" onChange={event => setFilter(event.target.value)} /></label>}
      {panel.filters && <>
        {filterGroups.length > 0 && <label>업종·테마 <select value={kind} onChange={event => { setKind(event.target.value); track('filter_change', { feature_name: 'watchlist_group' }) }}>
          <option value="all">전체</option>
          {filterGroups.map(group => <optgroup key={group.id} label={group.label}>{group.names.map(name => <option key={name} value={group.id + '|' + name}>{name}</option>)}</optgroup>)}
        </select></label>}
        <label>등락 <select value={move} onChange={event => { setMove(event.target.value as typeof move); track('filter_change', { feature_name: 'watchlist_filter' }) }}><option value="all">전체</option><option value="up">상승</option><option value="down">하락</option></select></label>
        <label>정렬 <select value={sort} onChange={event => { setSort(event.target.value as Sort); track('filter_change', { feature_name: 'watchlist_sort' }) }}>
          <option value="custom">등록 순</option><option value="change-desc">등락률 높은 순</option><option value="change-asc">등락률 낮은 순</option>
          <option value="turnover">거래대금 순</option><option value="name">종목명</option></select></label>
      </>}
    </div>}
    {unverifiedSummaries && <p className="heatmap-meta">핵심 사업 요약 일부는 공시 원문과 대조하지 않은 요약입니다.</p>}
    {saveFailed && <p className="heatmap-meta ws-sync" data-state="error" role="alert"><strong>관심종목 설정을 저장하지 못했습니다.</strong></p>}
  </div>

  return <div className="ws">
    {confirmDialog}
    {header}
    {[section].map(section => {
      const keys = ordered(section.keys.filter(matches))
      const stats = statsFor(section.keys)
      const collapsed = closed.has(section.id)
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
            <th scope="col">핵심 사업</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{keys.map(key => {
            const item = listingOf.get(key)!
            const quote = quoteOf(key)
            const profile = item.market === 'KR' ? profiles.get(item.symbol) : undefined
            const expanded = open === section.id + key
            const currency = item.market === 'KR' ? 'KRW' : 'USD'
            const themes = categoryOf(key).themes
            return <Fragment key={key}><tr data-open={expanded || undefined} className="ws-row" onClick={event => {
              // The whole card opens the stock; its own controls and links keep their action.
              if ((event.target as HTMLElement).closest('a,button,select,input,textarea,label') || window.getSelection()?.toString()) return
              navigate(stockHref(item))
            }}>
              <th scope="row"><div className="ws-ident"><div className="ws-ident-text"><a href={stockHref(item)} className="ws-name">{nameOf(key)}</a>
                <small>{item.symbol} · {observations.get(marketSymbolKey(item))?.segment ?? (item.market === 'KR' ? '국내' : '미국')}{themes.length > 0 && ` · 테마 ${themes.join(', ')}`}</small></div>
                {(() => { const recent = observations.get(marketSymbolKey(item))?.recent
                  return recent && <SparklineSvg values={recent.closes} from={recent.from} to={recent.to} /> })()}</div></th>
              <td data-label="현재가" className="num-col"><DisplayPrice value={quote?.price} currency={currency} />{quote && (() => {
                const live = observations.get(marketSymbolKey(item))?.live
                return <><small>{quote.live ? <><time dateTime={quote.live.observedAt}>{liveLabel(quote.live.observedAt)}</time>{quote.changePercent === null && ' · 등락 기준 미확인'}</>
                  : <><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가{quote.delayed && <b> · 공급 지연</b>}</>}</small>
                  {live && !quote.live && <small className="ws-live" data-live="true">{liveSession[live.session]} <time dateTime={live.observedAt}>{etTime(live.observedAt)}</time> ET ${financialNumber(live.price, 2)} ({financialPercent(live.changePercent, true)})</small>}</>
              })()}
</td>
              <td data-label="등락" className={'num-col ' + (direction(quote?.changePercent) ?? '')} data-market={item.market}>
                {quote?.changePercent != null ? <><span className="sr-only">{quote.changePercent > 0 ? '상승 ' : quote.changePercent < 0 ? '하락 ' : '보합 '}</span>{financialPercent(quote.changePercent, true)}</> : '—'}
                {quote?.change != null && <small>{financialNumber(quote.change, item.market === 'US' ? 2 : 0, true)}{item.market === 'KR' && '원'}</small>}</td>
              <td data-label="거래량" data-empty={(quote?.volume ?? quote?.confirmed?.volume) == null || undefined} className="num-col">{(quote?.volume ?? quote?.confirmed?.volume) != null
                ? <>{financialNumber((quote!.volume ?? quote!.confirmed!.volume)!, 0)}{quote!.live && <small>{quote!.confirmed!.tradingDate.slice(5)}</small>}</> : <span className="muted" aria-label="자료 없음">—</span>}</td>
              <td data-label="거래대금" data-empty={(quote?.turnover ?? quote?.confirmed?.turnover) == null || undefined} className="num-col">{(quote?.turnover ?? quote?.confirmed?.turnover) != null
                ? <>{financialNumber(Math.round((quote!.turnover ?? quote!.confirmed!.turnover)! / 1e8), 0)}억원{quote!.live && <small>{quote!.confirmed!.tradingDate.slice(5)}</small>}</> : <span className="muted" aria-label="자료 없음">—</span>}</td>
              <td data-label="핵심 사업" data-empty={!owner || undefined} className="ws-summary">{!owner ? <small>—</small>
                : <BusinessLine comment={comments.get(key)} profile={profile} loading={commentState === 'loading'} />}</td>
              <td className="ws-row-actions">
                <button type="button" className="icon-button" aria-expanded={expanded} aria-label={nameOf(key) + ' 상세 정보'} onClick={() => setOpen(expanded ? undefined : section.id + key)}><Info size={14} strokeWidth={1.75} aria-hidden="true" /></button>
                {/* The whole row is the link; the arrow only says so (the name is the keyboard target). */}
                <ChevronRight className="ws-go" size={18} aria-hidden="true" />
              </td>
            </tr>
            {expanded && <tr className="ws-detail"><td colSpan={7}>
              <section className="ws-detail-info" aria-label="기업 정보">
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
                <div className="ws-detail-actions"><a className="text-link" href={stockHref(item)}>기업 상세·분석 보기</a>
                <button type="button" className="button" disabled={blocked} onClick={async () => { if (await confirm(nameOf(key) + '을(를) 관심종목에서 해제할까요?', { title: '관심종목 해제', confirmLabel: '해제', danger: true })) onToggle(item) }}>
                  <Star size={15} aria-hidden="true" /> 관심종목 해제</button></div>
              </section>
            </td></tr>}
          </Fragment>
          })}</tbody>
        </table> : <div className="state ws-empty"><p>조건에 맞는 종목이 없습니다.</p>{(words.length > 0 || move !== 'all' || kind !== 'all') && <div className="ui-empty-actions"><button className="button" type="button" onClick={() => { setFilter(''); setMove('all'); setKind('all') }}>필터 초기화</button></div>}</div>)}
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

// One line of business: the disclosure-based summary when there is one, else the stored summary with its checking level.
function BusinessLine({ comment, profile, loading }: { comment?: CompanyComment; profile?: CompanyProfile; loading: boolean }) {
  if (profile?.summary) return <div className="ws-comment"><strong>{profile.summary}</strong><small>DART 공시 기준</small></div>
  if (!comment) return <div className="ws-comment"><small>{loading ? '확인 중' : '사업 요약 없음'}</small></div>
  return <div className="ws-comment">
    <strong>{comment.kind === 'etf' && comment.etf ? `${comment.etf.index} 추종` : comment.businessSummary}</strong>
  </div>
}
