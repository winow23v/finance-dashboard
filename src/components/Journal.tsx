import { href } from '../services/routes'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { BookOpen, CalendarRange, Plus, Trophy } from 'lucide-react'
import { toast } from 'sonner'
import { JournalError, deleteEntry, saveNewEntry, type PendingCreate, journalKinds, journalMessage, journalTextFields, listJournal, updateEntry, type JournalDraft, type JournalEntry, type JournalFilter, type JournalKind, type JournalPage } from '../services/journalApi'
import { loadPortfolio, portfolioView, subscribePortfolio } from '../services/portfolioApi'
import type { Challenge } from '../services/challenge'
import { challengeView, loadChallenge, readChallengeDetail, subscribeChallenge } from '../services/challengeApi'
import { ConfirmForm } from './portfolio/AccountDialogs'
import { StockPicker, type PickedStock } from './StockPicker'
import { LoadingSkeleton } from './LoadingSkeleton'
import { Dialog, useCloseGuard } from './Dialog'
import { SubTabs } from './SubTabs'
import { Scorecard } from './Scorecard'
import { financialNumber } from '../services/financialNumbers'

const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
const emptyDraft = (kind: JournalKind = 'real'): JournalDraft => ({ accountKind: kind, basisDate: today(), title: '', reason: '', strategy: '', plan: '', review: '', signalBasis: '', note: '', tags: [] })
const draftOf = (entry: JournalEntry): JournalDraft => ({
  accountKind: entry.accountKind, basisDate: entry.basisDate, title: entry.title ?? '', tradeId: entry.tradeId, tags: entry.tags,
  ...(entry.market && entry.exchange && entry.symbol && !entry.tradeId ? { stock: { market: entry.market, exchange: entry.exchange, symbol: entry.symbol, name: entry.stockName ?? entry.symbol } } : {}),
  ...Object.fromEntries(journalTextFields.map(([key]) => [key, entry[key] ?? ''])),
} as JournalDraft)

type TradeOption = { id: string; label: string; memo?: string }

/** The member's own trades of one account kind, for linking. The server checks ownership again.
 *  Finished challenges list summaries only: the trades of the one the member picks are read then, not all at once. */
function useTradeOptions(userId: string, kind: JournalKind, challengeId?: string): { options: TradeOption[]; ready: boolean; failed: boolean; challenges: { id: string; label: string }[] } {
  const portfolio = useSyncExternalStore(subscribePortfolio, portfolioView)
  const challenge = useSyncExternalStore(subscribeChallenge, challengeView)
  const [detail, setDetail] = useState<{ key: string; trades?: Challenge['trades']; failed?: boolean }>()
  useEffect(() => { void (kind === 'challenge' ? loadChallenge(userId) : loadPortfolio(userId)) }, [userId, kind])
  const all = challenge.userId === userId && challenge.data ? [...(challenge.data.current ? [challenge.data.current] : []), ...challenge.data.history] : []
  const chosen = kind === 'challenge' ? all.find(item => item.id === challengeId) : undefined
  const needDetail = !!chosen && chosen.trades.length === 0 && chosen.tradeCount > 0
  const key = `${userId}:${chosen?.id}`
  useEffect(() => {
    if (!needDetail || !chosen) return
    let active = true
    readChallengeDetail(userId, chosen.id).then(item => { if (active) setDetail({ key, trades: item.trades }) }, () => { if (active) setDetail({ key, failed: true }) })
    return () => { active = false }
  }, [userId, chosen?.id, needDetail, key])
  return useMemo(() => {
    const describe = (trade: { id: string; date?: string; executedAt?: string; side: string; name?: string; symbol: string; quantity: number; memo?: string }) => ({
      id: trade.id, memo: trade.memo,
      label: `${trade.date ?? trade.executedAt?.slice(0, 10)} · ${trade.side === 'buy' ? '매수' : '매도'} · ${trade.name ?? trade.symbol} ${financialNumber(trade.quantity, 0)}주` })
    if (kind === 'challenge') {
      const challenges = all.map(item => ({ id: item.id, label: `${item.startedAt.slice(0, 10)} 시작 · ${item.weeks}주 · ${item.tradeCount}건` }))
      const own = detail?.key === key ? detail : undefined
      const trades = !chosen ? [] : needDetail ? own?.trades ?? [] : chosen.trades
      return { challenges, options: trades.map(describe), ready: !!challenge.data && (!needDetail || !!own?.trades), failed: needDetail && !!own?.failed }
    }
    const account = portfolio.userId === userId ? portfolio.data?.[kind] : undefined
    return { challenges: [], ready: !!account, failed: false, options: account ? account.transactions.map(describe).reverse() : [] }
  }, [kind, portfolio.data, portfolio.userId, userId, challenge.data, challenge.userId, chosen, needDetail, detail, key])
}

function EntryForm({ userId, entry, onDone, onCancel }: { userId: string; entry?: JournalEntry; onDone: (entry: JournalEntry) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<JournalDraft>(() => entry ? draftOf(entry) : emptyDraft())
  const [tagText, setTagText] = useState(() => (entry?.tags ?? []).join(', '))
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [first] = useState(() => JSON.stringify([draft, tagText]))
  const cancel = useCloseGuard(JSON.stringify([draft, tagText]) !== first, saving, onCancel)
  const pending = useRef<PendingCreate>({ requestId: crypto.randomUUID() })
  const busy = useRef(false)
  const [challengeId, setChallengeId] = useState<string>()
  const { options, ready, failed, challenges } = useTradeOptions(userId, draft.accountKind, challengeId)
  const set = <K extends keyof JournalDraft>(key: K, value: JournalDraft[K]) => { setDraft(current => ({ ...current, [key]: value })); setMessage('') }
  const linked = options.find(option => option.id === draft.tradeId)
  const filled = draft.title.trim() || journalTextFields.some(([key]) => draft[key].trim())

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    if (!filled) { setMessage(journalMessage(new JournalError('EMPTY_ENTRY'))); return }
    const tags = tagText.split(/[,\s]+/).map(tag => tag.replace(/^#/, '').trim()).filter(Boolean)
    if (tags.length > 8 || tags.some(tag => tag.length > 20)) { setMessage('태그는 8개까지, 각 20자 이하로 입력해 주세요.'); return }
    busy.current = true; setSaving(true)
    const send = entry ? updateEntry(userId, entry, { ...draft, tags }) : saveNewEntry(userId, pending.current, { ...draft, tags })
    send.then(onDone, error => { busy.current = false; setSaving(false); setMessage(journalMessage(error)) })
  }
  return <form className="trade-form journal-form" onSubmit={submit} noValidate>
    <div className="segmented segmented-lg" role="group" aria-label="계좌 구분">
      {(Object.keys(journalKinds) as JournalKind[]).map(kind => <button key={kind} type="button" aria-pressed={draft.accountKind === kind}
        onClick={() => setDraft(current => ({ ...current, accountKind: kind, tradeId: undefined }))}>{journalKinds[kind]}</button>)}
    </div>
    <div className="trade-grid">
      <label>투자 기준일<input type="date" max={today()} value={draft.basisDate} onChange={event => set('basisDate', event.target.value)} /></label>
      <label>제목<input type="text" maxLength={120} placeholder="한 줄로도 충분합니다" value={draft.title} onChange={event => set('title', event.target.value)} /></label>
    </div>
    {draft.accountKind === 'challenge' && <label>챌린지 (거래를 연결할 때 선택)
      <select value={challengeId ?? ''} onChange={event => { setChallengeId(event.target.value || undefined); setDraft(current => ({ ...current, tradeId: undefined })) }}>
        <option value="">챌린지를 선택하세요</option>{challenges.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
    {failed && <p role="alert" className="data-message" data-state="error">챌린지 거래를 불러오지 못했습니다. 거래 없음과 다릅니다. 챌린지를 다시 선택해 주세요.</p>}
    <label>연결할 거래 (선택)
      <select value={draft.tradeId ?? ''} onChange={event => setDraft(current => ({ ...current, tradeId: event.target.value || undefined, ...(event.target.value ? { stock: undefined } : {}) }))}>
        <option value="">{draft.accountKind === 'challenge' && !challengeId ? '챌린지를 먼저 선택하세요' : ready ? '거래와 연결하지 않음' : '거래를 불러오는 중…'}</option>
        {entry?.tradeId && !linked && <option value={entry.tradeId}>기존 연결 거래 (목록에 없음)</option>}
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
    {linked?.memo && <p className="price-note" role="note">연결한 거래의 메모: {linked.memo} (거래 메모는 일지와 별도로 그대로 유지됩니다)</p>}
    {!draft.tradeId && <div className="journal-stock"><span>종목 (선택)</span>
      <StockPicker value={draft.stock ? { ...draft.stock, currency: draft.stock.market === 'US' ? 'USD' : 'KRW' } as PickedStock : null} live
        onPick={stock => set('stock', { market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name: stock.name })} />
      {draft.stock && <button type="button" className="button button-sm" onClick={() => set('stock', undefined)}>종목 해제</button>}</div>}
    {journalTextFields.map(([key, label]) => <label key={key}>{label}
      <textarea rows={key === 'note' ? 3 : 2} maxLength={2000} value={draft[key]} onChange={event => set(key, event.target.value)} /></label>)}
    <label>태그 (쉼표·공백으로 구분, 최대 8개)<input type="text" value={tagText} placeholder="분할매수, 실적" onChange={event => { setTagText(event.target.value); setMessage('') }} /></label>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={cancel}>취소</button>
      <button className="button button-primary" type="submit" disabled={saving || !filled} aria-disabled={saving || !filled}>{saving ? '저장 중…' : !filled ? '내용 입력 필요' : '저장'}</button>
    </div>
  </form>
}

/** One button until a period is wanted: an empty date input draws as a blank box on phones, so none is shown before that. */
function PeriodFilter({ from, to, onApply }: { from?: string; to?: string; onApply: (next: { from?: string; to?: string }) => void }) {
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const invalid = !!start && !!end && start > end
  const toggle = () => { if (!open) { setStart(from ?? ''); setEnd(to ?? '') } setOpen(!open) }
  const applied = !!from || !!to
  return <div className="journal-period">
    <div className="journal-period-bar">
      <button type="button" className="button button-sm" aria-expanded={open} onClick={toggle}>
        <CalendarRange size={15} strokeWidth={1.75} aria-hidden="true" />{applied ? <span className="num">{from ?? '처음'} ~ {to ?? '현재'}</span> : '기간 필터'}</button>
      {applied && <button type="button" className="button button-sm" onClick={() => { setOpen(false); onApply({ from: undefined, to: undefined }) }}>기간 초기화</button>}
    </div>
    {open && <div className="journal-period-fields">
      <label><span>시작일</span><input type="date" value={start} max={end || undefined} aria-invalid={invalid} onChange={event => setStart(event.target.value)} /></label>
      <label><span>종료일</span><input type="date" value={end} min={start || undefined} aria-invalid={invalid} onChange={event => setEnd(event.target.value)} /></label>
      {invalid && <p className="data-message" data-state="error" role="alert">시작일이 종료일보다 늦습니다.</p>}
      <div className="journal-period-actions"><button type="button" className="button button-sm button-primary" disabled={invalid || (!start && !end)}
        onClick={() => { setOpen(false); onApply({ from: start || undefined, to: end || undefined }) }}>적용</button></div>
    </div>}
  </div>
}

export function JournalList({ userId }: { userId: string }) {
  const [filter, setFilter] = useState<JournalFilter>({})
  const [search, setSearch] = useState('')
  const [page, setPage] = useState<JournalPage>()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [editing, setEditing] = useState<JournalEntry | 'new' | null>(null)
  const [removing, setRemoving] = useState<JournalEntry | null>(null)
  const [version, setVersion] = useState(0)
  useEffect(() => { const timer = window.setTimeout(() => setFilter(current => ({ ...current, q: search.trim() || undefined, offset: 0 })), 300); return () => window.clearTimeout(timer) }, [search])
  useEffect(() => {
    const controller = new AbortController()
    setState('loading')
    listJournal(userId, filter, controller.signal).then(next => { setPage(next); setState('ready') }, () => { if (!controller.signal.aborted) setState('failed') })
    return () => controller.abort()
  }, [userId, filter, version])
  const reload = useCallback(() => setVersion(value => value + 1), [])
  const isFiltered = Boolean(search.trim() || filter.accountKind || filter.from || filter.to || filter.tag)
  const patch = (next: Partial<JournalFilter>) => setFilter(current => ({ ...current, ...next, offset: 0 }))

  return <section className="portfolio journal" aria-label="투자 일지">
    <div className="panel-heading"><h2>투자 일지</h2>
      <button type="button" className="button button-primary button-sm" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" /> 새 일지</button></div>
    <p className="price-note">거래 원장과 별도로 저장됩니다. 일지를 고치거나 지워도 거래 기록은 바뀌지 않고, 챌린지 거래는 연결해도 수정할 수 없습니다.</p>
    <div className="journal-filters">
      <select aria-label="계좌 구분" value={filter.accountKind ?? ''} onChange={event => patch({ accountKind: (event.target.value || undefined) as JournalKind | undefined })}>
        <option value="">전체 계좌</option>{(Object.keys(journalKinds) as JournalKind[]).map(kind => <option key={kind} value={kind}>{journalKinds[kind]}</option>)}</select>
      <input type="search" aria-label="일지 검색" placeholder="제목·내용·종목 검색" value={search} onChange={event => setSearch(event.target.value)} />
      <PeriodFilter from={filter.from} to={filter.to} onApply={patch} />
      {filter.tag && <button type="button" className="button button-sm" onClick={() => patch({ tag: undefined })}>#{filter.tag} ✕</button>}
    </div>
    {state === 'loading' && !page && <LoadingSkeleton message="일지를 불러오는 중…" />}
    {state === 'failed' && <p className="data-message" data-state="error" role="alert">일지를 불러오지 못했습니다. {page?.entries.length ? '이전에 불러온 일지를 표시합니다.' : '비어 있는 것이 아닙니다.'}
      <button type="button" className="button button-sm" onClick={reload}>다시 불러오기</button></p>}
    {page && (page.entries.length === 0
      ? state === 'ready' && <div className="state">
        <p role="status">{isFiltered ? '조건에 맞는 일지가 없습니다.' : '아직 일지가 없습니다. 거래 이유 한 줄부터 남겨 보세요.'}</p>
        <div className="ui-empty-actions">{isFiltered
          ? <button type="button" className="button" onClick={() => { setSearch(''); setFilter({ offset: 0 }) }}>필터 초기화</button>
          : <><button type="button" className="button button-primary" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" /> 일지 작성</button>
            <a className="text-link" href={href('domestic')}>시세 보러 가기 →</a></>}</div>
      </div>
      : <ul className="journal-items">{page.entries.map(item => <li key={item.id}>
        <button type="button" className="journal-item" onClick={() => setEditing(item)}>
          <span className="journal-meta"><time>{item.basisDate}</time><b>{journalKinds[item.accountKind]}</b>{item.symbol && <span>{item.stockName ?? item.symbol}</span>}{item.tradeId && <span>거래 연결</span>}</span>
          <strong>{item.title ?? item.reason ?? item.note ?? item.plan ?? item.review ?? item.strategy ?? item.signalBasis}</strong>
          {item.title && (item.reason ?? item.review) && <span className="journal-preview">{item.reason ?? item.review}</span>}
        </button>
        {item.tags.length > 0 && <span className="journal-tags">{item.tags.map(tag => <button type="button" key={tag} onClick={() => patch({ tag })}>#{tag}</button>)}</span>}
      </li>)}</ul>)}
    {page && <p className="price-note" role="status">총 {financialNumber(page.total, 0)}건{page.hasMore ? ' · 최근 순으로 일부만 표시' : ''}</p>}
    {page?.hasMore && <button type="button" className="button" onClick={() => setFilter(current => ({ ...current, offset: (current.offset ?? 0) + 50 }))}>다음 50건</button>}
    {(filter.offset ?? 0) > 0 && <button type="button" className="button" onClick={() => setFilter(current => ({ ...current, offset: Math.max(0, (current.offset ?? 0) - 50) }))}>이전 50건</button>}

    {editing && <Dialog title={editing === 'new' ? '새 투자 일지' : '투자 일지'} onClose={() => { setEditing(null); reload() }}>
      <EntryForm userId={userId} entry={editing === 'new' ? undefined : editing} onCancel={() => { setEditing(null); reload() }}
        onDone={() => { setEditing(null); toast.success('일지를 저장했습니다.'); reload() }} />
      {editing !== 'new' && <button type="button" className="button button-sm journal-remove" onClick={() => { setRemoving(editing); setEditing(null) }}>이 일지 삭제</button>}
    </Dialog>}
    {removing && <Dialog title="일지 삭제" onClose={() => setRemoving(null)}>
      <ConfirmForm action="삭제" messageOf={journalMessage} onCancel={() => setRemoving(null)}
        onConfirm={async () => { await deleteEntry(userId, removing); setRemoving(null); toast.success('일지를 삭제했습니다.'); reload() }}>
        <p>이 일지만 삭제합니다. 연결된 거래 기록은 그대로 남습니다.</p>
      </ConfirmForm>
    </Dialog>}
  </section>
}

/** The investment journal page: the member's notes, and the scorecard computed from the ledgers. */
export function JournalHub({ userId, live, usdKrw }: { userId: string; live: boolean; usdKrw: number | null }) {
  return <SubTabs label="투자 일지와 성적표" items={[
    { id: 'journal', label: '일지', icon: BookOpen, content: <JournalList userId={userId} /> },
    { id: 'scorecard', label: '성적표', icon: Trophy, content: <Scorecard key={userId} userId={userId} live={live} usdKrw={usdKrw} /> },
  ]} />
}
