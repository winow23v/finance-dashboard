import { FxBasis, type FxBasisInfo } from './FxBasis'
import { track } from '../services/analytics'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { historyCache, historyPath, parseHistory } from '../services/fxRates'
import { usePublicData } from '../services/usePublicData'
import { Calculator, Plus, Trash2, Wallet } from 'lucide-react'
import { guestPreferences } from '../storage/guestStorage'
import { takeQueuedTrade, usePortfolio, type PortfolioAccount } from '../storage/usePortfolio'
import { toast } from 'sonner'
import { removeRecord, totalsByCurrency, allocation, averageAfterBuy, buildHoldings, combinedKrw, paperSummary, parseTags, targetPrice, type Side, type Transaction, type Valued } from '../services/portfolio'
import { liveLabel } from '../services/liveQuotes'
import BenchmarkChart from './BenchmarkChart'
import { dailySnapshot, fixTradeRates, holdReasons, netInvested, parseTradeRates, usdAtTradeRates } from '../services/benchmark'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialRate, financialPercent } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import { StockPicker, type PickedStock } from './StockPicker'
import { Dialog } from './Dialog'
import { InfoTip } from './InfoTip'

// Local calendar date (toISOString would give the UTC date, a day behind before 09:00 KST).
const today = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) }
const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const quantityText = (value: number) => financialNumber(value, value % 1 ? 4 : 0)
const defaultSeed = 10_000_000
const seedKey = (userId?: string) => 'finance.portfolio.paper.seed' + (userId ? '.' + userId : '')
let sequence = 0

type Draft = { side: Side; date: string; quantity: string; price: string; fee: string; memo: string; tags: string }
const emptyDraft = (): Draft => ({ side: 'buy', date: today(), quantity: '', price: '', fee: '', memo: '', tags: '' })
const picked = (row: Valued): PickedStock => ({ market: row.market, exchange: row.exchange, symbol: row.symbol, name: row.name ?? row.symbol, currency: row.currency })

// Read-only sample for '샘플 포트폴리오로 둘러보기': fictional trades, priced with the current quotes, never saved.
const sampleTrades: Transaction[] = [
  { id: 'sample-1', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side: 'buy', date: '2026-03-03', quantity: 20, price: 58_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-2', market: 'KR', exchange: 'XKRX', symbol: '000660', name: 'SK하이닉스', side: 'buy', date: '2026-04-01', quantity: 5, price: 190_000, fee: 0, currency: 'KRW', memo: '샘플 거래' },
  { id: 'sample-3', market: 'US', exchange: 'XNAS', symbol: 'AAPL', name: 'Apple', side: 'buy', date: '2026-05-04', quantity: 10, price: 200, fee: 0, currency: 'USD', memo: '샘플 거래' },
]

export function Portfolio({ live, storage, userId, usdKrw, usdKrwDate, fxBasis, kospi }: { fxBasis?: FxBasisInfo; live: boolean; storage: 'account' | 'browser'; userId?: string; usdKrw: number | null; usdKrwDate?: string; kospi?: { date: string; close: number } }) {
  const [account, setAccount] = useState<PortfolioAccount>('real')
  const [preview, setPreview] = useState(false)
  const [startAdd, setStartAdd] = useState(0)
  useEffect(() => { track('portfolio_view', { account_type: account }) }, [account])
  return <section className="portfolio" aria-label="포트폴리오">
    <div className="segmented account-switch" role="group" aria-label="계좌">
      <button type="button" aria-pressed={account === 'real' && !preview} onClick={() => { setPreview(false); setAccount('real') }}>실전 계좌</button>
      <button type="button" aria-pressed={account === 'paper' && !preview} onClick={() => { setPreview(false); setAccount('paper') }}>내 모의 계좌</button>
      <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>샘플 포트폴리오</button>
    </div>
    {preview && <div className="data-message portfolio-preview" data-state="info" role="status">
      <p><strong>샘플 포트폴리오 미리보기</strong> · 가상 데이터(거래 3건)를 현재 시세로 평가한 읽기 전용 화면입니다. 저장되지 않으며 내 계좌·성과 기록과 무관합니다.</p>
      <div className="member-actions">
        <button type="button" className="button button-primary" onClick={() => { setPreview(false); setStartAdd(value => value + 1) }}><Plus size={16} aria-hidden="true" /> 첫 거래 추가하기</button>
        <button type="button" className="button" onClick={() => setPreview(false)}>샘플 종료</button>
      </div>
    </div>}
    {/* The sample is its own view: no account's card, seed money or storage key belongs to it. `account` stays selected for the way back. */}
    <Ledger key={preview ? 'sample' : account + (userId ?? '')} account={preview ? 'real' : account} live={live} storage={storage} userId={userId} usdKrw={usdKrw} usdKrwDate={usdKrwDate} fxBasis={fxBasis}
      preview={preview ? sampleTrades : undefined} kospi={kospi} startAdd={startAdd} onStarted={() => setStartAdd(0)} onPreview={() => setPreview(true)} />
  </section>
}

function Ledger({ account, live, storage, userId, usdKrw, usdKrwDate, fxBasis, preview, startAdd, onStarted, onPreview, kospi }: {
  fxBasis?: FxBasisInfo; kospi?: { date: string; close: number }; account: PortfolioAccount; live: boolean; storage: 'account' | 'browser'; userId?: string; usdKrw: number | null; usdKrwDate?: string
  preview?: Transaction[]; startAdd: number; onStarted: () => void; onPreview: () => void
}) {
  const { transactions, setTransactions, saveError, unreadable, errors, valued, totals, prices, quoted, closes, closeValued } = usePortfolio({ account, userId, live, preview, asOf: preview ? undefined : kospi?.date })
  // Arriving from a stock page's "거래 기록" opens the sheet with that stock (real account only).
  const [sheet, setSheet] = useState<{ stock: PickedStock | null; side: Side } | null>(null)
  useEffect(() => {
    const queued = account === 'real' && !preview ? takeQueuedTrade() : null
    if (queued) setSheet({ stock: queued, side: 'buy' })
  }, [account, preview])
  // One request from the preview banner opens the sheet once; switching accounts later must not reopen it.
  useEffect(() => { if (startAdd && !preview) { setSheet({ stock: null, side: 'buy' }); onStarted() } }, [startAdd, preview, onStarted])
  const [calculator, setCalculator] = useState<Valued | null>(null)
  const [view, setView] = useState<'krw' | 'split'>('krw')
  const [seed, setSeed] = useState(() => {
    const stored = guestPreferences.load(seedKey(userId))
    return typeof stored === 'number' && stored > 0 ? stored : defaultSeed
  })
  const open = valued.filter(row => row.quantity > 0)
  const combined = combinedKrw(totals, usdKrw)
  const paper = account === 'paper'
  // Practice account: one KRW seed pays for both markets (never merged with the real account). USD trades convert at
  // the reference rate of the trade date, so the one-year rate history is read only when such a trade exists.
  const usdLedger = transactions.some(tx => tx.currency === 'USD')
  const usdTrades = paper && usdLedger
  // Both accounts need trade-date rates: the practice cash, and the money flows of the real account's benchmark.
  const history = usePublicData(usdLedger && live && !preview || usdTrades && live ? historyPath('USD/KRW', '1Y') : undefined, 0, parseHistory, undefined, false, historyCache)
  const rates = history?.data?.points ?? (!live && usdKrw ? transactions.map(tx => ({ observationDate: tx.date, rate: usdKrw })) : [])
  const practice = paperSummary(transactions, seed, valued, rates, usdKrw)
  // Today's row for the benchmark chart: only a complete valuation of that trading day is recorded.
  // The daily record uses confirmed closes, so an intraday price is never saved as a day's value.
  const closeOpen = closeValued.filter(row => row.quantity > 0)
  const accountValue = paper ? paperSummary(transactions, seed, closeValued, rates, usdKrw).total
    : closeOpen.length && closeOpen.every(row => row.marketValue !== null) ? combinedKrw(totalsByCurrency(closeValued), usdKrw)?.marketValue ?? null : null
  const invested = paper ? { KRW: seed, USD: 0 } : netInvested(buildHoldings(transactions).applied, new Set())
  // Trade-date rates are kept once fixed, so a moving one-year window cannot change an old flow.
  const bookKey = 'finance.portfolio.tradefx.' + account + (userId ? '.' + userId : '')
  const [storedBook] = useState(() => parseTradeRates(guestPreferences.load(bookKey)))
  const historyPoints = history?.data?.points
  const book = useMemo(() => historyPoints ? fixTradeRates(storedBook, transactions, historyPoints) : storedBook, [storedBook, transactions, historyPoints])
  useEffect(() => { if (!preview && book !== storedBook) guestPreferences.save(bookKey, book) }, [preview, book, storedBook, bookKey])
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
  const saveSeed = (value: number) => { setSeed(value); guestPreferences.save(seedKey(userId), value) }
  const weights = useMemo(() => allocation(valued, usdKrw), [valued, usdKrw])
  // The dates the shown values are based on, and what is left out of them.
  const priceDates = [...new Set(open.flatMap(row => quoted[row.key]?.live ? [] : quoted[row.key]?.date ?? []))].sort()
  const liveTimes = open.flatMap(row => quoted[row.key]?.live ?? []).sort()
  const unpriced = open.filter(row => row.marketValue === null).length

  // First visit (no trades at all): two clear actions instead of three empty cards.
  if (!preview && transactions.length === 0 && !sheet) return <section className="panel portfolio-empty" aria-labelledby={account + '-empty'}>
    <Wallet size={28} strokeWidth={1.5} aria-hidden="true" />
    <h2 id={account + '-empty'}>{account === 'paper' ? '모의 계좌가 비어 있습니다' : '아직 기록한 거래가 없습니다'}</h2>
    <p>매수·매도 기록을 추가하면 보유 종목, 평가손익, 종목 비중을 자동으로 계산합니다.</p>
    <div className="member-actions">
      <button type="button" className="button button-primary" onClick={() => setSheet({ stock: null, side: 'buy' })}><Plus size={16} aria-hidden="true" /> 첫 거래 추가하기</button>
      <button type="button" className="button" onClick={onPreview}>샘플 포트폴리오로 둘러보기</button>
    </div>
    {account === 'paper' && <SeedField seed={seed} onChange={saveSeed} />}
  </section>

  return <>
    {saveError && <p className="data-message" data-state="error" role="alert">브라우저 저장소에 저장하지 못했습니다. 새로고침하면 입력이 사라질 수 있습니다.</p>}
    <div className="portfolio-hero">
      <section className="panel hero-card" aria-labelledby={account + '-total'}>
        <header className="side-card-head">
          <h2 id={account + '-total'}><Wallet size={16} strokeWidth={1.75} aria-hidden="true" />{preview ? '샘플 평가금액' : paper ? '모의 계좌 총자산' : '총 평가금액'}</h2>
          <div className="segmented segmented-sm" role="group" aria-label="통화 보기">
            <button type="button" aria-pressed={view === 'krw'} onClick={() => setView('krw')}>원화 환산</button>
            <button type="button" aria-pressed={view === 'split'} onClick={() => setView('split')}>통화별</button>
          </div>
        </header>
        {view === 'krw' ? (paper ? practice.total !== null : combined && open.length) ? <>
          <strong className="hero-price num">{formatMoney((paper ? practice.total : combined?.marketValue) ?? 0, 'KRW')}</strong>
          {paper ? <p className={'num ' + tone(practice.pnl)}>총손익 {formatMoney(practice.pnl ?? 0, 'KRW', true)}{practice.returnPercent !== null && ` (${financialPercent(practice.returnPercent, true)})`}</p>
            : combined && <p className={'num ' + tone(combined.unrealizedPnl)}>평가손익(미실현) {formatMoney(combined.unrealizedPnl, 'KRW', true)}{combined.returnPercent !== null && ` (${financialPercent(combined.returnPercent, true)})`}</p>}
          <small className="num">{combined?.rate ? `USD/KRW ${financialRate(combined.rate, 'KRW')} 기준 환산` : '원화 자산만 포함'}</small>
          {paper && <dl className="paper-money">
            <div><dt>시드머니</dt><dd className="num">{formatMoney(seed, 'KRW')}</dd></div>
            <div><dt>잔여 현금</dt><dd className="num">{formatMoney(practice.cash ?? 0, 'KRW')}</dd></div>
            <div><dt>보유 종목 평가금액</dt><dd className="num">{formatMoney(practice.holdingsValue ?? 0, 'KRW')}</dd></div>
          </dl>}
          {combined?.rate && fxBasis?.observationDate && <small><FxBasis basis={fxBasis} /> · 현재 평가용</small>}
          {usdTrades && <small>달러 거래는 거래일 ECB 기준환율로 현금에 반영합니다. 환율 변동 손익이 총손익에 포함됩니다.</small>}
        </> : <p className="side-empty">{paper ? practice.missingRates ? (history ? `거래일 환율을 확인할 수 없는 달러 거래가 ${practice.missingRates}건 있어 총손익을 계산할 수 없습니다.` : '거래일 환율 조회 중') : practice.unpriced ? `시세 미확인 ${practice.unpriced}종목이 있어 총손익을 계산할 수 없습니다.` : '환율을 확인하지 못해 총손익을 계산할 수 없습니다.'
          : open.length ? '환율을 확인하지 못해 원화 환산을 표시할 수 없습니다. 통화별 보기를 이용하세요.' : '보유 종목이 없습니다.'}</p>
          : <dl className="currency-totals">{totals.map(total => <div key={total.currency}>
            <dt>{total.currency === 'KRW' ? '원화' : '달러'}</dt>
            <dd><strong className="num">{formatMoney(total.marketValue, total.currency)}</strong>
              <small className={'num ' + tone(total.unrealizedPnl)}>{formatMoney(total.unrealizedPnl, total.currency, true)}{total.returnPercent !== null && ` (${financialPercent(total.returnPercent, true)})`}</small>
              <small className="num">실현 {formatMoney(total.realizedPnl, total.currency, true)}{total.priced < total.open && ` · 시세 미확인 ${total.open - total.priced}종목 제외`}</small></dd>
          </div>)}{!totals.length && <p className="side-empty">보유 종목이 없습니다.</p>}</dl>}
        {live && open.length > 0 && <p className="heatmap-meta" role="status">
          {liveTimes.length ? `${liveLabel(liveTimes.at(-1)!)} 기준 ${liveTimes.length}종목${priceDates.length ? ' · ' : ''}` : ''}{priceDates.length ? `시세 기준 ${priceDates[0]}${priceDates.length > 1 ? ` ~ ${priceDates.at(-1)}` : ''} 종가` : liveTimes.length ? '' : '시세 확인 전'}
          {unpriced > 0 && ` · 평가 불완전: ${unpriced}종목 시세 미확인(합계에서 제외)`}</p>}
        {paper && <SeedField seed={seed} onChange={saveSeed} />}
      </section>
      <section className="panel hero-card" aria-labelledby={account + '-weights'}>
        <header className="side-card-head"><h2 id={account + '-weights'}>종목 비중</h2>
          <InfoTip label="비중 계산 기준">원화 환산 평가금액 기준입니다. 시세를 확인하지 못한 종목{usdKrw ? '' : '과 달러 자산'}은 제외됩니다.</InfoTip></header>
        {weights.slices.length ? <div className="weights">
          {/* One 100% bar; the list below carries every name and value, so colour is never the only cue. */}
          <div className="weight-bar" role="img" aria-label={'종목 비중: ' + weights.slices.map(slice => `${slice.name} ${financialPercent(slice.value / weights.total * 100)}`).join(', ')}>
            {weights.slices.map((slice, index) => <span key={slice.key} data-slice={slice.name === '기타' ? 'rest' : index} style={{ flexGrow: slice.value }}
              title={`${slice.name} ${financialPercent(slice.value / weights.total * 100)} · ${formatMoney(slice.value, 'KRW')}`} />)}
          </div>
          <ul className="weight-legend">{weights.slices.map((slice, index) => <li key={slice.key}>
            <i data-slice={slice.name === '기타' ? 'rest' : index} aria-hidden="true" /><span>{slice.name}</span>
            <small className="num">{formatMoney(slice.value, 'KRW')}</small>
            <b className="num">{financialPercent(slice.value / weights.total * 100)}</b></li>)}</ul>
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
          <thead><tr><th scope="col">종목</th><th scope="col">수량</th><th scope="col">평균단가</th><th scope="col">현재가</th><th scope="col">평가금액</th><th scope="col">손익</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{open.map(row => <tr key={row.key}>
            <th scope="row"><a href={stockHref(row)}>{row.name ?? row.symbol}</a><small>{row.market === 'KR' ? '국내' : '미국'} · {row.symbol}</small></th>
            <td data-label="수량">{quantityText(row.quantity)}주</td>
            <td data-label="평균단가">{formatMoney(row.averageCost, row.currency)}</td>
            <td data-label="현재가">{row.price === null ? (live && !(row.key in prices) ? '조회 중' : '—') : formatMoney(row.price, row.currency)}
              {row.price !== null && quoted[row.key]?.date && (quoted[row.key].live ? <small><time dateTime={quoted[row.key].live}>{liveLabel(quoted[row.key].live!)}</time></small>
                : <small><time dateTime={quoted[row.key].date!}>{quoted[row.key].date}</time> 종가{quoted[row.key].delayed && ' · 공급 지연'}</small>)}</td>
            <td data-label="평가금액">{row.marketValue === null ? '—' : formatMoney(row.marketValue, row.currency)}</td>
            <td data-label="손익" className={tone(row.unrealizedPnl)}>{row.unrealizedPnl === null ? '—' : <>{formatMoney(row.unrealizedPnl, row.currency, true)}
              {row.returnPercent !== null && <small>{financialPercent(row.returnPercent, true)}</small>}</>}</td>
            <td className="row-actions">
              {!preview && <button type="button" className="button button-sm" onClick={() => setSheet({ stock: picked(row), side: 'buy' })}>추가 거래</button>}
              <button type="button" className="icon-button" aria-label={(row.name ?? row.symbol) + ' 평균단가·목표가 계산'} title="평균단가·목표가 계산"
                onClick={() => setCalculator(row)}><Calculator size={16} strokeWidth={1.75} aria-hidden="true" /></button>
            </td>
          </tr>)}</tbody>
        </table>}
      {errors.length + unreadable > 0 && <p className="data-message" data-state="error" role="status">계산에서 제외된 기록 {errors.length + unreadable}건 (보유 수량 초과 매도, 중복 저장 또는 읽을 수 없는 값). 저장된 원장은 그대로 둡니다.</p>}
    </section>

    {!preview && live && transactions.length > 0 && <BenchmarkChart key={account + (userId ?? '')} storageKey={'finance.portfolio.snapshots.' + account + (userId ? '.' + userId : '')} current={snapshot} day={kospi?.date} holds={holds} />}

    {transactions.length > 0 && <section className="panel" aria-labelledby={account + '-history'}>
      <div className="panel-heading"><h2 id={account + '-history'}>거래 내역 · 복기</h2><p>{transactions.length}건</p></div>
      <ul className="transaction-list">{[...transactions].sort((a, b) => b.date.localeCompare(a.date)).map((tx, index) => <li key={tx.id + ':' + index}>
        <div>
          <span className="num">{tx.date}</span> <b className={tx.side === 'buy' ? 'up' : 'down'}>{tx.side === 'buy' ? '매수' : '매도'}</b>{' '}
          {tx.name ?? tx.symbol} <span className="num">{quantityText(tx.quantity)}주 @ {formatMoney(tx.price, tx.currency)}</span>
          {tx.fee > 0 && <small className="num">수수료 {formatMoney(tx.fee, tx.currency)}</small>}
          {(tx.memo || tx.tags?.length) && <p className="trade-review">{tx.memo}{tx.tags?.map(tag => <span key={tag} className="tag">#{tag}</span>)}</p>}
        </div>
        {!preview && <button type="button" className="icon-button" aria-label="거래 삭제" title="거래 삭제" onClick={() => setTransactions(previous => removeRecord(previous, tx))}><Trash2 size={15} aria-hidden="true" /></button>}
      </li>)}</ul>
      <p className="heatmap-meta">{paper ? '세금·배당·추가 입출금은 반영하지 않는 연습용 계산입니다.' : '세금·배당·환전 손익은 반영하지 않는 기록용 계산입니다.'}</p>
    </section>}

    {sheet && <Dialog title={paper ? '모의 거래 추가' : '거래 추가'} onClose={() => setSheet(null)}>
      <TradeForm initial={sheet} live={live} transactions={transactions} onSave={tx => {
        const saved = setTransactions(previous => [...previous, tx]); setSheet(null)
        // The message states what the browser storage actually did.
        if (preview) return
        if (saved) toast.success('거래를 저장했습니다.')
        else toast.error('거래를 이 브라우저에 저장하지 못했습니다. 저장 공간을 확인한 뒤 다시 기록해 주세요.', { duration: 8000 })
      }} />
    </Dialog>}
    {calculator && <Dialog title={(calculator.name ?? calculator.symbol) + ' 계산기'} onClose={() => setCalculator(null)}>
      <PositionCalculator holding={calculator} />
    </Dialog>}
  </>
}

/** Seed amount with thousands separators on screen and a plain number in storage. */
function SeedField({ seed, onChange }: { seed: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(() => seed.toLocaleString('ko-KR'))
  return <label className="seed-field">시드머니(원)<input type="text" inputMode="numeric" value={text}
    onChange={event => {
      const digits = event.target.value.replace(/\D/g, '').slice(0, 15)
      setText(digits ? Number(digits).toLocaleString('ko-KR') : '')
      if (Number(digits) > 0) onChange(Number(digits))
    }} /></label>
}

function TradeForm({ initial, live, transactions, onSave }: { initial: { stock: PickedStock | null; side: Side }; live: boolean; transactions: Transaction[]; onSave: (tx: Transaction) => void }) {
  const [form, setForm] = useState<Draft>(() => ({ ...emptyDraft(), side: initial.side }))
  const [stock, setStock] = useState<PickedStock | null>(initial.stock)
  const [message, setMessage] = useState('')
  const quantity = Number(form.quantity), price = Number(form.price), fee = Number(form.fee || 0)
  const estimate = form.quantity && form.price && quantity > 0 && price >= 0 && fee >= 0 ? quantity * price + (form.side === 'buy' ? fee : -fee) : null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!stock) { setMessage('종목을 검색해 선택해 주세요.'); return }
    const tags = parseTags(form.tags)
    const tx: Transaction = { id: 'tx' + Date.now() + '-' + sequence++, market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name: stock.name,
      side: form.side, date: form.date, quantity, price, fee, currency: stock.currency,
      ...(form.memo.trim() ? { memo: form.memo.trim().slice(0, 120) } : {}), ...(tags.length ? { tags } : {}) }
    const check = buildHoldings([...transactions, tx]).errors.find(error => error.id === tx.id)
    if (check) { setMessage(check.reason === 'oversell' ? '보유 수량보다 많이 매도할 수 없습니다.' : '수량·가격·수수료·날짜를 확인해 주세요.'); return }
    onSave(tx)
  }
  const field = (key: keyof Draft) => ({ value: form[key], onChange: (event: { target: { value: string } }) => setForm(previous => ({ ...previous, [key]: event.target.value })) })
  return <form className="trade-form" onSubmit={submit}>
    <div className="segmented segmented-lg side-toggle" role="group" aria-label="매수 또는 매도">
      <button type="button" data-side="buy" aria-pressed={form.side === 'buy'} onClick={() => setForm({ ...form, side: 'buy' })}>매수</button>
      <button type="button" data-side="sell" aria-pressed={form.side === 'sell'} onClick={() => setForm({ ...form, side: 'sell' })}>매도</button>
    </div>
    <StockPicker value={stock} onPick={setStock} live={live} />
    <div className="trade-grid">
      <label>거래일<input type="date" required max={today()} {...field('date')} /></label>
      <label>수량<input type="number" required min="0" step="any" inputMode="decimal" placeholder="0" {...field('quantity')} /></label>
      <label>단가{stock && ` (${stock.currency})`}<input type="number" required min="0" step="any" inputMode="decimal" placeholder="0" {...field('price')} /></label>
      <label>수수료<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" {...field('fee')} /></label>
    </div>
    <label>한 줄 복기<input type="text" maxLength={120} placeholder={form.side === 'buy' ? '왜 샀는지 한 줄로' : '왜 팔았는지 한 줄로'} {...field('memo')} /></label>
    <label>태그<input type="text" placeholder="#저평가 #실적 #분할매수" {...field('tags')} /></label>
    <p className="trade-estimate" aria-live="polite">{estimate === null ? '수량과 단가를 입력하면 거래 금액이 계산됩니다.'
      : <>거래 금액 <strong className="num">{formatMoney(estimate, stock?.currency ?? 'KRW')}</strong></>}</p>
    {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
    <button className="button button-primary button-block" type="submit">{form.side === 'buy' ? '매수 기록' : '매도 기록'}</button>
  </form>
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
