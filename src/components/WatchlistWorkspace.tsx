import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Download, FolderPlus, NotebookPen, Pencil, Plus, Star, Trash2, Upload } from 'lucide-react'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { favoriteKey } from '../services/watchlist'
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import { stockHref } from '../services/marketListings'
import { registeredObservation, type Observation } from '../services/watchlistMetadata'
import { loadCompanyProfiles, type CompanyProfile } from '../services/companyProfiles'
import { Dialog } from './Dialog'
import { basisLabel, loadCompanyComments, readCommentRequests, staleComment, writeCommentRequests, type CompanyComment } from '../services/companyComments'
import { cachedName, pendingNameLabel, useSymbolNames } from '../services/symbolNames'
import { getKrxStocks } from '../services/apiFinanceService'
import { sameName, workspacePresets } from '../services/workspacePresets'
import { useWorkspace } from '../storage/useWorkspace'
import type { TossLive } from '../services/useTossOwner'
import { addGroup, addMember, defaultGroupNames, groupsOf, groupStats, moveGroup, moveMember, removeGroup, removeMember, renameGroup, setCollapsed, setNote,
  transferMember, limits, UNASSIGNED, UNASSIGNED_NAME, unassigned, visibleMembers, type GroupStats } from '../storage/workspaceModel'

type Sort = 'custom' | 'change-desc' | 'change-asc' | 'turnover' | 'name'
type Props = {
  selected: MarketSymbol[]; onToggle: (item: MarketSymbol) => void; blocked?: boolean
  observations: Map<string, Observation>; live?: boolean; owner?: boolean; userId?: string; ready: boolean
  openSearch: () => void
  // Called by the parent when its search dialog closes, so a group-scoped add never leaks into later adds.
  registerSearchClose?: (callback: () => void) => void
  toss?: TossLive | null; technical?: (item: MarketSymbol) => ReactNode
}
const dateTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const liveSession = { premarket: '프리마켓', regular: '장중', afterhours: '애프터마켓' } as const
const etTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const direction = (value: number | null | undefined) => value === null || value === undefined ? undefined : value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

export function WatchlistWorkspace({ selected, onToggle, blocked, observations, live, owner, userId, ready, openSearch, registerSearchClose, toss, technical }: Props) {
  useSymbolNames()
  const watchedKeys = useMemo(() => selected.map(favoriteKey), [selected])
  const { workspace, update, replace, saveFailed, newId, setAddTarget } = useWorkspace(userId, watchedKeys, ready)
  const listingOf = useMemo(() => new Map(selected.map(item => [favoriteKey(item), item])), [selected])
  const watched = useMemo(() => new Set(watchedKeys), [watchedKeys])
  const [focus, setFocus] = useState<string>('all')
  const [filter, setFilter] = useState('')
  const [region, setRegion] = useState<'all' | 'KR' | 'US'>('all')
  const [move, setMove] = useState<'all' | 'up' | 'down'>('all')
  const [sort, setSort] = useState<Sort>('custom')
  const [open, setOpen] = useState<string>()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string>()
  const [groupEditor, setGroupEditor] = useState<{ id?: string; name: string }>()
  const [profiles, setProfiles] = useState(new Map<string, CompanyProfile>())
  const [profileState, setProfileState] = useState<'idle' | 'loading' | 'error'>('idle')
  const fileInput = useRef<HTMLInputElement>(null)
  const [comments, setComments] = useState(new Map<string, CompanyComment>())
  const [commentState, setCommentState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [requests, setRequests] = useState(() => readCommentRequests(userId))
  useEffect(() => setRequests(readCommentRequests(userId)), [userId])

  // Stored AI comments are read once per symbol set (owner only). Opening the screen never writes a new comment.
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
    }, () => { if (active) setCommentState('error') })
    return () => { active = false }
    // listingOf follows commentKeys
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentKeys, live, owner])
  const latestFiling = (key: string) => { const item = listingOf.get(key); return item?.market === 'KR' ? profiles.get(item.symbol)?.asOf ?? null : null }
  const requestRefresh = (key: string) => {
    const next = { ...requests }
    if (next[key]) delete next[key]; else next[key] = new Date().toISOString()
    setRequests(next)
    if (!writeCommentRequests(userId, next)) setMessage('갱신 요청을 저장하지 못했습니다.')
  }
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
    const text = [nameOf(key), item.symbol, workspace.notes[key]?.text ?? '', profiles.get(item.symbol)?.summary ?? '', comment?.sector ?? '', comment?.businessSummary ?? '', comment?.aiComment ?? '', ...(comment?.themes ?? [])].join(' ').toLocaleLowerCase('ko-KR')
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
    if (sort === 'turnover') by(key => value(key)?.turnover, 1)
    return sorted
  }
  const sections = [
    ...workspace.groups.map(group => ({ id: group.id, name: group.name, collapsed: group.collapsed, keys: visibleMembers(group, watched), real: true })),
    { id: UNASSIGNED, name: UNASSIGNED_NAME, collapsed: false, keys: unassigned(workspace, watchedKeys), real: false },
  ]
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

  useEffect(() => registerSearchClose?.(() => setAddTarget(null)), [registerSearchClose, setAddTarget])
  const startAdd = (groupId: string) => { setAddTarget(groupId === UNASSIGNED ? null : groupId); openSearch() }
  const createGroup = () => {
    if (workspace.groups.length >= limits.groups) { setMessage(`그룹은 최대 ${limits.groups}개까지 만들 수 있습니다.`); return }
    setGroupEditor({ name: '' })
  }
  const rename = (id: string, name: string) => {
    setGroupEditor({ id, name })
  }
  const remove = (id: string, name: string, count: number) => {
    if (window.confirm(`'${name}' 그룹을 삭제할까요? 종목 ${count}개는 관심종목에 그대로 남고, 다른 그룹이 없으면 미분류로 이동합니다.`))
      update((current, now) => removeGroup(current, id, now))
  }
  const exportFile = () => {
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' })
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'finance-workspace.json' })
    link.click(); URL.revokeObjectURL(link.href)
  }
  const importFile = async (file: File | undefined) => {
    if (!file || file.size > 512 * 1024) { setMessage('가져올 수 없는 파일입니다.'); return }
    let parsed: unknown
    try { parsed = JSON.parse(await file.text()) } catch { setMessage('JSON 형식이 아닙니다.'); return }
    if (!window.confirm('현재 그룹·메모를 파일 내용으로 바꿀까요? 관심종목 목록 자체는 바뀌지 않습니다.')) return
    setMessage(replace(parsed) ? '그룹·메모를 가져왔습니다.' : '형식이 맞지 않아 가져오지 않았습니다.')
  }
  const addPresets = async (groupId: string, groupName: string) => {
    const candidates = (workspacePresets[groupName] ?? []).filter(candidate => !watched.has(favoriteKey(candidate.listing)))
    if (!candidates.length) { setMessage('추가할 예시 종목이 없습니다(이미 등록됨).'); return }
    if (!window.confirm(`${groupName} 예시 ${candidates.map(item => item.name).join(', ')}을(를) 관심종목에 추가할까요? 국내 종목은 KRX 상장 목록과 코드·이름을 확인한 뒤 추가합니다.`)) return
    const verified: typeof candidates = [], skipped: string[] = []
    for (const candidate of candidates) {
      if (candidate.listing.market === 'US') { verified.push(candidate); continue }
      const controller = new AbortController()
      const found = (await Promise.allSettled((['KOSPI', 'KOSDAQ'] as const).map(market => getKrxStocks(market, { symbol: candidate.listing.symbol }, controller.signal))))
        .flatMap(result => result.status === 'fulfilled' ? result.value.items : []).filter(item => item.symbol === candidate.listing.symbol)
      if (found.length === 1 && sameName(found[0].name, candidate.name)) verified.push(candidate)
      else skipped.push(candidate.name)
    }
    setAddTarget(null)
    update((current, now) => verified.reduce((next, item) => addMember(next, groupId, favoriteKey(item.listing), now), current))
    for (const item of verified) onToggle(item.listing)
    setMessage(`예시 ${verified.length}개 추가${skipped.length ? ` · 상장 정보 불일치로 제외: ${skipped.join(', ')}` : ''}`)
  }

  // Chips list only groups that hold symbols, plus 미분류; empty groups are managed from the group dialog.
  const header = <div className="ws-toolbar">
    <nav className="ws-chips" aria-label="그룹 선택">
      <button type="button" aria-pressed={focus === 'all'} onClick={() => setFocus('all')}>전체 <small>{watchedKeys.length}</small></button>
      {sections.filter(section => section.keys.length || !section.real || section.id === focus).map(section =>
        <button type="button" key={section.id} aria-pressed={focus === section.id} onClick={() => setFocus(section.id)}>{section.name} <small>{section.keys.length}</small></button>)}
      <button type="button" className="ws-chip-add" onClick={createGroup}><FolderPlus size={14} aria-hidden="true" /> 그룹 추가</button>
    </nav>
    <div className="ws-filters terminal-filters">
      <label className="ws-search">검색 <input type="search" value={filter} maxLength={40} placeholder="종목·코드·코멘트·메모" onChange={event => setFilter(event.target.value)} /></label>
      <label>시장 <select value={region} onChange={event => setRegion(event.target.value as typeof region)}><option value="all">전체</option><option value="KR">국내</option><option value="US">해외</option></select></label>
      <label>등락 <select value={move} onChange={event => setMove(event.target.value as typeof move)}><option value="all">전체</option><option value="up">상승</option><option value="down">하락</option></select></label>
      <label>정렬 <select value={sort} onChange={event => setSort(event.target.value as Sort)}>
        <option value="custom">내 순서</option><option value="change-desc">등락률 높은 순</option><option value="change-asc">등락률 낮은 순</option>
        <option value="turnover">거래대금 순</option><option value="name">종목명</option></select></label>
      <details className="ws-backup">
        <summary className="button" title="그룹·메모 파일 백업">백업</summary>
        <div>
          <button type="button" className="button" onClick={exportFile}><Download size={15} aria-hidden="true" /> 내보내기</button>
          <button type="button" className="button" onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true" /> 가져오기</button>
        </div>
      </details>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={event => { void importFile(event.target.files?.[0]); event.target.value = '' }} />
    </div>
    <p className="heatmap-meta ws-sync" data-state={saveFailed ? 'error' : 'ok'}>
      {saveFailed ? <strong>그룹·메모를 저장하지 못했습니다.</strong> : <>저장 위치: 이 브라우저{userId ? '(계정별)' : ''}</>}
      {message && <> · <span role="status">{message}</span></>}</p>
  </div>

  // The 전체 view shows only groups with symbols; empty groups stay one click away in the chips.
  const shown = sections.filter(section => focus === 'all' ? section.keys.length > 0 : section.id === focus)
  const emptyGroups = sections.filter(section => section.real && !section.keys.length)
  const templates = defaultGroupNames.filter(name => !workspace.groups.some(group => group.name === name))
  return <div className="ws">
    {groupEditor && <Dialog title={groupEditor.id ? '그룹 이름 변경' : '그룹 추가'} onClose={() => setGroupEditor(undefined)}>
      <form className="ws-group-form" onSubmit={event => {
        event.preventDefault()
        const { id, name } = groupEditor
        if (!name.trim()) return
        update((current, now) => id ? renameGroup(current, id, name, now) : addGroup(current, newId(), name, now))
        setGroupEditor(undefined)
      }}>
        <label>그룹 이름<input autoFocus required maxLength={limits.groupName} value={groupEditor.name}
          onChange={event => setGroupEditor({ ...groupEditor, name: event.target.value })} /></label>
        <small>최대 {limits.groupName}자. 종목은 여러 그룹에 포함할 수 있습니다.</small>
        {!groupEditor.id && templates.length > 0 && <fieldset className="periods ws-templates"><legend>추천 카테고리</legend>
          {templates.map(name => <button type="button" key={name} aria-pressed={groupEditor.name === name}
            onClick={() => setGroupEditor({ ...groupEditor, name })}>{name}</button>)}</fieldset>}
        {!groupEditor.id && emptyGroups.length > 0 && <details className="ws-empty-manage"><summary>빈 그룹 {emptyGroups.length}개 정리</summary>
          <ul>{emptyGroups.map(section => <li key={section.id}>{section.name}
            <button type="button" className="icon-button" aria-label={section.name + ' 삭제'} onClick={() => update((current, now) => removeGroup(current, section.id, now))}><Trash2 size={14} aria-hidden="true" /></button></li>)}</ul></details>}
        <div className="ws-note-actions"><button type="button" className="button" onClick={() => setGroupEditor(undefined)}>취소</button>
          <button type="submit" className="button ws-primary" disabled={!groupEditor.name.trim()}>저장</button></div>
      </form>
    </Dialog>}
    {header}
    <GroupOverview sections={sections.filter(section => section.keys.length)} statsFor={statsFor} turnoverFor={turnoverFor} nameOf={nameOf} notes={workspace.notes} onFocus={setFocus} />
    {shown.map(section => {
      const keys = ordered(section.keys.filter(matches))
      const stats = statsFor(section.keys)
      const collapsed = section.collapsed && focus === 'all'
      const presets = section.real && workspacePresets[section.name]
      return <section className="ws-group" key={section.id} aria-label={section.name}>
        <header className="ws-group-head">
          <button type="button" className="icon-button" aria-expanded={!collapsed} aria-label={(collapsed ? '펼치기: ' : '접기: ') + section.name}
            disabled={!section.real} onClick={() => update((current, now) => setCollapsed(current, section.id, !section.collapsed, now))}>
            {collapsed ? <ChevronRight size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</button>
          <h3>{section.name} <small>{section.keys.length}개</small></h3>
          <StatsLine stats={stats} nameOf={nameOf} />
          <div className="ws-group-actions">
            <button type="button" className="button" disabled={blocked} onClick={() => startAdd(section.id)}><Plus size={15} aria-hidden="true" /> 종목 추가</button>
            {presets && section.keys.length === 0 && <button type="button" className="button" disabled={blocked || !live} onClick={() => void addPresets(section.id, section.name)}>예시 종목</button>}
            {section.real && <>
              <button type="button" className="icon-button" aria-label={section.name + ' 이름 변경'} onClick={() => rename(section.id, section.name)}><Pencil size={15} aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label={section.name + ' 위로'} disabled={workspace.groups[0]?.id === section.id} onClick={() => update((current, now) => moveGroup(current, section.id, -1, now))}><ArrowUp size={15} aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label={section.name + ' 아래로'} disabled={workspace.groups.at(-1)?.id === section.id} onClick={() => update((current, now) => moveGroup(current, section.id, 1, now))}><ArrowDown size={15} aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label={section.name + ' 삭제'} onClick={() => remove(section.id, section.name, section.keys.length)}><Trash2 size={15} aria-hidden="true" /></button>
            </>}
          </div>
        </header>
        {!collapsed && (keys.length ? <table className="data-grid ws-table" aria-label={section.name + ' 관심종목'}>
          <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">현재가</th><th scope="col" className="num-col">등락</th><th scope="col" className="num-col">거래량</th><th scope="col" className="num-col">거래대금</th>
            <th scope="col">핵심 사업 · AI 기업 코멘트</th><th scope="col">메모</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{keys.map(key => {
            const item = listingOf.get(key)!
            const quote = quoteOf(key)
            const profile = item.market === 'KR' ? profiles.get(item.symbol) : undefined
            const note = workspace.notes[key]
            const expanded = open === key
            const currency = item.market === 'KR' ? 'KRW' : 'USD'
            const price = quote ? (currency === 'USD' ? '$' + financialNumber(quote.price, 2) : financialNumber(quote.price, 0) + '원') : '—'
            const order = section.keys.indexOf(key)
            return <Fragment key={key}><tr data-open={expanded || undefined}>
              <th scope="row"><a href={stockHref(item)} className="ws-name">{nameOf(key)}</a>
                <small>{item.symbol} · {observations.get(marketSymbolKey(item))?.segment ?? (item.market === 'KR' ? '국내' : '미국')}</small></th>
              <td data-label="현재가" className="num-col">{price}{quote && (() => {
                const live = observations.get(marketSymbolKey(item))?.live
                return live ? <small className="ws-live" data-live="true">{liveSession[live.session]} <time dateTime={live.observedAt}>{etTime(live.observedAt)}</time> ET</small>
                  : <small><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가</small>
              })()}
                {(() => {
                  // Owner-only integrated trade (KRX+NXT), shown beside the confirmed close and never used in group statistics.
                  const live = toss?.quotes.get(item.symbol)
                  return live?.trade && <small className="ws-live" data-live={live.live ? 'true' : 'false'}>
                    {item.market === 'KR' ? `통합 체결 ${financialNumber(live.trade.price, 0)}원` : `토스 체결 $${financialNumber(live.trade.price, 2)}`}{live.live ? '' : ' · 실시간 아님'}</small>
                })()}</td>
              <td data-label="등락" className={'num-col ' + (direction(quote?.changePercent) ?? '')} data-market={item.market}>
                {quote?.changePercent != null ? <><span className="sr-only">{quote.changePercent > 0 ? '상승 ' : quote.changePercent < 0 ? '하락 ' : '보합 '}</span>{financialPercent(quote.changePercent, true)}</> : '—'}
                {quote?.change != null && <small>{financialNumber(quote.change, item.market === 'US' ? 2 : 0, true)}</small>}</td>
              <td data-label="거래량" className="num-col">{quote?.volume != null ? financialNumber(quote.volume, 0) : <small>{item.market === 'US' ? '미제공' : '—'}</small>}</td>
              <td data-label="거래대금" className="num-col">{quote?.turnover != null ? financialNumber(Math.round(quote.turnover / 1e8), 0) + '억원' : <small>{item.market === 'US' ? '미제공' : '—'}</small>}</td>
              <td data-label="AI 기업 코멘트" className="ws-summary">{!owner ? <small>—</small>
                : <CommentCell comment={comments.get(key)} profile={profile} state={commentState} stale={staleComment(comments.get(key), latestFiling(key))} requested={!!requests[key]} />}</td>
              <td data-label="메모" className="ws-note">{note ? <span title={note.text}>{note.text}</span> : <small>—</small>}</td>
              <td className="ws-row-actions">
                {sort === 'custom' && section.real && <>
                  <button type="button" className="icon-button" aria-label={nameOf(key) + ' 위로'} disabled={order <= 0} onClick={() => update((current, now) => moveMember(current, section.id, key, -1, now))}><ArrowUp size={14} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" aria-label={nameOf(key) + ' 아래로'} disabled={order >= section.keys.length - 1} onClick={() => update((current, now) => moveMember(current, section.id, key, 1, now))}><ArrowDown size={14} aria-hidden="true" /></button>
                </>}
                {workspace.groups.length > 0 && <select className="ws-quick-group" value="" aria-label={nameOf(key) + ' 그룹 지정'} title="그룹 지정"
                  onChange={event => {
                    const to = event.target.value
                    if (!to) return
                    const name = workspace.groups.find(group => group.id === to)?.name
                    update((current, now) => section.real ? transferMember(current, section.id, to, key, now) : addMember(current, to, key, now))
                    setMessage(`${nameOf(key)} → ${name}`)
                  }}>
                  <option value="">{section.real ? '이동' : '그룹'}</option>
                  {workspace.groups.filter(group => !group.members.includes(key)).map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                </select>}
                <button type="button" className="icon-button" aria-expanded={expanded} aria-label={nameOf(key) + ' 상세·메모'} onClick={() => setOpen(expanded ? undefined : key)}><NotebookPen size={15} aria-hidden="true" /></button>
              </td>
            </tr>
            {expanded && <tr className="ws-detail"><td colSpan={8}>
              <div className="ws-detail-grid">
                <section aria-label="AI 기업 코멘트">
                  <h4>AI 기업 코멘트</h4>
                  {!owner ? <p className="heatmap-meta">이 계정에서는 코멘트를 제공하지 않습니다.</p>
                    : <CommentDetail comment={comments.get(key)} requested={!!requests[key]} onRequest={() => requestRefresh(key)} />}
                </section>
                <section aria-label="기업 정보">
                  <h4>공시 기업 정보</h4>
                  {item.market === 'US' ? <p className="heatmap-meta">미국 종목의 사업 분야 자료는 아직 제공하지 않습니다.</p>
                    : !owner ? <p className="heatmap-meta">이 계정에서는 기업 정보를 제공하지 않습니다.</p>
                    : profileState === 'error' && !profile ? <p className="heatmap-meta">기업 정보를 조회하지 못했습니다. 잠시 후 다시 열어 주세요.</p>
                    : profile?.status === 'available' ? <>
                      {profile.summary ? <p>{profile.summary}</p> : <p className="heatmap-meta">공시 XBRL에 부문별 매출이 없어 사업 분야를 표시하지 않습니다.</p>}
                      {profile.industry && <p className="heatmap-meta">표준산업분류 코드 {profile.industry.code}{profile.industry.group && ` (${profile.industry.group})`} · {profile.industry.source}</p>}
                      <p className="heatmap-meta">출처 {profile.source?.name}{profile.source?.receiptId && <> · 접수번호 <a href={`https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${profile.source.receiptId}`} rel="noopener noreferrer">{profile.source.receiptId}</a></>}
                        {profile.asOf && <> · 기준 <time dateTime={profile.asOf}>{profile.asOf}</time></>}</p>
                    </> : <p className="heatmap-meta">공시 기업 정보가 아직 없습니다. 곧 자동으로 채워집니다.</p>}
                  <p className="heatmap-meta">관련 그룹(개인 분류): {groupsOf(workspace, key).map(id => workspace.groups.find(group => group.id === id)?.name).filter(Boolean).join(', ') || UNASSIGNED_NAME}</p>
                  <p className="heatmap-meta">등록일 {workspace.addedAt[key] ? dateTime(workspace.addedAt[key]) : '기록 없음'}</p>
                  {technical?.(item)}
                  <a className="text-link" href={stockHref(item)}>기업 상세·분석 보기</a>
                </section>
                <section aria-label="그룹">
                  <h4>그룹</h4>
                  <fieldset className="ws-membership"><legend className="sr-only">포함할 그룹</legend>
                    {workspace.groups.map(group => <label key={group.id}><input type="checkbox" checked={group.members.includes(key)}
                      onChange={event => update((current, now) => event.target.checked ? addMember(current, group.id, key, now) : removeMember(current, group.id, key, now))} /> {group.name}</label>)}
                  </fieldset>
                  {section.real && <label className="ws-move">이 그룹에서 이동 <select value="" onChange={event => {
                    const to = event.target.value
                    if (to) { update((current, now) => transferMember(current, section.id, to, key, now)); setOpen(undefined) }
                  }}><option value="">선택</option>{workspace.groups.filter(group => group.id !== section.id).map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>}
                  <button type="button" className="button" disabled={blocked} onClick={() => { if (window.confirm(nameOf(key) + '을(를) 관심종목에서 해제할까요? 메모는 남습니다.')) onToggle(item) }}>
                    <Star size={15} aria-hidden="true" /> 관심종목 해제</button>
                </section>
                <section aria-label="개인 메모">
                  <h4>개인 메모 <small>기업 정보와 별도로 저장됩니다</small></h4>
                  <textarea aria-label={nameOf(key) + ' 개인 메모'} rows={4} maxLength={2000} value={drafts[key] ?? note?.text ?? ''} onChange={event => setDrafts(current => ({ ...current, [key]: event.target.value }))} />
                  <div className="ws-note-actions">
                    <button type="button" className="button" disabled={drafts[key] === undefined || drafts[key] === (note?.text ?? '')}
                      onClick={() => { update((current, now) => setNote(current, key, drafts[key] ?? '', now)); setDrafts(({ [key]: _, ...rest }) => rest) }}>저장</button>
                    {note && <button type="button" className="button" onClick={() => { if (window.confirm('메모를 삭제할까요?')) { update((current, now) => setNote(current, key, '', now)); setDrafts(({ [key]: _, ...rest }) => rest) } }}>삭제</button>}
                    <small>{note ? '수정 ' + dateTime(note.updatedAt) : '메모 없음'}</small>
                  </div>
                </section>
              </div>
            </td></tr>}
            </Fragment>
          })}</tbody>
        </table> : <p className="state ws-empty">{section.keys.length ? '조건에 맞는 종목이 없습니다.' : '종목이 없습니다. 종목 추가로 이 그룹에 넣을 수 있습니다.'}</p>)}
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
    <summary><h3>그룹별 시장 흐름 <small>전체 그룹 비교 · 관심종목 단순 평균 · KRX/미국 확정 종가 · 공식 업종지수 아님</small></h3></summary>
    <div className="table-scroll"><table className="data-table">
      <thead><tr><th scope="col">그룹</th><th scope="col">기준일</th><th scope="col">상승/하락</th><th scope="col">단순 평균</th>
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
        <td data-label="거래대금 상위">{stats.topTurnover ? nameOf(stats.topTurnover) : stats.market === 'US' ? '미제공' : '—'}</td>
        <td data-label="메모" className="num">{section.keys.filter(key => notes[key]).length}개</td>
      </tr>)}</tbody>
    </table></div>
  </details>
}

function CommentLabel({ comment }: { comment: CompanyComment }) {
  const verification = { 'dart-segments': 'DART 사업부문 대조', 'web-sources': '웹 자료 대조', 'model-knowledge': '모델 지식 · 별도 검증 전' }
  return <small className="ws-comment-label">AI 작성 · 자료 기준 {comment.sourceDate ?? '미확인'} · {comment.verificationLabel ?? verification[comment.verification] ?? '검증 수준 미확인'}
    {comment.sourceReferences[0] && <> · <a href={comment.sourceReferences[0].url} target="_blank" rel="noopener noreferrer">{comment.sourceReferences[0].name}</a>{comment.sourceReferences.length > 1 && ` 외 ${comment.sourceReferences.length - 1}건`}</>} · 투자 권유 아님</small>
}

function CommentCell({ comment, profile, state, stale, requested }: { comment?: CompanyComment; profile?: CompanyProfile; state: 'idle' | 'loading' | 'error'; stale: boolean; requested: boolean }) {
  if (!comment) return <div className="ws-comment">{profile?.summary && <strong>{profile.summary}</strong>}<small>{state === 'loading' ? '확인 중' : state === 'error' ? '코멘트 조회 실패' : '코멘트 미작성'}</small></div>
  return <div className="ws-comment">
    <strong title={comment.businessSummary}>{comment.sector} · {comment.kind === 'etf' && comment.etf ? `${comment.etf.index} 추종` : comment.businessSummary}</strong>
    <p>{comment.aiComment}</p>
    {comment.watchPoints.length > 0 && <details className="ws-observations"><summary>관찰 요소 {comment.watchPoints.length}개</summary><ul className="ws-watch">{comment.watchPoints.map(point =>
      <li key={point.text} data-basis={point.basis}><span>{basisLabel[point.basis]}</span> {point.text}</li>)}</ul></details>}
    <CommentLabel comment={comment} />
    {(stale || requested) && <small className="ws-comment-stale">{stale ? '새 정기보고서 제출 · 갱신 필요' : '갱신 요청됨'}</small>}
  </div>
}

function CommentDetail({ comment, requested, onRequest }: { comment?: CompanyComment; requested: boolean; onRequest: () => void }) {
  return <>
    {!comment ? <p className="heatmap-meta">아직 작성된 코멘트가 없습니다.</p> : <>
      <p>{comment.aiComment}</p>
      <p className="heatmap-meta">{comment.kind === 'etf' ? '상품 개요' : '핵심 사업'}: {comment.businessSummary}</p>
      {comment.etf && <p className="heatmap-meta">추종 지수 {comment.etf.index} · 투자 대상 {comment.etf.holdings} · {comment.etf.features}</p>}
      {comment.themes.length > 0 && <p className="heatmap-meta">관련 섹터·테마: {comment.themes.join(', ')}</p>}
      <h5>성장 동력</h5>
      <ul className="ws-watch">{comment.keyDrivers.map(point => <li key={point.text} data-basis={point.basis}><span>{basisLabel[point.basis]}</span> {point.text}</li>)}</ul>
      <h5>핵심 관찰 요소</h5>
      <ul className="ws-watch">{comment.watchPoints.map(point => <li key={point.text} data-basis={point.basis}><span>{basisLabel[point.basis]}</span> {point.text}</li>)}</ul>
      <CommentLabel comment={comment} />
      {comment.sourceReferences.length ? <ul className="ws-sources">{comment.sourceReferences.map(ref =>
        <li key={ref.url}><a href={ref.url} target="_blank" rel="noopener noreferrer">{ref.name}</a> <small>확인 {ref.accessedAt}</small></li>)}</ul>
        : <p className="heatmap-meta">{comment.knowledgeBasis ?? '참고 자료 없음'}</p>}
      <p className="heatmap-meta">작성 {comment.author ?? 'AI'} · <time dateTime={comment.generatedAt}>{comment.generatedAt.slice(0, 10)}</time></p>
    </>}
    <button type="button" className="button" aria-pressed={requested} onClick={onRequest}>{requested ? '갱신 요청 취소' : '코멘트 갱신 요청'}</button>
  </>
}
