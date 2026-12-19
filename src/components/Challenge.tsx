import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ProgressiveList } from './ui/ProgressiveList'
import { ChevronDown, CircleCheck, Plus, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { abandonChallenge, challengeView, joinChallenge, loadChallenge, readChallengeDetail, subscribeChallenge, tradeChallenge } from '../services/challengeApi'
import {
  challengeFigures, challengeMessage, kstText, marketLabels, pastChallenges, periodText, realizedByCurrency, remainingText, sessionParts, statusLabels,
  type Challenge as ChallengeData, type ChallengeMarkets, type ChallengeView, type Offer,
} from '../services/challenge'
import { assetShares, buildHoldings, charges, displayShares, type Side, type Valued } from '../services/portfolio'
import { usePortfolio } from '../storage/usePortfolio'
import { ConfirmForm } from './portfolio/AccountDialogs'
import { ChallengeTradeForm } from './challenge/ChallengeTradeForm'
import { type PickedStock } from './StockPicker'
import { LoadingSkeleton } from './LoadingSkeleton'
import { Dialog } from './Dialog'
import { DataSourceInfo, InfoTip } from './InfoTip'
import { financialNumber, financialPercent, financialRate } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import { stockHref } from '../services/marketListings'
import { ownerName, useSymbolNames } from '../services/symbolNames'
import { useOwnerUsNames } from '../services/usOwnerData'
import { usEndNote } from '../services/usSession'
import { LimitOrderForm, OrderTypeToggle, type OrderType } from './orders/LimitOrderForm'
import { OrdersPanel } from './orders/OrdersPanel'
import { useOrders } from './orders/useOrders'
import { reservedShares } from '../services/orders'

type Tab = 'running' | 'join' | 'history'
const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const quantityText = (value: number) => financialNumber(value, 0)
const won = (value: number) => formatMoney(value, 'KRW')
/** Compact preset label: 10만 원, 1,000만 원, 1억 원. The value sent to the API is never the label. */
const amountLabel = (value: number) => {
  if (value >= 100_000_000 && value % 100_000_000 === 0) return `${financialNumber(value / 100_000_000, 0)}억 원`
  if (value >= 10_000 && value % 10_000 === 0) return `${financialNumber(value / 10_000, 0)}만 원`
  return won(value)
}

/** The member's challenge state, re-read when the tab comes back into view. */
function useChallengeView(userId?: string) {
  const state = useSyncExternalStore(subscribeChallenge, challengeView)
  useEffect(() => {
    if (!userId) return
    const load = () => { void loadChallenge(userId) }
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [userId])
  return userId && state.userId === userId ? state : { loading: !!userId, failed: false, data: undefined, readAt: 0 }
}

/** The server's clock: the time it reported plus what has passed here since, so a wrong device clock changes nothing. */
function useServerNow(view?: ChallengeView, readAt = 0) {
  const [, tick] = useState(0)
  useEffect(() => { const timer = window.setInterval(() => tick(value => value + 1), 15_000); return () => window.clearInterval(timer) }, [])
  return view ? Date.parse(view.serverTime) + (Date.now() - readAt) : Date.now()
}

export function Challenge({ userId, live, usdKrw }: { userId?: string; live: boolean; usdKrw: number | null; usdKrwDate?: string }) {
  const state = useChallengeView(userId)
  const data = state.data
  const [tab, setTab] = useState<Tab>()
  const chosen = tab ?? (data?.current ? 'running' : 'join')
  const now = useServerNow(data, state.readAt)
  useSessionResync(userId, data, now)
  if (!userId) return <section className="portfolio" aria-label="투자 챌린지"><p className="state" role="status">투자 챌린지는 로그인한 회원이 참가할 수 있습니다.</p></section>
  const retry = <button type="button" className="button button-sm" onClick={() => { void loadChallenge(userId, true) }}>다시 불러오기</button>
  return <section className="portfolio challenge" aria-label="투자 챌린지">
    <div className="segmented account-switch" role="group" aria-label="챌린지 화면">
      <button type="button" aria-pressed={chosen === 'running'} onClick={() => setTab('running')}>진행 중</button>
      <button type="button" aria-pressed={chosen === 'join'} onClick={() => setTab('join')}>참가 신청</button>
      <button type="button" aria-pressed={chosen === 'history'} onClick={() => setTab('history')}>지난 기록</button>
    </div>
    {data ? <>
      {state.failed && <p className="data-message" data-state="error" role="alert">최신 내용을 확인하지 못해 마지막으로 불러온 내용을 표시합니다. {retry}</p>}
      {chosen === 'running' && (data.current
        ? <Running key={data.current.id} challenge={data.current} view={data} loading={state.loading} userId={userId} live={live} usdKrw={usdKrw} now={now} />
        : <section className="panel portfolio-empty"><Wallet size={28} strokeWidth={1.5} aria-hidden="true" />
          <h2>진행 중인 챌린지가 없습니다</h2><p>기간과 가상 투자금을 고르면 바로 시작합니다.</p>
          <div className="member-actions"><button type="button" className="button button-primary" onClick={() => setTab('join')}>참가 신청</button></div></section>)}
      {chosen === 'join' && <Join view={data} userId={userId} now={now} onJoined={() => setTab('running')} />}
      {chosen === 'history' && <History view={data} userId={userId} />}
    </> : state.failed ? <section className="panel portfolio-empty">
      <h2>챌린지를 불러오지 못했습니다</h2><p>참가 기록이 없는 것이 아니라 확인하지 못한 상태입니다.</p>
      <div className="member-actions">{retry}</div></section>
      : <LoadingSkeleton message="챌린지를 불러오는 중입니다." shape="rows" />}
  </section>
}

// ---- Join ----
function dayText(offer: Offer, market: 'KR' | 'US') {
  const days = offer.remainingDays?.[market]
  return days === null || days === undefined ? '일정 미확정' : `${days}거래일`
}

function Join({ view, userId, now, onJoined }: { view: ChallengeView; userId: string; now: number; onJoined: () => void }) {
  const [weeks, setWeeks] = useState(view.defaultWeeks)
  const [amount, setAmount] = useState(view.defaultAmount)
  const [markets, setMarkets] = useState<ChallengeMarkets>('KR_US')
  const [agreed, setAgreed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [done, setDone] = useState(false)
  const request = useRef<{ signature: string; id: string }>(undefined)
  const busy = useRef(false)
  const offer = view.offers.find(item => item.weeks === weeks)
  const running = !!view.current
  const open = !!offer?.available && offer.markets[markets]
  // A choice the calendar cannot support yet is not selectable; the page says why.
  const submit = () => {
    if (busy.current || !open || !agreed || running) return
    busy.current = true
    const signature = [weeks, markets, amount].join('|')
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() }
    setSaving(true); setMessage('')
    joinChallenge(userId, request.current.id, weeks, markets, amount).then(() => {
      setDone(true)
      toast.success('챌린지를 시작했습니다.')
      window.setTimeout(onJoined, 1100)
    }, error => { busy.current = false; setSaving(false); setMessage(challengeMessage(error)) })
  }
  if (done) return <section className="panel challenge-done" role="status"><CircleCheck size={36} strokeWidth={1.5} aria-hidden="true" />
    <h2>{won(amount)} 가상 투자금이 확정되었습니다</h2><p>챌린지가 시작되었습니다.</p></section>
  const endNote = offer?.available && markets !== 'KR' ? usEndNote(offer.endsAt!, offer.firstWeek, offer.weeks) : null
  return <section className="panel challenge-join" aria-label="참가 신청">
    {running && <p className="data-message" data-state="info" role="status">이미 참가 중인 챌린지가 있습니다. 끝나거나 중도 포기한 뒤 새로 참가할 수 있습니다.</p>}
    <div className="challenge-step"><h3>1. 투자 기간</h3>
      <div className="segmented segmented-lg" role="group" aria-label="투자 기간">
        {view.offers.map(item => <button key={item.weeks} type="button" aria-pressed={weeks === item.weeks} disabled={!item.available}
          onClick={() => { setWeeks(item.weeks); setMessage('') }}>{item.weeks}주</button>)}
      </div></div>
    <div className="challenge-step"><h3>2. 가상 투자금</h3>
      <div className="challenge-amounts" role="group" aria-label="가상 투자금">
        {view.amounts.map(value => <button key={value} type="button" className="button num" aria-pressed={amount === value} aria-label={won(value)}
          onClick={() => { setAmount(value); setMessage('') }}>{amountLabel(value)}</button>)}
      </div>
      <p className="heatmap-meta">실제 현금 결제·입금은 발생하지 않는 가상 자금입니다. 금액은 직접 입력할 수 없고, 시작한 뒤에는 추가 충전할 수 없습니다.</p></div>
    <div className="challenge-step"><h3>3. 투자 대상 시장</h3>
      <div className="segmented segmented-lg" role="group" aria-label="투자 대상 시장">
        {(Object.keys(marketLabels) as ChallengeMarkets[]).map(item => <button key={item} type="button" aria-pressed={markets === item}
          disabled={!offer?.available || !offer.markets[item]} onClick={() => { setMarkets(item); setMessage('') }}>{marketLabels[item]}</button>)}
      </div>
      {offer?.available && !offer.markets[markets] && <p className="data-message" data-state="info" role="status">선택한 시장은 이 기간의 공식 거래일 일정이 아직 확정되지 않아 참가할 수 없습니다. 다른 시장이나 더 짧은 기간을 선택해 주세요.</p>}
      {offer?.available && !Object.values(offer.markets).some(Boolean) && <p className="data-message" data-state="info" role="status">이 기간은 현재 참가할 수 없습니다.</p>}
    </div>
    <div className="challenge-step"><h3>4. 일정 확인</h3>
      {offer?.available ? <dl className="asset-figures">
        <div><dt>시작</dt><dd className="num">지금 바로 · {kstText(new Date(now).toISOString())} (KST)</dd></div>
        <div><dt>종료 예정</dt><dd className="num">{kstText(offer.endsAt!)} (KST)</dd></div>
        <div><dt>남은 기간</dt><dd className="num">{remainingText(offer.endsAt!, now)}</dd></div>
        {markets !== 'US' && <div><dt>국내 잔여 거래일</dt><dd className="num">{dayText(offer, 'KR')}</dd></div>}
        {markets !== 'KR' && <div><dt>미국 잔여 거래일</dt><dd className="num">{dayText(offer, 'US')}</dd></div>}
      </dl> : <p className="state" role="status">선택한 기간의 종료 시각을 확정할 수 없어 참가할 수 없습니다.</p>}
      {endNote && <p className="data-message" data-state="info" role="note">{endNote}</p>}
      <p className="heatmap-meta">참가한 주가 첫 번째 주입니다. 주중에 참가하면 그만큼 투자 기간이 짧아지며 연장이나 보상은 없습니다.
        종료는 마지막 주 미국 정규장 마감 시각이고, 휴장일·조기 마감·서머타임을 반영합니다. 휴장 중에도 참가할 수 있지만 모의 매매는 해당 종목의 프리마켓·정규장·애프터마켓 중 실제 체결 시세가 확인되는 시간에만 가능하며, 국내 프리마켓(오전 8시대)·시간외 단일가·미국 주간 거래(데이마켓·오버나이트)는 지원하지 않습니다. 현재 거래시간에 체결된 유효한 시세가 확인되지 않는 종목은 거래되지 않습니다. 챌린지가 종료되면 애프터마켓이 열려 있어도 거래할 수 없습니다.</p></div>
    <label className="challenge-agree"><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} />
      <span><b>참가 규칙을 확인했습니다.</b>
        <small>시작 후에는 투자금·기간·시장을 바꾸거나 추가 충전할 수 없고, 체결된 거래는 수정·삭제할 수 없습니다.</small></span></label>
    <div className="challenge-join-actions">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button button-primary" disabled={!open || !agreed || saving || running} onClick={submit}>
        {saving ? '시작하는 중…' : `${weeks}주 · ${won(amount)}으로 참가`}</button>
    </div>
  </section>
}

// ---- Running ----
type Sheet = { stock: PickedStock | null; side: Side }
const picked = (row: Valued): PickedStock => ({ market: row.market, exchange: row.exchange, symbol: row.symbol, name: row.name ?? row.symbol, currency: row.currency })

/** When a session opens or closes (or the challenge ends) after the last read, read the server again so the screen never keeps offering a stale state. */
function useSessionResync(userId: string | undefined, view: ChallengeView | undefined, now: number) {
  const asked = useRef('')
  useEffect(() => {
    if (!userId || !view) return
    const read = Date.parse(view.serverTime)
    const edges = [view.sessions?.KR, view.sessions?.US].flatMap(window => [window?.closesAt, window?.nextOpen])
      .concat(view.current?.status === 'active' ? [view.current.endsAt] : [])
      .map(value => (value ? Date.parse(value) : NaN)).filter(value => value > read && value <= now)
    if (!edges.length) return
    const mark = `${view.serverTime}:${Math.max(...edges)}`
    if (asked.current === mark) return
    asked.current = mark
    void loadChallenge(userId, true)
  }, [userId, view, now])
}

function Running({ challenge, view, loading, userId, live, usdKrw, now }: { challenge: ChallengeData; view: ChallengeView; loading: boolean; userId: string; live: boolean; usdKrw: number | null; now: number }) {
  useSymbolNames()
  useOwnerUsNames(challenge.trades)
  const { holdings, valued, totals, prices, quoted, status, retry } = usePortfolio({ transactions: challenge.trades, live, preview: false, ordered: true })
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [orderType, setOrderType] = useState<OrderType>('market')
  const reread = useCallback(() => { void loadChallenge(userId, true) }, [userId])
  const orders = useOrders(userId, 'challenge', challenge.id, loading ? undefined : challenge.trades, reread)
  const reservedKrw = orders.data?.reservedKrw ?? 0
  const [giveUp, setGiveUp] = useState(false)
  const trading = challenge.status === 'active' && Date.parse(challenge.endsAt) > now
  const open = valued.filter(row => row.quantity > 0)
  const figures = useMemo(() => challengeFigures(challenge, valued, usdKrw), [challenge, valued, usdKrw])
  const unpriced = open.filter(row => row.marketValue === null).length
  const loadingPrices = live && open.some(row => status[row.key] === 'loading')
  const staleDates = [...new Set(open.filter(row => status[row.key] === 'stale').map(row => quoted[row.key]?.date).filter(Boolean))].sort()
  const closeDates = [...new Set(open.filter(row => row.price !== null && !quoted[row.key]?.live).map(row => quoted[row.key]?.date).filter((date): date is string => !!date))].sort()
  // What could be valued, shown apart from a total that cannot be: a partial sum is never the account's total.
  const known = open.filter(row => row.marketValue !== null)
  const stockTotals = totals.length ? totals : []
  const costBasis = stockTotals.reduce((sum, total) => sum + (total.currency === 'USD' ? total.costBasis * (usdKrw ?? 0) : total.costBasis), 0)
  const unrealized = stockTotals.reduce((sum, total) => sum + (total.currency === 'USD' ? total.unrealizedPnl * (usdKrw ?? 0) : total.unrealizedPnl), 0)
  const rateMissing = open.some(row => row.currency === 'USD') && !usdKrw
  // What was paid for everything held, priced or not; `costBasis` above is the priced part the profit is measured against.
  const openCost = stockTotals.reduce((sum, total) => sum + (total.currency === 'USD' ? total.openCost * (usdKrw ?? 0) : total.openCost), 0)
  const realized = realizedByCurrency(challenge.trades)
  const hasRealized = challenge.trades.some(tx => tx.side === 'sell')
  const shares = figures.total === null ? null : assetShares(figures.stock ?? 0, challenge.cash)
  const shown = shares && displayShares(shares)
  const { errors } = useMemo(() => buildHoldings(challenge.trades, true), [challenge.trades])
  const remaining = view.remaining
  const openSheet = useCallback((next: Sheet) => { setOrderType('market'); setSheet(next) }, [])
  const save = async (trade: Parameters<typeof tradeChallenge>[3], requestId: string) => {
    await tradeChallenge(userId, challenge, requestId, trade)
    setSheet(null)
    toast.success('체결되었습니다.')
  }
  return <>
    <section className="panel hero-card challenge-main" aria-labelledby="challenge-title">
      <header className="challenge-head">
        <h2 id="challenge-title">{challenge.weeks}주 투자 챌린지 · {marketLabels[challenge.markets]}</h2>
        <InfoTip label="챌린지 규칙" className="challenge-rules-tip">
        <ul className="rule-list">
          <li>가상 자금만 쓰며 실제 주문·결제는 없습니다.</li>
          <li>시장가와 지정가(당일) 모의 주문. 가격은 서버가 관측한 시세로 정합니다.</li>
          <li>종료·중도 포기 시 미체결 주문은 함께 종료되고 예약이 해제됩니다.</li>
          <li>체결 내역이 없으면 참가를 취소할 수 있고, 취소한 참가는 지난 기록에 남지 않습니다.</li>
          <li>체결된 거래는 수정·삭제할 수 없습니다.</li>
          <li>추가 충전·계좌 간 이전은 없습니다.</li>
          <li>수수료·세금은 0원으로 계산하고, 주식 분할·병합은 반영하지 않습니다.</li>
          <li>미국 주식은 체결일의 ECB 기준환율(원/달러)로 환산하며 실시간 환율이 아닙니다.</li>
          <li>국내 거래일은 공식 일정이 확정된 기간만 제공합니다(2027년 KRX 일정은 아직 없음). 일정이 없는 기간의 국내 포함 챌린지는 참가할 수 없습니다.</li>
          <li>종료 시 보유 종목은 마감 가격으로 평가되며 매도 거래는 만들어지지 않습니다.</li>
        </ul>
        </InfoTip>
        <b data-status={challenge.status}>{statusLabels[challenge.status]}</b>
      </header>
      <div className="challenge-layout">
        <div className="challenge-assets">
          <div className="challenge-core">
            <div className="challenge-core-figures">
              <h3 id="challenge-total">총자산</h3>
              {figures.total !== null ? <>
                <strong className="hero-price num">{won(figures.total)}</strong>
                <p className="account-return">총수익률{' '}
                  <span className={'num ' + tone(figures.pnl)}>{financialPercent(figures.returnPercent, true)}</span>
                  {' · '}총손익 <span className={'num ' + tone(figures.pnl)}>{formatMoney(figures.pnl ?? 0, 'KRW', true)}</span>
                  <InfoTip label="계좌 수익률 계산 기준"><p>총손익 ÷ 초기 투자금입니다. 평가금액은 현재 시세, 달러 종목은 현재 환율로 환산한 값이라 종료 시 확정되는 최종 자산과 다를 수 있습니다.</p></InfoTip></p>
              </> : <div className="challenge-valuation-gap" role="status">
                <p className="side-empty">{loadingPrices ? '시세를 조회하는 중입니다.'
                  : unpriced ? `일부 종목 시세 미확인(${open.filter(row => row.marketValue === null).map(row => ownerName(row) ?? row.name ?? row.symbol).join(', ')}) · 총자산을 계산할 수 없습니다.` : '환율 조회 실패 · 총자산을 계산할 수 없습니다.'}</p>
                {known.length > 0 && known.length < open.length && <p className="num">확인된 {known.length}종목 평가금액 {(['KRW', 'USD'] as const).filter(currency => known.some(row => row.currency === currency))
                  .map(currency => formatMoney(known.reduce((sum, row) => sum + (row.currency === currency ? row.marketValue! : 0), 0), currency)).join(' · ')} <small>(부분 합계)</small></p>}
                {!loadingPrices && unpriced > 0 && <button type="button" className="button button-sm" onClick={retry}>다시 시도</button>}
              </div>}
            </div>
            {trading && <button type="button" className="button button-primary" onClick={() => openSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" />매수·매도</button>}
          </div>
          {figures.total !== null && shares && shown && <div className="asset-shares">
            <div className="weight-bar" aria-hidden="true"><span data-asset="stock" style={{ flexGrow: shares.stock }} /><span data-asset="cash" style={{ flexGrow: shares.cash }} /></div>
            <ul aria-label="전체 자산 비중">
              <li><i data-asset="stock" aria-hidden="true" />주식 <b className="num">{financialNumber(shown.stock, 2)}%</b></li>
              <li><i data-asset="cash" aria-hidden="true" />현금 <b className="num">{financialNumber(shown.cash, 2)}%</b></li>
            </ul>
          </div>}
          {figures.total !== null && open.length > 0 && closeDates.length > 0 && <small className="num">{closeDates.length === open.length || open.every(row => !quoted[row.key]?.live) ? '' : '일부 '}종가 기준 평가 · {closeDates.join(', ')}{staleDates.length > 0 && ' · 이전에 받은 가격 포함'}</small>}
          <div className="asset-areas">
            <section aria-labelledby="challenge-stock"><h3 id="challenge-stock">주식</h3>
              <dl className="asset-figures">
                <div><dt>평가금액</dt><dd className="num">{!open.length ? won(0) : figures.stock === null ? '—' : won(figures.stock)}</dd></div>
                <div><dt>매수금액</dt><dd className="num">{!open.length ? won(0) : !rateMissing ? won(openCost) : '—'}</dd></div>
                <div><dt>평가손익</dt><dd className={'num ' + tone(unrealized)}>{open.length > unpriced && !rateMissing ? formatMoney(unrealized, 'KRW', true) : '—'}</dd></div>
                <div><dt>평가수익률</dt><dd className={'num ' + tone(unrealized)}>{costBasis > 0 && open.length > unpriced && !rateMissing ? financialPercent(unrealized / costBasis * 100, true) : '—'}</dd></div>
                {hasRealized && <div><dt>실현손익</dt><dd className="num">{(['KRW', 'USD'] as const).filter(currency => challenge.trades.some(tx => tx.side === 'sell' && tx.currency === currency))
                  .map(currency => <span key={currency} className={tone(realized[currency])}>{formatMoney(realized[currency], currency, true)}</span>)}</dd></div>}
              </dl></section>
            <section aria-labelledby="challenge-cash"><h3 id="challenge-cash">현금</h3>
              <dl className="asset-figures">
                <div><dt>초기 투자금</dt><dd className="num">{won(challenge.principal)}</dd></div>
                <div><dt>보유 현금</dt><dd className="num">{won(challenge.cash)}</dd></div>
                {reservedKrw > 0 && <div><dt>주문 예약금</dt><dd className="num">{won(reservedKrw)}</dd></div>}
                <div><dt>주문 가능 현금</dt><dd className="num">{won(Math.max(0, challenge.cash - reservedKrw))}</dd></div>
              </dl></section>
          </div>
          {open.some(row => row.currency === 'USD') && usdKrw && <small className="num">USD/KRW {financialRate(usdKrw, 'KRW')} 기준 환산 · 현재 평가용</small>}
        </div>
        <div className="challenge-progress">
          <dl className="challenge-facts challenge-period">
            <div className="challenge-left"><dt>남은 기간</dt><dd>{challenge.status === 'finalizing' ? '종료 처리 중' : remainingText(challenge.endsAt, now)}</dd></div>
            <div><dt>종료 예정</dt><dd>{kstText(challenge.endsAt)}</dd></div>
            <div><dt>시작</dt><dd>{kstText(challenge.startedAt)}</dd></div>
          </dl>
          {remaining && <dl className="challenge-facts challenge-days">
            {challenge.markets !== 'US' && <div><dt>국내 잔여 거래일</dt><dd>{remaining.KR === null ? '일정 미확정' : remaining.KR + '거래일'}</dd></div>}
            {challenge.markets !== 'KR' && <div><dt>미국 잔여 거래일</dt><dd>{remaining.US === null ? '일정 미확정' : remaining.US + '거래일'}</dd></div>}
          </dl>}
          {trading && view.trading.quotes && <ul className="challenge-markets" aria-label="현재 거래 가능 여부">
            {(['KR', 'US'] as const).filter(market => challenge.markets === 'KR_US' || challenge.markets === market).map(market => {
              const session = sessionParts(market, view.sessions?.[market], now)
              return <li key={market} data-open={session.open || undefined}><span>{session.name}</span><b>{session.state}</b>{session.detail && <small>{session.detail}</small>}</li>
            })}</ul>}
          <p className="challenge-zone">날짜와 시각은 KST 기준</p>
        </div>
      </div>
      {challenge.status === 'finalizing' && <p className="data-message" data-state="info" role="status">챌린지 기간이 끝났습니다. 마감 가격으로 최종 결과를 확정하는 중이며, 확정되면 지난 기록에 표시됩니다. 새 거래는 할 수 없습니다.</p>}
      {trading && !view.trading.quotes && <p className="data-message" data-state="info" role="status">{view.trading.reason === 'not-permitted'
        ? '체결에 쓰는 시세의 이용 조건이 확인될 때까지 이 계정에서는 매매할 수 없습니다. 참가와 기존 보유 내역 조회는 그대로 가능합니다.'
        : '서버 시세가 연결되어 있지 않아 지금은 매매할 수 없습니다. 기존 보유 내역은 그대로 유지됩니다.'}</p>}
    </section>

    <section className="panel" aria-labelledby="challenge-holdings">
      <div className="panel-heading"><h2 id="challenge-holdings">보유 종목</h2></div>
      {open.length === 0 ? <p className="state" role="status">보유 종목이 없습니다.{trading ? ' ‘매수·매도’로 첫 거래를 해보세요.' : ''}</p>
        : <ProgressiveList key={challenge.id} rows={open}>{shownRows => <table className="data-table holdings-table">
          <thead><tr><th scope="col">종목</th><th scope="col">수량</th><th scope="col">평균단가</th><th scope="col">현재가</th><th scope="col">매수금액</th><th scope="col">평가금액</th><th scope="col">평가손익</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{shownRows.map(row => <tr key={row.key}>
            <th scope="row"><a href={stockHref(row)}>{ownerName(row) ?? row.name ?? row.symbol}</a><small>{row.market === 'KR' ? '국내' : '미국'} · {row.symbol} · {row.currency}</small></th>
            <td data-label="수량">{quantityText(row.quantity)}주</td>
            <td data-label="평균단가">{formatMoney(row.averageCost, row.currency)}</td>
            <td data-label="현재가">{row.price === null ? (live && !(row.key in prices) ? '조회 중' : '—') : formatMoney(row.price, row.currency)}
              {row.price !== null && quoted[row.key]?.date && <small><time dateTime={quoted[row.key].date!}>{quoted[row.key].date}</time> 기준</small>}</td>
            <td data-label="매수금액">{formatMoney(row.costBasis, row.currency)}</td>
            <td data-label="평가금액">{row.marketValue === null ? '—' : formatMoney(row.marketValue, row.currency)}</td>
            <td data-label="평가손익" className={tone(row.unrealizedPnl)}>{row.unrealizedPnl === null ? '—' : <>{formatMoney(row.unrealizedPnl, row.currency, true)}
              {row.returnPercent !== null && <small>{financialPercent(row.returnPercent, true)}</small>}</>}</td>
            <td className="row-actions">
              {trading && <button type="button" className="button button-sm" onClick={() => openSheet({ stock: picked(row), side: 'buy' })}>매수</button>}
              {trading && <button type="button" className="button button-sm" onClick={() => openSheet({ stock: picked(row), side: 'sell' })}>매도</button>}
              <a className="button button-sm" href={stockHref(row)}>차트 분석</a>
            </td>
          </tr>)}</tbody>
        </table>}</ProgressiveList>}
      {errors.length > 0 && <p className="data-message" data-state="error" role="status">계산에서 제외된 기록 {errors.length}건이 있습니다.</p>}
    </section>

    <OrdersPanel userId={userId} kind="challenge" account={challenge.id} state={orders} />

    <TradeList key={challenge.id} trades={challenge.trades} />

    {challenge.status === 'active' && <section className="panel account-manage" aria-labelledby="challenge-manage">
      <div className="panel-heading"><h2 id="challenge-manage">챌린지 관리</h2></div>
      <button type="button" className="button" onClick={() => setGiveUp(true)}>{challenge.tradeCount === 0 ? '참가 취소' : '중도 포기'}</button>
    </section>}

    {sheet && <Dialog title="챌린지 매매" onClose={() => setSheet(null)}>
      <OrderTypeToggle value={orderType} onChange={setOrderType} />
      {orderType === 'market'
        ? <ChallengeTradeForm challenge={challenge} reserved={{ cash: reservedKrw, shares: stock => orders.data ? reservedShares(orders.data.orders, stock) : 0 }}
          sessions={view.sessions} now={now} initial={sheet} live={live} usdKrw={usdKrw} trading={view.trading} onCancel={() => setSheet(null)} onSave={save} />
        : <LimitOrderForm userId={userId} kind="challenge" account={challenge.id} orders={orders} initial={sheet} live={live} usdKrw={usdKrw}
          holdings={holdings} cash={challenge.cash} markets={challenge.markets} endsAt={challenge.endsAt} onDone={() => setSheet(null)} onCancel={() => setSheet(null)} />}
    </Dialog>}
    {giveUp && challenge.tradeCount === 0 && <Dialog title="챌린지 참가 취소" onClose={() => setGiveUp(false)}>
      <ConfirmForm action="참가 취소" acknowledge="체결 전 참가를 취소합니다. 미체결 주문은 취소되고 예약금은 해제됩니다." messageOf={challengeMessage} onCancel={() => setGiveUp(false)}
        onConfirm={async () => { await abandonChallenge(userId, challenge); setGiveUp(false); toast.success('챌린지 참가를 취소했습니다.') }}>
        <p>지난 기록에 남지 않으며, 바로 새 챌린지에 참가할 수 있습니다. 그사이 주문이 체결되면 취소되지 않고 다시 확인을 요청합니다.</p>
      </ConfirmForm>
    </Dialog>}
    {giveUp && challenge.tradeCount > 0 && <Dialog title="챌린지 중도 포기" onClose={() => setGiveUp(false)}>
      <ConfirmForm action="중도 포기" acknowledge="포기 후에는 이 챌린지에서 더 이상 거래할 수 없고 되돌릴 수 없음을 확인했습니다." messageOf={challengeMessage} onCancel={() => setGiveUp(false)}
        onConfirm={async () => { await abandonChallenge(userId, challenge); setGiveUp(false); toast.success('챌린지를 중도 포기 처리했습니다.') }}>
        <p>지금 챌린지를 종료합니다. 미체결 주문은 취소됩니다. 거래 기록은 지난 기록에 ‘중도 종료’로 보존되고, 남은 보유 종목은 포기한 날(장중이면 그날 장 마감, 장외면 직전 거래일)의 종가로 평가되며, 마감 후 결과가 확정됩니다. 다른 계좌에는 영향이 없습니다.</p>
        <ul className="price-note">
          <li>평가는 포기한 순간의 체결가가 아니라 종가 기준입니다. 포기 이후 마감까지의 가격 변동이 결과에 반영될 수 있습니다.</li>
          <li>프리마켓·애프터마켓에서 매수한 종목이 있으면, 그 매수 이후 처음 마감되는 정규장 종가(다음 정규장 종가일 수 있음)로 평가됩니다.</li>
          <li>해당 종가를 확인하지 못하면 결과 확정이 지연될 수 있고, 이미 확정된 기록은 바뀌지 않습니다.</li>
        </ul>
      </ConfirmForm>
    </Dialog>}
  </>
}

function TradeList({ trades }: { trades: ChallengeData['trades'] }) {
  if (!trades.length) return null
  return <section className="panel" aria-labelledby="challenge-history-list">
    <div className="panel-heading"><h2 id="challenge-history-list">거래 내역</h2><p>{trades.length}건</p></div>
    <ProgressiveList rows={[...trades].reverse()}>{recent => <ul className="transaction-list">{recent.map(tx => <li key={tx.id}><div>
      <span className="num">{kstText(tx.executedAt)}</span> <b className={tx.side === 'buy' ? 'up' : 'down'}>{tx.side === 'buy' ? '매수' : '매도'}</b>{' '}
      {ownerName(tx) ?? tx.name ?? tx.symbol} <span className="num">{quantityText(tx.quantity)}주 @ {formatMoney(tx.price, tx.currency)}</span>
      <small className="num">체결 금액 {won(tx.amountKrw)}{charges(tx) > 0 && ` · 수수료·세금 ${formatMoney(charges(tx), tx.currency)}`}</small>
      <small className="num trade-basis"><span>시세 관측 {kstText(tx.priceObservedAt)}</span>
        {tx.fxRate && <span>USD/KRW {financialRate(tx.fxRate, 'KRW')}</span>}
        <DataSourceInfo label="체결 데이터 출처">
          <p><strong>가격 출처</strong> {tx.priceSource}</p>
          <p><strong>시세 관측</strong> {kstText(tx.priceObservedAt)}</p>
          {tx.fxRate && <p><strong>적용 환율</strong> {financialRate(tx.fxRate, 'KRW')}{tx.fxDate && ` · ${tx.fxDate}`}</p>}
          {tx.fxRate && tx.fxSource && <p><strong>환율 출처</strong> {tx.fxSource}</p>}
        </DataSourceInfo></small>
      {tx.memo && <p className="trade-review">{tx.memo}</p>}
    </div></li>)}</ul>}</ProgressiveList>
  </section>
}

// ---- History ----
function History({ view, userId }: { view: ChallengeView; userId: string }) {
  const [open, setOpen] = useState<string>()
  // Held with its id, so an answer that arrives after another record was opened is never shown under it.
  const [detail, setDetail] = useState<{ id: string; data?: ChallengeData }>()
  // Every press starts a new turn: only the answer to the latest one is shown, also when the same record is reopened.
  const turn = useRef(0)
  const show = (id: string) => {
    const next = open === id ? undefined : id
    const mine = ++turn.current
    setOpen(next); setDetail(undefined)
    if (next) readChallengeDetail(userId, next).then(
      data => { if (turn.current === mine) setDetail({ id: next, data }) },
      () => { if (turn.current === mine) setDetail({ id: next }) })
  }
  if (!view.history.length) return <section className="panel portfolio-empty"><h2>지난 기록이 없습니다</h2><p>끝난 챌린지와 중도 포기한 챌린지가 여기에 보존됩니다.</p></section>
  return <section className="panel" aria-labelledby="challenge-past">
    <div className="panel-heading"><h2 id="challenge-past">지난 기록</h2><p>{view.history.length}건</p></div>
    <ul className="challenge-records">{pastChallenges(view.history).map(item => <li key={item.id}>
      <button type="button" className="challenge-record" aria-expanded={open === item.id} onClick={() => show(item.id)}>
        <span className="challenge-record-head"><strong>{item.weeks}주 · {marketLabels[item.markets]}</strong>
          <b data-status={item.status}>{statusLabels[item.status]}</b>
          <ChevronDown size={16} aria-hidden="true" /></span>
        <small className="num">{periodText(item)}</small>
        <span className="challenge-record-total"><small>최종 자산</small>
          <strong className="num">{item.finalTotal === undefined ? '확정 중' : won(item.finalTotal)}</strong></span>
        <span className={'challenge-record-pnl num ' + tone(item.pnl)}>
          <span><span className="sr-only">수익률 </span><b>{item.returnPercent === undefined ? '—' : financialPercent(item.returnPercent, true)}</b></span>
          <span><span className="sr-only">총손익 </span>{item.pnl === undefined ? '—' : formatMoney(item.pnl, 'KRW', true)}</span>
        </span>
      </button>
      {open === item.id && <div className="challenge-record-detail">
        <dl className="asset-figures">
          <div><dt>초기 투자금</dt><dd className="num">{won(item.principal)}</dd></div>
          <div><dt>거래 횟수</dt><dd className="num">{item.tradeCount}회</dd></div>
        </dl>
        {detail?.id !== item.id ? <LoadingSkeleton message="거래 내역을 불러오는 중입니다." shape="rows" />
          : !detail.data ? <p className="data-message" data-state="error" role="alert">거래 내역을 불러오지 못했습니다.</p> : <>
            {detail.data.result?.positions.length ? <p className="heatmap-meta">최종 평가 기준: {detail.data.result.positions.map(position => `${position.symbol} ${position.tradingDate} ${position.basis === 'quote' ? '체결 시세' : position.basis === 'last-bar' ? '마지막 체결(1분봉)' : '종가'}`).join(', ')}
              {detail.data.result.fx && ` · USD/KRW ${financialRate(detail.data.result.fx.rate, 'KRW')} (${detail.data.result.fx.date})`}. 보유 종목을 매도한 것으로 처리하지 않고 평가만 했습니다.</p> : null}
            {detail.data.trades.length ? <TradeList trades={detail.data.trades} /> : <p className="state" role="status">거래 기록이 없습니다.</p>}
          </>}
      </div>}
    </li>)}</ul>
  </section>
}
