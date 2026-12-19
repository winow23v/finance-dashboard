import { followEntry, href, readEntry, rememberEntry } from '../services/routes'
import { ProgressiveList } from './ui/ProgressiveList'
import { useDisplayCurrency } from './DisplayCurrency'
import { FxBasis, type FxBasisInfo } from './FxBasis'
import { track } from '../services/analytics'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { historyCache, historyPath, parseHistory } from '../services/fxRates'
import { usePublicData } from '../services/usePublicData'
import { Calculator, Pencil, Plus, Trash2, Wallet } from 'lucide-react'
import { takeQueuedTrade, tradeQueuedEvent, useMemberPortfolio, usePortfolio, type PortfolioAccount, type QueuedTrade } from '../storage/usePortfolio'
import { createTrade, deleteTrade, loadPortfolio, principalOf, resetAccount, topUp, updateTrade, type AccountState, type TradeInput } from '../services/portfolioApi'
import { availableCash } from '../services/tradeEntry'
import { ConfirmForm, TopupForm } from './portfolio/AccountDialogs'
import { LoadingSkeleton } from './LoadingSkeleton'
import { toast } from 'sonner'
import { valuationCoverage, charges, allocation, assetShares, averageAfterBuy, displayShares, displayWeights, combinedKrw, paperSummary, targetPrice, type Side, type Transaction, type Valued } from '../services/portfolio'
import { liveLabel } from '../services/liveQuotes'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialRate, financialPercent } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import { type PickedStock } from './StockPicker'
import { TradeForm } from './portfolio/TradeForm'
import { AutoTrading } from './autotrade/AutoTrading'
import { Dialog } from './Dialog'
import { DataSourceInfo, InfoTip } from './InfoTip'
import { LimitOrderForm, OrderTypeToggle, type OrderType } from './orders/LimitOrderForm'
import { OrdersPanel } from './orders/OrdersPanel'
import { useOrders } from './orders/useOrders'
import { reservedShares } from '../services/orders'
import { firstAccount, rememberAccount, rememberedAccount } from '../services/portfolioAccount'
import { ownerName, useSymbolNames } from '../services/symbolNames'
import { useOwnerUsNames, usOwner } from '../services/usOwnerData'
import { closeSource } from '../services/priceBasis'

const accounts = ['real', 'paper'] as const
const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const quantityText = (value: number) => financialNumber(value, value % 1 ? 4 : 0)
/** Where a row's price comes from, for the label line of the narrow card (the wide table keeps it under the price). */
const priceSource = (quote: { date?: string | null; live?: string; delayed?: boolean; source?: string } | undefined, price: number | null) =>
  price === null || !quote?.date ? undefined : quote.live ? liveLabel(quote.live) : `${quote.date} 종가${closeSource(quote.source)}${quote.delayed ? ' · 지연' : ''}`

// Read-only ledger of the internal sample build (VITE_DATA_MODE=sample), shown where there is no member: fictional trades, priced with the current quotes, never saved.
const sampleTrades: Transaction[] = [
  { id: 'sample-1', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side: 'buy', date: '2026-03-03', quantity: 20, price: 58_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-2', market: 'KR', exchange: 'XKRX', symbol: '000660', name: 'SK하이닉스', side: 'buy', date: '2026-04-01', quantity: 5, price: 190_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-3', market: 'US', exchange: 'XNAS', symbol: 'AAPL', name: 'Apple', side: 'buy', date: '2026-05-04', quantity: 10, price: 200, fee: 0, currency: 'USD', memo: '샘플 거래' },
]

export function Portfolio({ live, userId, usdKrw, usdKrwDate, fxBasis, kospi }: { fxBasis?: FxBasisInfo; live: boolean; userId?: string; usdKrw: number | null; usdKrwDate?: string; kospi?: { date: string; close: number } }) {
  // What this visit asked for: a menu link, the history entry, a tab press or a queued trade. Without one the member's
  // last used tab applies, and before that the first account worth showing.
  const [asked, setAccount] = useState<PortfolioAccount | undefined>(() => readEntry('account', accounts))
  // Declared before the queued trade below, which names its own account and wins.
  useEffect(() => followEntry('account', accounts, next => { setAccount(next) }), [])
  const view = useMemberPortfolio(userId)
  const stored = userId ? rememberedAccount(userId) : undefined
  const realTrades = view.data?.real.transactions.length
  const [first, setFirst] = useState<{ userId: string; account: PortfolioAccount }>()
  // Decided once per member, when the ledgers have arrived: a trade recorded later does not move the screen.
  if (userId && realTrades !== undefined && first?.userId !== userId) setFirst({ userId, account: firstAccount(realTrades) })
  const account = asked ?? stored ?? (first?.userId === userId ? first?.account : undefined)
  useEffect(() => { if (userId && asked) rememberAccount(userId, asked) }, [userId, asked])
  // A trade sheet asked for from a stock page or the search: the screen switches to the account it was meant for.
  const [queued, setQueued] = useState<QueuedTrade>()
  useEffect(() => {
    const take = () => {
      const next = takeQueuedTrade()
      if (!next) return
      setAccount(next.account ?? 'real')
      setQueued(next)
    }
    take()
    window.addEventListener(tradeQueuedEvent, take)
    return () => window.removeEventListener(tradeQueuedEvent, take)
  }, [])
  const clearQueued = useCallback(() => setQueued(undefined), [])
  useEffect(() => { if (asked) rememberEntry('account', asked) }, [asked])
  useEffect(() => { if (account) track('portfolio_view', { account_type: account }) }, [account])
  const ledger = { live, userId, usdKrw, usdKrwDate, fxBasis, kospi }
  // Paper auto-trading is the owner's own tool; it sits beside the practice account and never changes it.
  const [auto, setAuto] = useState(false)
  const autoAllowed = live && usOwner() && !!userId
  const retry = <button type="button" className="button button-sm" onClick={() => { if (userId) void loadPortfolio(userId, true) }}>다시 불러오기</button>
  return <section className="portfolio" aria-label="포트폴리오">
    {userId && <div className="segmented account-switch" role="group" aria-label="계좌">
      <button type="button" aria-pressed={!auto && account === 'real'} onClick={() => { setAuto(false); setAccount('real') }}>실전 계좌</button>
      <button type="button" aria-pressed={!auto && account === 'paper'} onClick={() => { setAuto(false); setAccount('paper') }}>내 모의 계좌</button>
      {autoAllowed && <button type="button" aria-pressed={auto} onClick={() => setAuto(true)}>모의 자동매매</button>}
    </div>}
    {auto && autoAllowed && userId ? <AutoTrading userId={userId} />
    : !userId ? import.meta.env.VITE_DATA_MODE === 'sample' ? <Ledger key="sample" {...ledger} preview={sampleTrades} />
      : <section className="panel portfolio-empty"><h2>로그인이 필요합니다</h2><p>내 계좌 기록은 로그인한 뒤 사용할 수 있습니다.</p></section>
    : view.data && account ? <>
      {view.failed && <p className="data-message" data-state="error" role="alert">최신 내용을 확인하지 못해 마지막으로 불러온 계좌를 표시합니다. {retry}</p>}
      <Ledger key={view.data[account].id} {...ledger} state={view.data[account]} loading={view.loading} queued={queued} onQueued={clearQueued} />
    </> : view.failed ? <section className="panel portfolio-empty">
      <h2>계좌를 불러오지 못했습니다</h2>
      <p>저장된 기록이 없는 것이 아니라 확인하지 못한 상태입니다.</p>
      <div className="member-actions">{retry}</div>
    </section> : <LoadingSkeleton message="계좌를 불러오는 중입니다." shape="rows" />}
  </section>
}

type Sheet = { stock: PickedStock | null; side: Side; trade?: Transaction }

function Ledger({ state, loading, live, userId, usdKrw, fxBasis, preview, kospi, queued, onQueued }: {
  fxBasis?: FxBasisInfo; kospi?: { date: string; close: number }; state?: AccountState; loading?: boolean; live: boolean; userId?: string; usdKrw: number | null; usdKrwDate?: string
  preview?: Transaction[]; queued?: QueuedTrade; onQueued?: () => void
}) {
  const account: PortfolioAccount = state?.kind ?? 'real'
  const paper = account === 'paper'
  const transactions = preview ?? state?.transactions ?? []
  const deposits = state?.cash ?? []
  const principal = principalOf(deposits)
  const { holdings, errors, valued, totals, prices, quoted } = usePortfolio({ transactions, live, preview: !!preview, asOf: preview ? undefined : kospi?.date })
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [orderType, setOrderType] = useState<OrderType>('market')
  const closeSheet = () => { setSheet(null); setOrderType('market') }
  const reread = useCallback(() => { if (userId) void loadPortfolio(userId, true) }, [userId])
  // Limit orders belong to the practice account only; the real ledger records trades made elsewhere.
  const orders = useOrders(paper && !preview ? userId : undefined, 'paper', paper ? state?.id : undefined, loading ? undefined : state?.transactions, reread)
  const reservedKrw = orders.data?.reservedKrw ?? 0
  const orderTrades = useMemo(() => new Set((orders.data?.orders ?? []).flatMap(order => order.tradeId ?? [])), [orders.data])
  useEffect(() => {
    if (!queued || preview || (queued.account ?? 'real') !== account) return
    setSheet({ stock: queued, side: queued.side ?? 'buy' })
    onQueued?.()
  }, [queued, account, preview, onQueued])
  const [calculator, setCalculator] = useState<Valued | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'topup' } | { kind: 'deposits' } | { kind: 'reset' } | { kind: 'delete'; trade: Transaction } | null>(null)
  // 원화/달러 is the choice shared with the price lists; 통화별 is a view of this screen only.
  const { primary, setPrimary } = useDisplayCurrency()
  const [byCurrency, setByCurrency] = useState(false)
  const open = valued.filter(row => row.quantity > 0)
  const combined = combinedKrw(totals, usdKrw)
  // Exchange-rate controls and notes only matter while a dollar position is held.
  const usdHeld = open.some(row => row.currency === 'USD')
  const split = usdHeld && byCurrency
  // A display choice only: won totals divided by today's rate. Records, realized profit and returns stay as they are.
  const dollar = !split && primary === 'USD' && !!usdKrw
  const money = (krw: number, signed = false) => dollar ? formatMoney(krw / usdKrw!, 'USD', signed) : formatMoney(krw, 'KRW', signed)
  // Booked profit stays in its own currency: it is never added to the unrealized figure or converted at today's rate.
  const realized = totals.filter(total => transactions.some(tx => tx.side === 'sell' && tx.currency === total.currency))
  // Practice account: the topped-up won pays for both markets (never merged with the real account). Every stored dollar
  // trade carries its own rate, so the rate history is read only for a real trade recorded without one.
  const usdLedger = transactions.some(tx => tx.currency === 'USD')
  const unrated = transactions.some(tx => tx.currency === 'USD' && !tx.fxRate)
  const history = usePublicData(unrated && live && !preview ? historyPath('USD/KRW', '1Y') : undefined, 0, parseHistory, undefined, false, historyCache)
  const rates = history?.data?.points ?? (!live && usdKrw ? transactions.map(tx => ({ observationDate: tx.date, rate: usdKrw })) : [])
  const practice = paperSummary(transactions, principal, valued, rates, usdKrw)
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
  const buyingPower = paper ? availableCash(transactions, deposits, rates, today) : null
  const nameVersion = useSymbolNames()
  useOwnerUsNames(transactions)
  const weights = useMemo(() => allocation(valued.map(row => ({ ...row, name: ownerName(row) ?? row.name })), usdKrw), [valued, usdKrw, nameVersion])
  const shares = practice.total === null ? null : assetShares(practice.holdingsValue ?? 0, practice.cash ?? 0)
  const shown = shares && displayShares(shares)
  const weightPercents = displayWeights(weights.slices.map(slice => slice.value))
  // The dates the shown values are based on, and what is left out of them.
  const priceDates = [...new Set(open.flatMap(row => quoted[row.key]?.live ? [] : quoted[row.key]?.date ?? []))].sort()
  const liveTimes = open.flatMap(row => quoted[row.key]?.live ?? []).sort()
  const unpriced = open.filter(row => row.marketValue === null).length

  // Every write names the account it was made on; the screen changes only after the server confirmed it.
  const save = async (trade: TradeInput, requestId: string) => {
    if (!state || !userId) return
    if (sheet?.trade) await updateTrade(userId, state, sheet.trade.id, trade)
    else await createTrade(userId, state, requestId, trade)
    setSheet(null)
    toast.success(sheet?.trade ? '거래를 수정했습니다.' : '거래를 저장했습니다.')
  }
  const dialogs = <>
    {sheet && <Dialog title={(paper ? '모의 거래 ' : '거래 ') + (sheet.trade ? '수정' : '추가')} onClose={closeSheet}>
      {paper && !sheet.trade && state && userId && <OrderTypeToggle value={orderType} onChange={setOrderType} />}
      {paper && !sheet.trade && state && userId && orderType === 'limit'
        ? <LimitOrderForm userId={userId} kind="paper" account={state.id} orders={orders} initial={sheet} live={live} usdKrw={usdKrw}
          holdings={holdings} cash={practice.cash} onDone={closeSheet} onCancel={closeSheet} />
        : <TradeForm initial={sheet} live={live} transactions={transactions}
          reserved={paper ? { cash: reservedKrw, shares: stock => orders.data ? reservedShares(orders.data.orders, stock) : 0 } : undefined}
          usdKrw={usdKrw} deposits={paper ? deposits : undefined} onCancel={closeSheet} onSave={save} />}
    </Dialog>}
    {dialog?.kind === 'topup' && state && userId && <Dialog title="가상 자금 충전" onClose={() => setDialog(null)}>
      <TopupForm onCancel={() => setDialog(null)} onTopup={async (requestId, amount) => {
        await topUp(userId, state, requestId, amount)
        setDialog(null)
        toast.success(formatMoney(amount, 'KRW') + '을 충전했습니다.')
      }} />
    </Dialog>}
    {dialog?.kind === 'deposits' && <Dialog title="충전 내역" onClose={() => setDialog(null)}>
      <ul className="transaction-list">{[...deposits].reverse().map(entry => <li key={entry.id}>
        <div><span className="num">{entry.date}</span> {entry.kind === 'initial_topup' ? '최초 충전' : '추가 충전'}</div>
        <b className="num">{formatMoney(entry.amount, 'KRW', true)}</b>
      </li>)}</ul>
    </Dialog>}
    {dialog?.kind === 'reset' && state && userId && <Dialog title="모의 계좌 초기화" onClose={() => setDialog(null)}>
      <ConfirmForm action="초기화" acknowledge="거래 내역과 충전 기록이 초기화되는 것을 확인했습니다." onCancel={() => setDialog(null)}
        onConfirm={async () => { await resetAccount(userId, state); setDialog(null); toast.success('모의 계좌를 초기화했습니다.') }}>
        <p>지금 계좌를 종료하고 누적 충전 금액 0원의 새 모의 계좌를 만듭니다. 미체결 주문은 취소됩니다. 이전 거래와 충전 기록은 새 계좌의 자산과 손익에 합산되지 않으며 화면에서 되돌릴 수 없습니다. 실전 계좌에는 영향이 없습니다.</p>
      </ConfirmForm>
    </Dialog>}
    {dialog?.kind === 'delete' && state && userId && <Dialog title="거래 삭제" onClose={() => setDialog(null)}>
      <ConfirmForm action="삭제" onCancel={() => setDialog(null)}
        onConfirm={async () => { await deleteTrade(userId, state, dialog.trade.id); setDialog(null); toast.success('거래를 삭제했습니다.') }}>
        <p><span className="num">{dialog.trade.date}</span> {dialog.trade.name ?? dialog.trade.symbol} {dialog.trade.side === 'buy' ? '매수' : '매도'} <span className="num">{quantityText(dialog.trade.quantity)}주 @ {formatMoney(dialog.trade.price, dialog.trade.currency)}</span> 기록을 삭제합니다.</p>
      </ConfirmForm>
    </Dialog>}
    {calculator && <Dialog title={(calculator.name ?? calculator.symbol) + ' 계산기'} onClose={() => setCalculator(null)}>
      <PositionCalculator holding={calculator} />
    </Dialog>}
  </>
  const topupButton = <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'topup' })}><Plus size={16} aria-hidden="true" />충전</button>

  // Nothing recorded yet: the one action that starts the account instead of three empty cards.
  // The dialogs keep one place in the tree, so an open one survives the switch between these two screens with what it holds.
  const content = !preview && transactions.length === 0 && deposits.length === 0 ? <>
    <section className="panel portfolio-empty" aria-labelledby={account + '-empty'}>
      <Wallet size={28} strokeWidth={1.5} aria-hidden="true" />
      <h2 id={account + '-empty'}>{paper ? '모의 계좌 누적 충전 금액 0원' : '아직 기록한 거래가 없습니다'}</h2>
      <p>{paper ? '가상 자금을 충전한 뒤 매수·매도를 연습할 수 있습니다. 실제 결제는 발생하지 않습니다.' : '매수·매도 기록을 추가하면 보유 종목, 평가손익, 보유 주식 내 비중을 자동으로 계산합니다.'}</p>
      <div className="member-actions">
        {paper ? topupButton : <button type="button" className="button button-primary" onClick={() => setSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" /> 첫 거래 추가하기</button>}
        <a className="text-link" href={href('domestic')}>시세 보러 가기 →</a>
      </div>
    </section>
  </> : <>
    <div className="portfolio-hero">
      <section className="panel hero-card" aria-labelledby={account + '-total'}>
        <header className="side-card-head">
          <h2 id={account + '-total'}><Wallet size={16} strokeWidth={1.75} aria-hidden="true" />{preview ? '샘플 평가금액' : paper ? split ? '통화별 평가금액' : '총자산' : '평가금액'}</h2>
          {(usdKrw || usdHeld) && <div className="segmented segmented-sm" role="group" aria-label="통화 보기">
            <button type="button" aria-pressed={!split && !dollar} onClick={() => { setPrimary('KRW'); setByCurrency(false) }}>원화</button>
            {usdKrw && <button type="button" aria-pressed={dollar} onClick={() => { setPrimary('USD'); setByCurrency(false) }}>달러</button>}
            {usdHeld && <button type="button" aria-pressed={split} onClick={() => setByCurrency(true)}>통화별</button>}
          </div>}
        </header>
        {split ? <dl className="currency-totals">{totals.map(total => <div key={total.currency}>
          <dt>{total.currency === 'KRW' ? '원화' : '달러'}</dt>
          <dd><strong className="num">{valuationCoverage(total.open, total.open - total.priced) === 'none' ? '—' : formatMoney(total.marketValue, total.currency)}</strong>
            <small className="num">매수 <span>{formatMoney(total.openCost, total.currency)}</span></small>
            <small className={'num ' + tone(total.unrealizedPnl)}>평가손익 <span>{formatMoney(total.unrealizedPnl, total.currency, true)}</span>{total.returnPercent !== null && <> <span>({financialPercent(total.returnPercent, true)})</span></>}</small>
            <small className="num">실현손익 <span>{formatMoney(total.realizedPnl, total.currency, true)}</span>{total.priced < total.open && ` · 시세 미확인 ${total.open - total.priced}종목 제외`}</small></dd>
        </div>)}</dl>
          : (paper ? practice.total !== null : combined && open.length && valuationCoverage(open.length, unpriced) !== 'none') ? <>
            <strong className="hero-price num">{money((paper ? practice.total : combined?.marketValue) ?? 0)}</strong>
            {!paper && valuationCoverage(open.length, unpriced) === 'partial' && <small className="num">부분 합계 · 시세 미확인 {unpriced}종목 제외</small>}
            {paper && <p className="account-return">총수익률{' '}
              <span className={'num ' + tone(practice.pnl)}>{practice.returnPercent === null ? '—' : financialPercent(practice.returnPercent, true)}</span>
              {' · '}총손익 <span className={'num ' + tone(practice.pnl)}>{money(practice.pnl ?? 0, true)}</span>
              <InfoTip label="계좌 수익률 계산 기준"><p>총손익 ÷ 누적 충전 금액의 단순 누적 수익률입니다. 추가로 충전하면 누적 충전 금액이 늘어 수익률이 달라집니다.</p>
                {usdLedger && <p>달러 거래는 거래에 기록된 거래일 ECB 기준환율로 현금에 반영하며, 환율 변동 손익이 총손익에 포함됩니다.</p>}</InfoTip></p>}
            {!paper && combined && open.length > unpriced && <p className="account-return">평가수익률{' '}
              <span className={'num ' + tone(combined.unrealizedPnl)}>{combined.returnPercent === null ? '—' : financialPercent(combined.returnPercent, true)}</span>
              {' · '}평가손익 <span className={'num ' + tone(combined.unrealizedPnl)}>{money(combined.unrealizedPnl, true)}</span></p>}
            {paper && shares && <div className="asset-shares">
              <div className="weight-bar" aria-hidden="true"><span data-asset="stock" style={{ flexGrow: shares.stock }} /><span data-asset="cash" style={{ flexGrow: shares.cash }} /></div>
              <ul aria-label="전체 자산 비중">
                <li><i data-asset="stock" aria-hidden="true" />주식 <b className="num">{shown && financialNumber(shown.stock, 2)}%</b></li>
                <li><i data-asset="cash" aria-hidden="true" />현금 <b className="num">{shown && financialNumber(shown.cash, 2)}%</b></li>
              </ul>
            </div>}
          </> : <p className="side-empty">{live && open.some(row => !(row.key in prices)) ? '시세를 조회하는 중입니다.' : paper ? practice.missingRates ? (history ? `거래일 환율을 확인할 수 없는 달러 거래가 ${practice.missingRates}건 있어 총자산을 계산할 수 없습니다.` : '거래일 환율 조회 중') : practice.unpriced ? `시세 미확인 ${practice.unpriced}종목이 있어 총자산을 계산할 수 없습니다.` : '환율을 확인하지 못해 총자산을 계산할 수 없습니다.'
            : open.length && unpriced >= open.length ? `시세 미확인 ${unpriced}종목 · 평가금액을 계산할 수 없습니다.` : open.length ? '환율을 확인하지 못해 원화 환산을 표시할 수 없습니다. 통화별 보기를 이용하세요.' : '보유 종목이 없습니다.'}</p>}
        {(!split || paper) && <div className="asset-areas">
          {!split && <section aria-labelledby={account + '-stock'}>
            <h3 id={account + '-stock'}>주식</h3>
            <dl className="asset-figures">
              {paper && <div><dt>평가금액</dt><dd className="num">{!open.length ? money(0) : combined && !unpriced ? money(combined.marketValue) : '—'}</dd></div>}
              <div><dt>매수금액</dt><dd className="num">{!open.length ? money(0) : combined && combined.openCost !== null ? money(combined.openCost) : '—'}</dd></div>
              {paper && <div><dt>평가손익</dt><dd className={'num ' + tone(combined?.unrealizedPnl)}>{combined && open.length > unpriced ? money(combined.unrealizedPnl, true) : '—'}</dd></div>}
              {paper && <div><dt>평가수익률</dt><dd className={'num ' + tone(combined?.returnPercent)}>{combined && combined.returnPercent !== null ? financialPercent(combined.returnPercent, true) : '—'}</dd></div>}
              {realized.length > 0 && <div><dt>실현손익</dt><dd className="num">{realized.map(total => <span key={total.currency} className={tone(total.realizedPnl)}>{formatMoney(total.realizedPnl, total.currency, true)}</span>)}</dd></div>}
            </dl>
          </section>}
          {paper && <section aria-labelledby={account + '-cash'}>
            <h3 id={account + '-cash'}>현금</h3>
            <dl className="asset-figures">
              <div><dt>누적 충전 금액</dt><dd className="num">{money(principal)}</dd></div>
              <div><dt>보유 현금</dt><dd className="num">{practice.cash === null ? '—' : money(practice.cash)}</dd></div>
              {reservedKrw > 0 && <div><dt>주문 예약금</dt><dd className="num">{money(reservedKrw)}</dd></div>}
              <div><dt>주문 가능 현금</dt><dd className="num">{buyingPower === null ? '—' : money(Math.max(0, buyingPower - reservedKrw))}</dd></div>
            </dl>
            <div className="member-actions">{topupButton}
              {deposits.length > 0 && <button type="button" className="button" onClick={() => setDialog({ kind: 'deposits' })}>충전 내역 {deposits.length}건</button>}</div>
          </section>}
        </div>}
        {dollar && <p className="heatmap-meta">달러 표시는 현재 환율(USD/KRW {financialRate(usdKrw!, 'KRW')}) 환산입니다. 수익률은 원화 기준이며 실현손익·거래 내역은 원래 통화입니다.</p>}
        {(usdHeld || dollar) && combined?.rate && <small className="num fx-applied">USD/KRW {financialRate(combined.rate, 'KRW')}{fxBasis?.delayed && <b className="fx-delayed"> · 갱신 지연(이전 정상값)</b>}
          <InfoTip label="원화 환산 기준">
            {fxBasis?.observationDate && <p><strong>환율</strong> ECB 기준환율 (Frankfurter) · <FxBasis basis={fxBasis} /></p>}
            <p><strong>현재 평가</strong> 달러 종목의 평가금액·매수금액·평가손익은 이 현재 환율로 환산합니다. 따라서 평가손익과 평가수익률에는 환율 변동 손익이 들어가지 않습니다.</p>
            {paper && <p><strong>거래일 환율</strong> 모의 계좌 현금에는 각 거래에 기록된 거래일 ECB 기준환율을 반영하므로 현재 평가 환율과 다를 수 있습니다.</p>}
          </InfoTip></small>}
        {live && open.length > 0 && <p className="heatmap-meta" role="status">
          {liveTimes.length ? `${liveLabel(liveTimes.at(-1)!)} 기준 ${liveTimes.length}종목${priceDates.length ? ' · ' : ''}` : ''}{priceDates.length ? `시세 기준 ${priceDates[0]}${priceDates.length > 1 ? ` ~ ${priceDates.at(-1)}` : ''} 종가` : liveTimes.length ? '' : '시세 확인 전'}
          {unpriced > 0 && ` · 평가 불완전: ${unpriced}종목 시세 미확인(평가금액·평가손익에서 제외, 매수금액에는 포함)`}</p>}
      </section>
      <section className="panel hero-card" aria-labelledby={account + '-weights'}>
        <header className="side-card-head"><h2 id={account + '-weights'}>보유 주식 내 비중</h2>
          <InfoTip label="비중 계산 기준">원화 환산 평가금액 기준입니다. 시세를 확인하지 못한 종목{usdKrw ? '' : '과 달러 자산'}은 제외됩니다.</InfoTip></header>
        {weights.slices.length ? <div className="weights">
          {/* One 100% bar; the list below carries every name and value, so colour is never the only cue. */}
          <div className="weight-bar" role="img" aria-label={'보유 주식 내 비중: ' + weights.slices.map((slice, index) => `${slice.name} ${financialPercent(weightPercents?.[index])}`).join(', ')}>
            {weights.slices.map((slice, index) => <span key={slice.key} data-slice={slice.name === '기타' ? 'rest' : index} style={{ flexGrow: slice.value }}
              title={`${slice.name} ${financialPercent(weightPercents?.[index])} · ${money(slice.value)}`} />)}
          </div>
          <ul className="weight-legend">{weights.slices.map((slice, index) => <li key={slice.key}>
            <i data-slice={slice.name === '기타' ? 'rest' : index} aria-hidden="true" /><span>{slice.name}</span>
            <small className="num">{money(slice.value)}</small>
            <b className="num">{financialPercent(weightPercents?.[index])}</b></li>)}</ul>
        </div>: <p className="side-empty">시세가 확인된 보유 종목이 없습니다.</p>}
      </section>
    </div>

    <section className="panel" aria-labelledby={account + '-holdings'}>
      <div className="panel-heading">
        <div><h2 id={account + '-holdings'}>보유 종목{open.length > 0 && <DataSourceInfo label="보유 종목 시세 기준">
          <p><strong>현재가</strong> 종목별로 확정 일봉 종가 또는 더 최근 거래일의 체결가를 쓰며, 어느 값인지와 기준일·시각은 각 종목의 현재가 아래에 표시합니다.</p>
          <p><strong>공급자</strong> 국내 확정 종가: KRX OPEN API · 미국 확정 종가: Yahoo Finance via yfinance (관리자 계정은 토스증권 Open API 우선, 실패 시 Yahoo) · 최근 체결가: 토스증권 Open API (관리자 계정 전용)</p>
          <p><strong>계산 기준</strong> 평가금액 = 현재가 × 수량. 시세를 확인하지 못한 종목은 평가하지 않습니다.</p>
        </DataSourceInfo>}</h2>
          {paper && <p>모의 계좌는 실전 자산에 합산하지 않습니다.</p>}</div>
        {!preview && open.length > 0 && <button type="button" className="button button-primary" onClick={() => setSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" />거래 추가</button>}
      </div>
      {open.length === 0 ? <div className="state"><p role="status">보유 종목이 없습니다.</p>
        {!preview && <div className="ui-empty-actions">
          <button type="button" className="button button-primary" onClick={() => setSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" />거래 추가</button>
          <a className="text-link" href={href('domestic')}>시세 보러 가기 →</a>
        </div>}
      </div>
        : <ProgressiveList key={account} rows={open}>{shownRows => <table className="data-table holdings-table">
          <thead><tr><th scope="col">종목</th><th scope="col">수량</th><th scope="col">평균단가</th><th scope="col">현재가</th><th scope="col">매수금액</th><th scope="col">평가금액</th><th scope="col">평가손익</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{shownRows.map(row => <tr key={row.key}>
            <th scope="row"><a href={stockHref(row)}>{ownerName(row) ?? row.name ?? row.symbol}</a><small>{row.market === 'KR' ? '국내' : '미국'} · {row.symbol} · {row.currency}</small></th>
            <td data-label="수량">{quantityText(row.quantity)}주</td>
            <td data-label="평균단가">{formatMoney(row.averageCost, row.currency)}</td>
            <td data-label="현재가" data-source={priceSource(quoted[row.key], row.price)}>{row.price === null ? (live && !(row.key in prices) ? '조회 중' : '—') : formatMoney(row.price, row.currency)}
              {row.price !== null && quoted[row.key]?.date && (quoted[row.key].live ? <small><time dateTime={quoted[row.key].live}>{liveLabel(quoted[row.key].live!)}</time></small>
                : <small><time dateTime={quoted[row.key].date!}>{quoted[row.key].date}</time> 확정 종가{closeSource(quoted[row.key].source)}{quoted[row.key].delayed && ' · 공급 지연'}</small>)}</td>
            <td data-label="매수금액">{formatMoney(row.costBasis, row.currency)}</td>
            <td data-label="평가금액">{row.marketValue === null ? '—' : formatMoney(row.marketValue, row.currency)}</td>
            <td data-label="평가손익" className={tone(row.unrealizedPnl)}>{row.unrealizedPnl === null ? '—' : <>{formatMoney(row.unrealizedPnl, row.currency, true)}
              {row.returnPercent !== null && <small>{financialPercent(row.returnPercent, true)}</small>}</>}</td>
            <td className="row-actions">
              <button type="button" className="button button-sm" onClick={() => setCalculator(row)}><Calculator size={15} strokeWidth={1.75} aria-hidden="true" />물타기 계산</button>
              <a className="button button-sm" href={stockHref(row)}>차트 분석</a>
            </td>
          </tr>)}</tbody>
        </table>}</ProgressiveList>}
      {errors.length > 0 && <p className="data-message" data-state="error" role="status">계산에서 제외된 기록 {errors.length}건 (보유 수량 초과 매도). 거래 내역에서 매수 기록을 확인하거나 해당 매도를 수정해 주세요.</p>}
    </section>

    {paper && !preview && state && userId && <OrdersPanel userId={userId} kind="paper" account={state.id} state={orders} />}

    {transactions.length > 0 && <section className="panel" aria-labelledby={account + '-history'}>
      <div className="panel-heading"><h2 id={account + '-history'}>거래 내역 · 복기</h2><p>{transactions.length}건</p></div>
      <ProgressiveList key={account} rows={[...transactions].sort((a, b) => b.date.localeCompare(a.date))}>{recent => <ul className="transaction-list">{recent.map(tx => <li key={tx.id}>
        <div>
          <span className="num">{tx.date}</span> <b className={tx.side === 'buy' ? 'up' : 'down'}>{tx.side === 'buy' ? '매수' : '매도'}</b>{' '}
          {ownerName(tx) ?? tx.name ?? tx.symbol} <span className="num">{quantityText(tx.quantity)}주 @ {formatMoney(tx.price, tx.currency)}</span>
          {charges(tx) > 0 && <small className="num">수수료·세금 {formatMoney(charges(tx), tx.currency)}</small>}
          {tx.fxRate && <small className="num">적용 환율 {financialRate(tx.fxRate, 'KRW')} ({tx.fxDate})</small>}
          {orderTrades.has(tx.id) && <small>지정가 모의 체결</small>}
          {(tx.memo || tx.tags?.length) && <p className="trade-review">{tx.memo}{tx.tags?.map(tag => <span key={tag} className="tag">#{tag}</span>)}</p>}
        </div>
        {!preview && <div className="row-actions">
          <button type="button" className="icon-button" aria-label="거래 수정" title="거래 수정"
            onClick={() => setSheet({ stock: { market: tx.market, exchange: tx.exchange, symbol: tx.symbol, name: tx.name ?? tx.symbol, currency: tx.currency }, side: tx.side, trade: tx })}><Pencil size={15} aria-hidden="true" /></button>
          {!orderTrades.has(tx.id) && <button type="button" className="icon-button" aria-label="거래 삭제" title="거래 삭제" onClick={() => setDialog({ kind: 'delete', trade: tx })}><Trash2 size={15} aria-hidden="true" /></button>}
        </div>}
      </li>)}</ul>}</ProgressiveList>
      <p className="heatmap-meta">{paper ? '배당과 환전 수수료는 반영하지 않는 연습용 계산입니다.' : '배당·환전 손익은 반영하지 않는 기록용 계산입니다.'}</p>
    </section>}

    {paper && <section className="panel account-manage" aria-labelledby="paper-manage">
      <div className="panel-heading"><h2 id="paper-manage">계좌 관리</h2></div>
      <button type="button" className="button button-sm" onClick={() => setDialog({ kind: 'reset' })}>모의 계좌 초기화</button>
    </section>}
  </>
  return <>{content}{dialogs}</>
}

/** Averaging-down and target-price helper for one holding: plain arithmetic, no recommendation. */
function PositionCalculator({ holding }: { holding: Valued }) {
  const [add, setAdd] = useState({ quantity: '', price: holding.price ? String(holding.price) : '' })
  const [target, setTarget] = useState('10')
  const average = averageAfterBuy(holding.quantity, holding.averageCost, Number(add.quantity), Number(add.price))
  const goal = targetPrice(average ?? holding.averageCost, Number(target))
  const currency = holding.currency
  return <div className="calculator">
    <dl className="calc-facts">
      <div><dt>보유</dt><dd className="num">{quantityText(holding.quantity)}주</dd></div>
      <div><dt>평균단가</dt><dd className="num">{formatMoney(holding.averageCost, currency)}</dd></div>
      <div><dt>현재가</dt><dd className="num">{holding.price === null ? '—' : formatMoney(holding.price, currency)}</dd></div>
    </dl>
    <fieldset><legend>추가 매수 시 평균단가</legend>
      <div className="trade-grid">
        <label>추가 수량 (주)<input type="number" inputMode="decimal" min="0" step="any" value={add.quantity} onChange={event => setAdd({ ...add, quantity: event.target.value })} /></label>
        <label>매수 단가<input type="number" inputMode="decimal" min="0" step="any" value={add.price} onChange={event => setAdd({ ...add, price: event.target.value })} /></label>
      </div>
      <p className="calc-result" aria-live="polite">{average === null ? '추가 수량과 단가를 입력하세요.'
        : <>예상 평균단가 <strong className="num">{formatMoney(average, currency)}</strong> <small className={'num ' + tone(average - holding.averageCost)}>({financialPercent((average - holding.averageCost) / holding.averageCost * 100, true)})</small></>}</p>
    </fieldset>
    <fieldset><legend>목표 수익률 도달 가격</legend>
      <label>목표 수익률(%)<input type="number" inputMode="decimal" step="any" value={target} onChange={event => setTarget(event.target.value)} /></label>
      <p className="calc-result" aria-live="polite">{goal === null ? '목표 수익률을 확인하세요.'
        : <>{average !== null ? '추가 매수 후 ' : ''}목표가 <strong className="num">{formatMoney(goal, currency)}</strong>
          {holding.price !== null && <small className="num"> · 현재가 대비 {financialPercent((goal - holding.price) / holding.price * 100, true)}</small>}</>}</p>
    </fieldset>
    <p className="heatmap-meta">수수료·세금을 제외한 단순 계산이며 매매 권유가 아닙니다.</p>
  </div>
}
