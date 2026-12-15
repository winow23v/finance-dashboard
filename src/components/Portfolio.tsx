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
import { charges, totalsByCurrency, allocation, assetShares, averageAfterBuy, displayShares, displayWeights, buildHoldings, combinedKrw, paperSummary, targetPrice, type Side, type Transaction, type Valued } from '../services/portfolio'
import { liveLabel } from '../services/liveQuotes'
import BenchmarkChart from './BenchmarkChart'
import { dailySnapshot, fixTradeRates, holdReasons, netInvested, usdAtTradeRates } from '../services/benchmark'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialRate, financialPercent } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import { type PickedStock } from './StockPicker'
import { TradeForm } from './portfolio/TradeForm'
import { Dialog } from './Dialog'
import { InfoTip } from './InfoTip'

const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const quantityText = (value: number) => financialNumber(value, value % 1 ? 4 : 0)
/** Where a row's price comes from, for the label line of the narrow card (the wide table keeps it under the price). */
const priceSource = (quote: { date?: string | null; live?: string; delayed?: boolean } | undefined, price: number | null) =>
  price === null || !quote?.date ? undefined : quote.live ? liveLabel(quote.live) : `${quote.date} 종가${quote.delayed ? ' · 지연' : ''}`
const picked = (row: Valued): PickedStock => ({ market: row.market, exchange: row.exchange, symbol: row.symbol, name: row.name ?? row.symbol, currency: row.currency })

// Read-only sample for '샘플 포트폴리오로 둘러보기': fictional trades, priced with the current quotes, never saved.
const sampleTrades: Transaction[] = [
  { id: 'sample-1', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side: 'buy', date: '2026-03-03', quantity: 20, price: 58_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-2', market: 'KR', exchange: 'XKRX', symbol: '000660', name: 'SK하이닉스', side: 'buy', date: '2026-04-01', quantity: 5, price: 190_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-3', market: 'US', exchange: 'XNAS', symbol: 'AAPL', name: 'Apple', side: 'buy', date: '2026-05-04', quantity: 10, price: 200, fee: 0, currency: 'USD', memo: '샘플 거래' },
]

export function Portfolio({ live, userId, usdKrw, usdKrwDate, fxBasis, kospi }: { fxBasis?: FxBasisInfo; live: boolean; userId?: string; usdKrw: number | null; usdKrwDate?: string; kospi?: { date: string; close: number } }) {
  const [account, setAccount] = useState<PortfolioAccount>('real')
  const [preview, setPreview] = useState(false)
  const [startAdd, setStartAdd] = useState(0)
  const view = useMemberPortfolio(userId)
  // Without a signed-in member there is only the read-only sample.
  const sample = preview || !userId
  // A trade sheet asked for from a stock page or the search: the screen switches to the account it was meant for.
  const [queued, setQueued] = useState<QueuedTrade>()
  useEffect(() => {
    const take = () => {
      const next = takeQueuedTrade()
      if (!next) return
      setPreview(false)
      setAccount(next.account ?? 'real')
      setQueued(next)
    }
    take()
    window.addEventListener(tradeQueuedEvent, take)
    return () => window.removeEventListener(tradeQueuedEvent, take)
  }, [])
  const clearQueued = useCallback(() => setQueued(undefined), [])
  useEffect(() => { track('portfolio_view', { account_type: account }) }, [account])
  const ledger = { live, userId, usdKrw, usdKrwDate, fxBasis, kospi }
  const retry = <button type="button" className="button button-sm" onClick={() => { if (userId) void loadPortfolio(userId, true) }}>다시 불러오기</button>
  return <section className="portfolio" aria-label="포트폴리오">
    <div className="segmented account-switch" role="group" aria-label="계좌">
      <button type="button" aria-pressed={!sample && account === 'real'} disabled={!userId} onClick={() => { setPreview(false); setAccount('real') }}>실전 계좌</button>
      <button type="button" aria-pressed={!sample && account === 'paper'} disabled={!userId} onClick={() => { setPreview(false); setAccount('paper') }}>내 모의 계좌</button>
      <button type="button" aria-pressed={sample} onClick={() => setPreview(true)}>샘플 포트폴리오</button>
    </div>
    {sample ? <>
      <div className="data-message portfolio-preview" data-state="info" role="status">
        <p><strong>샘플 포트폴리오 미리보기</strong> · 가상 데이터(거래 3건)를 현재 시세로 평가한 읽기 전용 화면입니다. {userId ? '저장되지 않으며 내 계좌·성과 기록과 무관합니다.' : '내 계좌 기록은 로그인한 뒤 사용할 수 있습니다.'}</p>
        {userId && <div className="member-actions">
          <button type="button" className="button button-primary" onClick={() => { setPreview(false); setStartAdd(value => value + 1) }}><Plus size={16} aria-hidden="true" /> 첫 거래 추가하기</button>
          <button type="button" className="button" onClick={() => setPreview(false)}>샘플 종료</button>
        </div>}
      </div>
      {/* The sample is its own view: no account's card or records belong to it. `account` stays selected for the way back. */}
      <Ledger key="sample" {...ledger} preview={sampleTrades} onPreview={() => setPreview(true)} />
    </> : view.data ? <>
      {view.failed && <p className="data-message" data-state="error" role="alert">최신 내용을 확인하지 못해 마지막으로 불러온 계좌를 표시합니다. {retry}</p>}
      <Ledger key={view.data[account].id} {...ledger} state={view.data[account]} queued={queued} onQueued={clearQueued}
        startAdd={startAdd} onStarted={() => setStartAdd(0)} onPreview={() => setPreview(true)} />
    </> : view.failed ? <section className="panel portfolio-empty">
      <h2>계좌를 불러오지 못했습니다</h2>
      <p>저장된 기록이 없는 것이 아니라 확인하지 못한 상태입니다.</p>
      <div className="member-actions">{retry}</div>
    </section> : <LoadingSkeleton message="계좌를 불러오는 중입니다." shape="rows" />}
  </section>
}

type Sheet = { stock: PickedStock | null; side: Side; trade?: Transaction }

function Ledger({ state, live, userId, usdKrw, usdKrwDate, fxBasis, preview, startAdd, onStarted, onPreview, kospi, queued, onQueued }: {
  fxBasis?: FxBasisInfo; kospi?: { date: string; close: number }; state?: AccountState; live: boolean; userId?: string; usdKrw: number | null; usdKrwDate?: string
  preview?: Transaction[]; startAdd?: number; onStarted?: () => void; onPreview: () => void; queued?: QueuedTrade; onQueued?: () => void
}) {
  const account: PortfolioAccount = state?.kind ?? 'real'
  const paper = account === 'paper'
  const transactions = preview ?? state?.transactions ?? []
  const deposits = state?.cash ?? []
  const principal = principalOf(deposits)
  const { errors, valued, totals, prices, quoted, closes, closeValued } = usePortfolio({ transactions, live, preview: !!preview, asOf: preview ? undefined : kospi?.date })
  const [sheet, setSheet] = useState<Sheet | null>(null)
  useEffect(() => {
    if (!queued || preview || (queued.account ?? 'real') !== account) return
    setSheet({ stock: queued, side: queued.side ?? 'buy' })
    onQueued?.()
  }, [queued, account, preview, onQueued])
  // One request from the preview banner opens the sheet once; switching accounts later must not reopen it.
  useEffect(() => { if (startAdd && !preview) { setSheet({ stock: null, side: 'buy' }); onStarted?.() } }, [startAdd, preview, onStarted])
  const [calculator, setCalculator] = useState<Valued | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'topup' } | { kind: 'deposits' } | { kind: 'reset' } | { kind: 'delete'; trade: Transaction } | null>(null)
  const [chart, setChart] = useState(false)
  const [view, setView] = useState<'krw' | 'split'>('krw')
  const open = valued.filter(row => row.quantity > 0)
  const combined = combinedKrw(totals, usdKrw)
  // Exchange-rate controls and notes only matter while a dollar position is held.
  const usdHeld = open.some(row => row.currency === 'USD')
  const split = usdHeld && view === 'split'
  // Booked profit stays in its own currency: it is never added to the unrealized figure or converted at today's rate.
  const realized = totals.filter(total => transactions.some(tx => tx.side === 'sell' && tx.currency === total.currency))
  // Practice account: the topped-up won pays for both markets (never merged with the real account). Every stored dollar
  // trade carries its own rate, so the rate history is read only for a real trade recorded without one.
  const usdLedger = transactions.some(tx => tx.currency === 'USD')
  const usdTrades = paper && usdLedger
  const unrated = transactions.some(tx => tx.currency === 'USD' && !tx.fxRate)
  const history = usePublicData(unrated && live && !preview ? historyPath('USD/KRW', '1Y') : undefined, 0, parseHistory, undefined, false, historyCache)
  const rates = history?.data?.points ?? (!live && usdKrw ? transactions.map(tx => ({ observationDate: tx.date, rate: usdKrw })) : [])
  const practice = paperSummary(transactions, principal, valued, rates, usdKrw)
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
  const buyingPower = paper ? availableCash(transactions, deposits, rates, today) : null
  // Today's row for the benchmark chart: only a complete valuation of that trading day is recorded.
  // The daily record uses confirmed closes, so an intraday price is never saved as a day's value.
  const closeOpen = closeValued.filter(row => row.quantity > 0)
  const accountValue = paper ? paperSummary(transactions, principal, closeValued, rates, usdKrw).total
    : closeOpen.length && closeOpen.every(row => row.marketValue !== null) ? combinedKrw(totalsByCurrency(closeValued), usdKrw)?.marketValue ?? null : null
  const invested = paper ? { KRW: principal, USD: 0 } : netInvested(buildHoldings(transactions).applied, new Set())
  // Trade-date rates recorded with the trades; a moving one-year window only fills the ones that have none.
  const historyPoints = history?.data?.points
  const book = useMemo(() => {
    const recorded = Object.fromEntries(transactions.flatMap(tx => tx.fxRate && tx.fxDate ? [[tx.date, { rate: tx.fxRate, observationDate: tx.fxDate }]] : []))
    return historyPoints ? fixTradeRates(recorded, transactions, historyPoints) : recorded
  }, [historyPoints, transactions])
  const day = {
    kospi, value: accountValue, invested, usdKrw, usdKrwDate, usdLedger,
    usdAtTrade: !paper && usdLedger ? usdAtTradeRates(buildHoldings(transactions).applied, new Set(), book) : undefined,
    // A day is not recorded without the trade-date rates it needs: still being read, or the read failed.
    ratesLoading: !paper && !history && transactions.some(tx => tx.currency === 'USD' && !book[tx.date]),
    ratesFailed: !paper && !!history && !history.data && transactions.some(tx => tx.currency === 'USD' && !book[tx.date]),
    holdings: open.map(row => ({ name: row.name ?? row.symbol, market: row.market, priceDate: closes[row.key]?.date, loading: !(row.key in closes) })),
  }
  const snapshot = preview ? null : dailySnapshot(day)
  const holds = preview || !kospi ? [] : holdReasons(day)
  const weights = useMemo(() => allocation(valued, usdKrw), [valued, usdKrw])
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
    {sheet && <Dialog title={(paper ? '모의 거래 ' : '거래 ') + (sheet.trade ? '수정' : '추가')} onClose={() => setSheet(null)}>
      <TradeForm initial={sheet} live={live} transactions={transactions}
        usdKrw={usdKrw} deposits={paper ? deposits : undefined} onCancel={() => setSheet(null)} onSave={save} />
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
        <p>지금 계좌를 종료하고 누적 충전 금액 0원의 새 모의 계좌를 만듭니다. 이전 거래와 충전 기록은 새 계좌의 자산과 손익에 합산되지 않으며 화면에서 되돌릴 수 없습니다. 실전 계좌에는 영향이 없습니다.</p>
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
        <button type="button" className="button" onClick={onPreview}>샘플 포트폴리오로 둘러보기</button>
      </div>
    </section>
  </> : <>
    <div className="portfolio-hero">
      <section className="panel hero-card" aria-labelledby={account + '-total'}>
        <header className="side-card-head">
          <h2 id={account + '-total'}><Wallet size={16} strokeWidth={1.75} aria-hidden="true" />{preview ? '샘플 평가금액' : paper ? '모의 계좌 총자산' : '총 평가금액'}</h2>
          {usdHeld && <div className="segmented segmented-sm" role="group" aria-label="통화 보기">
            <button type="button" aria-pressed={view === 'krw'} onClick={() => setView('krw')}>원화 환산</button>
            <button type="button" aria-pressed={view === 'split'} onClick={() => setView('split')}>통화별</button>
          </div>}
        </header>
        {split ? <dl className="currency-totals">{totals.map(total => <div key={total.currency}>
          <dt>{total.currency === 'KRW' ? '원화' : '달러'}</dt>
          <dd><strong className="num">{formatMoney(total.marketValue, total.currency)}</strong>
            <small className="num">매입 <span>{formatMoney(total.costBasis, total.currency)}</span></small>
            <small className={'num ' + tone(total.unrealizedPnl)}>평가손익 <span>{formatMoney(total.unrealizedPnl, total.currency, true)}</span>{total.returnPercent !== null && <> <span>({financialPercent(total.returnPercent, true)})</span></>}</small>
            <small className="num">실현손익 <span>{formatMoney(total.realizedPnl, total.currency, true)}</span>{total.priced < total.open && ` · 시세 미확인 ${total.open - total.priced}종목 제외`}</small></dd>
        </div>)}</dl>
          : (paper ? practice.total !== null : combined && open.length) ? <>
            <strong className="hero-price num">{formatMoney((paper ? practice.total : combined?.marketValue) ?? 0, 'KRW')}</strong>
            {paper && <p className="account-return">계좌 전체 수익률{' '}
              <span className={'num ' + tone(practice.pnl)}>{practice.returnPercent === null ? '—' : financialPercent(practice.returnPercent, true)}</span>
              {' · '}총손익 <span className={'num ' + tone(practice.pnl)}>{formatMoney(practice.pnl ?? 0, 'KRW', true)}</span>
              <InfoTip label="계좌 수익률 계산 기준"><p>총손익 ÷ 누적 충전 금액의 단순 누적 수익률입니다. 추가로 충전하면 누적 충전 금액이 늘어 수익률이 달라집니다.</p>
                {usdLedger && <p>달러 거래는 거래에 기록된 거래일 ECB 기준환율로 현금에 반영하며, 환율 변동 손익이 총손익에 포함됩니다.</p>}</InfoTip></p>}
            {paper && shares && <div className="asset-shares">
              <div className="weight-bar" aria-hidden="true"><span data-asset="stock" style={{ flexGrow: shares.stock }} /><span data-asset="cash" style={{ flexGrow: shares.cash }} /></div>
              <ul aria-label="전체 자산 비중">
                <li><i data-asset="stock" aria-hidden="true" />주식 <b className="num">{shown && financialNumber(shown.stock, 2)}%</b></li>
                <li><i data-asset="cash" aria-hidden="true" />현금 <b className="num">{shown && financialNumber(shown.cash, 2)}%</b></li>
              </ul>
            </div>}
          </> : <p className="side-empty">{live && open.some(row => !(row.key in prices)) ? '시세를 조회하는 중입니다.' : paper ? practice.missingRates ? (history ? `거래일 환율을 확인할 수 없는 달러 거래가 ${practice.missingRates}건 있어 총자산을 계산할 수 없습니다.` : '거래일 환율 조회 중') : practice.unpriced ? `시세 미확인 ${practice.unpriced}종목이 있어 총자산을 계산할 수 없습니다.` : '환율을 확인하지 못해 총자산을 계산할 수 없습니다.'
            : open.length ? '환율을 확인하지 못해 원화 환산을 표시할 수 없습니다. 통화별 보기를 이용하세요.' : '보유 종목이 없습니다.'}</p>}
        {(!split || paper) && <div className="asset-areas">
          {!split && <section aria-labelledby={account + '-stock'}>
            <h3 id={account + '-stock'}>주식{usdHeld && <InfoTip label="원화 환산 기준"><p>달러 종목의 평가금액·매입금액·평가손익은 현재 환율로 환산합니다. 따라서 평가손익과 주식 평가수익률에는 환율 변동 손익이 들어가지 않습니다.</p></InfoTip>}</h3>
            <dl className="asset-figures">
              {paper && <div><dt>주식 평가금액</dt><dd className="num">{!open.length ? formatMoney(0, 'KRW') : combined && !unpriced ? formatMoney(combined.marketValue, 'KRW') : '—'}</dd></div>}
              <div><dt>주식 매입금액</dt><dd className="num">{!open.length ? formatMoney(0, 'KRW') : combined && unpriced < open.length ? formatMoney(combined.costBasis, 'KRW') : '—'}</dd></div>
              <div><dt>주식 평가손익</dt><dd className={'num ' + tone(combined?.unrealizedPnl)}>{combined && open.length > unpriced ? formatMoney(combined.unrealizedPnl, 'KRW', true) : '—'}</dd></div>
              <div><dt>주식 평가수익률</dt><dd className={'num ' + tone(combined?.returnPercent)}>{combined && combined.returnPercent !== null ? financialPercent(combined.returnPercent, true) : '—'}</dd></div>
              {realized.length > 0 && <div><dt>실현손익</dt><dd className="num">{realized.map(total => <span key={total.currency} className={tone(total.realizedPnl)}>{formatMoney(total.realizedPnl, total.currency, true)}</span>)}</dd></div>}
            </dl>
          </section>}
          {paper && <section aria-labelledby={account + '-cash'}>
            <h3 id={account + '-cash'}>현금</h3>
            <dl className="asset-figures">
              <div><dt>주문 가능 현금</dt><dd className="num">{buyingPower === null ? '—' : formatMoney(buyingPower, 'KRW')}</dd></div>
              <div><dt>누적 충전 금액</dt><dd className="num">{formatMoney(principal, 'KRW')}</dd></div>
            </dl>
            <div className="member-actions">{topupButton}
              {deposits.length > 0 && <button type="button" className="button" onClick={() => setDialog({ kind: 'deposits' })}>충전 내역 {deposits.length}건</button>}</div>
          </section>}
        </div>}
        {usdHeld && combined?.rate && <small className="num">USD/KRW {financialRate(combined.rate, 'KRW')} 기준 환산{fxBasis?.observationDate && <> · <FxBasis basis={fxBasis} /> · 현재 평가용</>}</small>}
        {live && open.length > 0 && <p className="heatmap-meta" role="status">
          {liveTimes.length ? `${liveLabel(liveTimes.at(-1)!)} 기준 ${liveTimes.length}종목${priceDates.length ? ' · ' : ''}` : ''}{priceDates.length ? `시세 기준 ${priceDates[0]}${priceDates.length > 1 ? ` ~ ${priceDates.at(-1)}` : ''} 종가` : liveTimes.length ? '' : '시세 확인 전'}
          {unpriced > 0 && ` · 평가 불완전: ${unpriced}종목 시세 미확인(합계에서 제외)`}</p>}
      </section>
      <section className="panel hero-card" aria-labelledby={account + '-weights'}>
        <header className="side-card-head"><h2 id={account + '-weights'}>보유 주식 내 비중</h2>
          <InfoTip label="비중 계산 기준">원화 환산 평가금액 기준입니다. 시세를 확인하지 못한 종목{usdKrw ? '' : '과 달러 자산'}은 제외됩니다.</InfoTip></header>
        {weights.slices.length ? <div className="weights">
          {/* One 100% bar; the list below carries every name and value, so colour is never the only cue. */}
          <div className="weight-bar" role="img" aria-label={'보유 주식 내 비중: ' + weights.slices.map((slice, index) => `${slice.name} ${financialPercent(weightPercents?.[index])}`).join(', ')}>
            {weights.slices.map((slice, index) => <span key={slice.key} data-slice={slice.name === '기타' ? 'rest' : index} style={{ flexGrow: slice.value }}
              title={`${slice.name} ${financialPercent(weightPercents?.[index])} · ${formatMoney(slice.value, 'KRW')}`} />)}
          </div>
          <ul className="weight-legend">{weights.slices.map((slice, index) => <li key={slice.key}>
            <i data-slice={slice.name === '기타' ? 'rest' : index} aria-hidden="true" /><span>{slice.name}</span>
            <small className="num">{formatMoney(slice.value, 'KRW')}</small>
            <b className="num">{financialPercent(weightPercents?.[index])}</b></li>)}</ul>
        </div>: <p className="side-empty">시세가 확인된 보유 종목이 없습니다.</p>}
      </section>
    </div>

    <section className="panel" aria-labelledby={account + '-holdings'}>
      <div className="panel-heading">
        <div><h2 id={account + '-holdings'}>보유 종목</h2>
          {paper && <p>모의 계좌는 실전 자산에 합산하지 않습니다.</p>}</div>
        {!preview && <button type="button" className="button button-primary" onClick={() => setSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" />거래 추가</button>}
      </div>
      {open.length === 0 ? <p className="state" role="status">보유 종목이 없습니다. ‘거래 추가’로 첫 거래를 기록하세요.</p>
        : <table className="data-table holdings-table">
          <thead><tr><th scope="col">종목</th><th scope="col">수량</th><th scope="col">평균단가</th><th scope="col">현재가</th><th scope="col">매입금액</th><th scope="col">평가금액</th><th scope="col">평가손익</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{open.map(row => <tr key={row.key}>
            <th scope="row"><a href={stockHref(row)}>{row.name ?? row.symbol}</a><small>{row.market === 'KR' ? '국내' : '미국'} · {row.symbol} · {row.currency}</small></th>
            <td data-label="수량">{quantityText(row.quantity)}주</td>
            <td data-label="평균단가">{formatMoney(row.averageCost, row.currency)}</td>
            <td data-label="현재가" data-source={priceSource(quoted[row.key], row.price)}>{row.price === null ? (live && !(row.key in prices) ? '조회 중' : '—') : formatMoney(row.price, row.currency)}
              {row.price !== null && quoted[row.key]?.date && (quoted[row.key].live ? <small><time dateTime={quoted[row.key].live}>{liveLabel(quoted[row.key].live!)}</time></small>
                : <small><time dateTime={quoted[row.key].date!}>{quoted[row.key].date}</time> 확정 종가{quoted[row.key].delayed && ' · 공급 지연'}</small>)}</td>
            <td data-label="매입금액">{formatMoney(row.costBasis, row.currency)}</td>
            <td data-label="평가금액">{row.marketValue === null ? '—' : formatMoney(row.marketValue, row.currency)}</td>
            <td data-label="평가손익" className={tone(row.unrealizedPnl)}>{row.unrealizedPnl === null ? '—' : <>{formatMoney(row.unrealizedPnl, row.currency, true)}
              {row.returnPercent !== null && <small>{financialPercent(row.returnPercent, true)}</small>}</>}</td>
            <td className="row-actions">
              <button type="button" className="button button-sm" onClick={() => setCalculator(row)}><Calculator size={15} strokeWidth={1.75} aria-hidden="true" />물타기 계산</button>
              <a className="button button-sm" href={stockHref(row)}>차트 분석</a>
            </td>
          </tr>)}</tbody>
        </table>}
      {errors.length > 0 && <p className="data-message" data-state="error" role="status">계산에서 제외된 기록 {errors.length}건 (보유 수량 초과 매도). 거래 내역에서 매수 기록을 확인하거나 해당 매도를 수정해 주세요.</p>}
    </section>

    {/* The chart stays mounted so the day is recorded; it is drawn only when asked for. */}
    {state && live && transactions.length > 0 && <>
      <div className="member-actions"><button type="button" className="button" aria-expanded={chart} onClick={() => setChart(value => !value)}>차트 분석</button></div>
      <div hidden={!chart}><BenchmarkChart key={state.id} storageKey={'finance.performance.' + state.id} current={snapshot} day={kospi?.date} holds={holds} /></div>
    </>}

    {transactions.length > 0 && <section className="panel" aria-labelledby={account + '-history'}>
      <div className="panel-heading"><h2 id={account + '-history'}>거래 내역 · 복기</h2><p>{transactions.length}건</p></div>
      <ul className="transaction-list">{[...transactions].sort((a, b) => b.date.localeCompare(a.date)).map(tx => <li key={tx.id}>
        <div>
          <span className="num">{tx.date}</span> <b className={tx.side === 'buy' ? 'up' : 'down'}>{tx.side === 'buy' ? '매수' : '매도'}</b>{' '}
          {tx.name ?? tx.symbol} <span className="num">{quantityText(tx.quantity)}주 @ {formatMoney(tx.price, tx.currency)}</span>
          {charges(tx) > 0 && <small className="num">수수료·세금 {formatMoney(charges(tx), tx.currency)}</small>}
          {tx.fxRate && <small className="num">적용 환율 {financialRate(tx.fxRate, 'KRW')} ({tx.fxDate})</small>}
          {(tx.memo || tx.tags?.length) && <p className="trade-review">{tx.memo}{tx.tags?.map(tag => <span key={tag} className="tag">#{tag}</span>)}</p>}
        </div>
        {!preview && <div className="row-actions">
          <button type="button" className="icon-button" aria-label="거래 수정" title="거래 수정"
            onClick={() => setSheet({ stock: { market: tx.market, exchange: tx.exchange, symbol: tx.symbol, name: tx.name ?? tx.symbol, currency: tx.currency }, side: tx.side, trade: tx })}><Pencil size={15} aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label="거래 삭제" title="거래 삭제" onClick={() => setDialog({ kind: 'delete', trade: tx })}><Trash2 size={15} aria-hidden="true" /></button>
        </div>}
      </li>)}</ul>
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
        <label>추가 수량<input type="number" inputMode="decimal" min="0" step="any" value={add.quantity} onChange={event => setAdd({ ...add, quantity: event.target.value })} /></label>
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
