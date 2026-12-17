import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useCloseGuard } from '../Dialog'
import { StockPicker, type PickedStock } from '../StockPicker'
import { SellPicker } from '../orders/SellPicker'
import { portfolioMessage, principalOf, type CashEntry, type TradeInput } from '../../services/portfolioApi'
import { buildHoldings, charges, paperSummary, parseTags, rateOn, holdingKey, type Side, type Transaction } from '../../services/portfolio'
import { autoPrice, availableCash, maxBuyQuantity, newLedgerErrors, quickQuantity, recordSellCandidates, sameListing, type PricePoint, practiceBuyRefusal, editRefusal } from '../../services/tradeEntry'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import { liveLabel, useLiveTrades } from '../../services/liveQuotes'
import { selectQuote } from '../../services/priceBasis'
import { historyCache, historyPath, parseHistory } from '../../services/fxRates'
import { usePublicData } from '../../services/usePublicData'
import { financialNumber } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'

const localDate = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
const quantityText = (value: number) => financialNumber(value, value % 1 ? 4 : 0)

type Closes = { key: string; closes: PricePoint[]; latest?: PricePoint; source: string; adjustedOnly?: boolean }

async function readCloses(stock: PickedStock): Promise<Omit<Closes, 'key'>> {
  if (stock.market === 'KR') {
    const data = await readKrxStockHistory(stock.symbol)
    return { closes: data.history.bars.map(bar => ({ date: bar.tradingDate, close: bar.close })),
      latest: data.quote ? { date: data.quote.tradingDate, close: data.quote.price } : undefined, source: data.source }
  }
  const data = await readUsStockHistory(stock.symbol)
  if (data.status === 'unavailable') return { closes: [], source: 'yfinance' }
  // The chart bars are dividend and split adjusted, which is not what was paid on that day: only unadjusted closes fill in.
  const raw = data.history.rawCloses
  return { closes: raw?.map(([date, close]) => ({ date, close })) ?? [], latest: { date: data.quote.tradingDate, close: data.quote.close },
    source: data.source, adjustedOnly: !raw }
}

type Props = {
  /** `trade` is the record being changed; `transactions` is the whole ledger, that record included. */
  initial: { stock: PickedStock | null; side: Side; trade?: Transaction }; live: boolean; transactions: Transaction[]; usdKrw: number | null
  /** Top-ups of the practice account; absent for the real ledger, which has no cash. */
  deposits?: readonly CashEntry[]
  /** What open limit orders of the practice account hold: it is not available to a new market trade. */
  reserved?: { cash: number; shares: (stock: PickedStock) => number }
  /** Resolves once the server has stored the trade. `requestId` stays the same while the entry does. */
  onSave: (trade: TradeInput, requestId: string) => Promise<void>; onCancel: () => void
}

export function TradeForm({ initial, live, transactions, usdKrw, deposits, reserved, onSave, onCancel }: Props) {
  // The server judges dates in Korean time, so the form does too.
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
  const original = initial.trade
  const [first] = useState(() => ({ side: initial.side, date: original?.date ?? today, quantity: original ? String(original.quantity) : '',
    price: original ? String(original.price) : '', fee: original?.fee ? String(original.fee) : '', tax: original?.tax ? String(original.tax) : '',
    memo: original?.memo ?? '', tags: original?.tags?.join(' ') ?? '' }))
  const [form, setForm] = useState(first)
  const [picked, setStock] = useState<PickedStock | null>(initial.stock)
  // A sell names one of the account's own positions on that day; a stock picked for a buy does not carry over.
  const candidates = form.side === 'sell' ? recordSellCandidates(transactions, form.date, reserved?.shares ?? (() => 0), original) : []
  const listed = picked ? sameListing<{ market: string; exchange: string; symbol: string }>((form.side === 'sell' ? candidates.map(item => item.stock) : buildHoldings(transactions).holdings.filter(item => item.quantity > 0)), picked, form.side === 'sell' ? transactions : []) : undefined
  // The same ticker under another exchange code is the position already held, not a second one.
  const exchange = listed?.exchange ?? picked?.exchange
  const stock = useMemo(() => !picked || form.side === 'sell' && !listed ? null : exchange === picked.exchange ? picked : { ...picked, exchange: exchange! },
    [picked, form.side, !listed, exchange])
  // A price the reader typed stays until they change the stock or the date, or ask for the automatic one.
  const [edited, setEdited] = useState(!!original)
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  // A price filled in automatically is not the reader's input; `form.price` changes only when they type one.
  // Choosing 매수 or 매도 alone is not input to lose; in a record being changed it is.
  const dirty = JSON.stringify(original ? form : { ...form, side: first.side }) !== JSON.stringify(first) || (picked ? holdingKey(picked) : '') !== (initial.stock ? holdingKey(initial.stock) : '')
  const cancel = useCloseGuard(dirty, saving, onCancel)
  const submitted = useRef(false)
  const request = useRef<{ signature: string; id: string }>(undefined)

  const key = stock ? holdingKey(stock) : ''
  const [loaded, setLoaded] = useState<Closes>()
  useEffect(() => {
    if (!stock || !live) return
    let active = true
    const done = (value: Omit<Closes, 'key'>) => { if (active) setLoaded({ key: holdingKey(stock), ...value }) }
    void readCloses(stock).then(done, () => done({ closes: [], source: '' }))
    return () => { active = false }
  }, [stock, live])
  // Closes of another stock are never shown, even while the new ones are on their way.
  const history = loaded?.key === key ? loaded : undefined
  const trades = useLiveTrades(stock && live ? [stock.symbol] : [])
  const quote = stock && history?.latest ? selectQuote(stock.market, { price: history.latest.close, change: null, changePercent: null, tradingDate: history.latest.date },
    trades.trades.get(stock.symbol), trades.krPrevious) : undefined
  const current = quote?.live && localDate(new Date(quote.live.observedAt)) === today
    ? { price: quote.price, label: liveLabel(quote.live.observedAt) + ' 현재가' } : undefined
  const auto = history ? autoPrice({ date: form.date, today, closes: history.closes, latest: history.latest, current }) : null
  const priceText = edited ? form.price : auto ? String(Math.round(auto.price * 1e4) / 1e4) : ''

  const paper = deposits !== undefined
  const needsRates = paper && live && (stock?.currency === 'USD' || transactions.some(tx => tx.currency === 'USD' && !tx.fxRate))
  const fx = usePublicData(needsRates ? historyPath('USD/KRW', '1Y') : undefined, 0, parseHistory, undefined, false, historyCache)
  const rates = fx?.data?.points ?? (!live && usdKrw ? [...transactions.map(tx => tx.date), form.date].map(observationDate => ({ observationDate, rate: usdKrw })) : [])
  // A changed trade keeps the rate recorded for its day.
  const rate = stock?.currency !== 'USD' ? 1 : original?.date === form.date && original.fxRate ? original.fxRate : rateOn(rates, form.date)

  const quantity = Number(form.quantity), price = Number(priceText), fee = Number(form.fee || 0), tax = Number(form.tax || 0)
  const costs = charges({ fee, tax })
  const valid = form.quantity !== '' && priceText !== '' && quantity > 0 && price >= 0 && fee >= 0 && tax >= 0
  const amount = valid ? quantity * price + (form.side === 'buy' ? costs : -costs) : null
  const others = original ? transactions.filter(tx => tx.id !== original.id) : transactions
  const balance = paper ? paperSummary(transactions, principalOf(deposits), [], rates, usdKrw).cash : null
  const dated = paper ? availableCash(transactions, deposits, rates, form.date, original?.id) : null
  // An edited trade is judged by the server as a whole; a new one may not touch what open orders reserve.
  const cash = dated === null || balance === null || original || !reserved?.cash ? dated : Math.max(0, Math.min(dated, balance - reserved.cash))
  const ledger = buildHoldings(transactions)
  const sellable = !stock ? 0 : candidates.find(item => holdingKey(item.stock) === key)?.sellable ?? 0
  // Only this account's own open positions: the ledger given is the account's, never another's.
  const heldStocks: PickedStock[] = ledger.holdings.filter(item => item.quantity > 0)
    .map(item => ({ market: item.market, exchange: item.exchange, symbol: item.symbol, name: item.name ?? item.symbol, currency: item.currency }))
  const held = stock ? ledger.holdings.find(item => item.key === key)?.quantity ?? 0 : 0
  // What the record being edited does now, to show the result of replacing it.
  const replaced = original && ledger.applied.some(tx => tx.id === original.id) ? original : undefined
  const sign = replaced?.side === 'buy' ? 1 : -1
  const replacedShares = replaced && holdingKey(replaced) === key ? sign * replaced.quantity : 0
  const replacedRate = replaced?.currency === 'USD' ? replaced.fxRate ?? rateOn(rates, replaced.date) ?? 0 : 1
  const replacedCash = replaced ? -sign * (replaced.quantity * replaced.price + sign * charges(replaced)) * replacedRate : 0
  const quickMax = !stock ? 0 : form.side === 'sell' ? sellable
    : paper && cash !== null && rate && price > 0 ? maxBuyQuantity(cash, price * rate, costs * rate) : 0

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitted.current) return
    if (!stock) { setMessage('종목을 검색해 선택해 주세요.'); return }
    if (form.date > today) { setMessage('미래 거래일은 기록할 수 없습니다.'); return }
    if (!valid || paper && !(price > 0)) { setMessage('수량·단가·수수료·세금을 확인해 주세요.'); return }
    if (!original && form.side === 'sell' && quantity > sellable + 1e-9) { setMessage('보유 수량보다 많이 매도할 수 없습니다.'); return }
    if (!original && paper && form.side === 'buy') {
      const refusal = practiceBuyRefusal(amount!, rate, cash)
      if (refusal) { setMessage(refusal); return }
    }
    const tags = parseTags(form.tags)
    const trade: TradeInput = { market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name: stock.name.slice(0, 120),
      side: form.side, date: form.date, quantity, price, fee, tax,
      ...(form.memo.trim() ? { memo: form.memo.trim().slice(0, 120) } : {}), ...(tags.length ? { tags } : {}) }
    if (original) {
      const reason = editRefusal(transactions, { ...trade, id: original.id, currency: stock.currency,
        ...(stock.currency === 'USD' && rate ? { fxRate: rate } : {}) }, deposits, rates)
      if (reason) {
        setMessage(reason === 'oversell' ? '보유 수량이 모자라게 됩니다. 관련 매수·매도 기록을 확인해 주세요.'
          : reason === 'cash' ? '매수 가능 현금을 초과하거나, 이후 거래에 쓸 현금이 모자라게 됩니다.'
            : reason === 'fx' ? '환율을 확인하지 못해 매수 가능 현금을 계산할 수 없습니다. 잠시 후 다시 시도해 주세요.' : '수량·가격·수수료·날짜를 확인해 주세요.')
        return
      }
    }
    const errors = original ? [] : newLedgerErrors(transactions, { ...trade, id: 'new', currency: stock.currency })
    if (errors.length) {
      setMessage(errors.some(error => error.reason === 'oversell') ? '보유 수량이 모자라게 됩니다. 이후 날짜의 매도 기록을 확인해 주세요.' : '수량·가격·수수료·날짜를 확인해 주세요.')
      return
    }
    submitted.current = true
    const signature = JSON.stringify(trade)
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() }
    setSaving(true)
    setMessage('')
    onSave(trade, request.current.id).catch(error => { submitted.current = false; setSaving(false); setMessage(portfolioMessage(error)) })
  }
  const set = (patch: Partial<typeof form>) => { setForm(previous => ({ ...previous, ...patch })); setMessage('') }
  const field = (name: 'quantity' | 'fee' | 'tax' | 'memo' | 'tags') => ({ value: form[name], onChange: (event: { target: { value: string } }) => set({ [name]: event.target.value }) })
  const won = (value: number) => formatMoney(value, 'KRW')
  const direction = form.side === 'buy' ? 1 : -1

  return <form className="trade-form" onSubmit={submit} noValidate>
    <div className="segmented segmented-lg side-toggle" role="group" aria-label="매수 또는 매도">
      <button type="button" data-side="buy" aria-pressed={form.side === 'buy'} onClick={() => set({ side: 'buy' })}>매수</button>
      <button type="button" data-side="sell" aria-pressed={form.side === 'sell'} onClick={() => set({ side: 'sell' })}>매도</button>
    </div>
    {!original && form.side === 'buy' && heldStocks.length > 0 && <div className="held-chips" role="group" aria-label="보유 종목 빠른 선택">
      {heldStocks.map(item => <button type="button" key={holdingKey(item)} className="chip" aria-pressed={key === holdingKey(item)}
        onClick={() => { setStock(item); setEdited(false); set({ price: '', quantity: '' }) }}>{item.name}</button>)}
    </div>}
    {form.side === 'sell'
      ? <SellPicker candidates={candidates} value={stock} empty={transactions.length ? '이 날짜에 보유한 종목이 없습니다.' : '보유 종목이 없습니다.'}
        onPick={next => { setStock(next); setEdited(false); set({ price: '', quantity: '' }) }} />
      : <StockPicker value={stock} onPick={next => { setStock(next); setEdited(false); set({ price: '', quantity: '' }) }} live={live} />}
    <div className="trade-grid">
      <label>거래일<input type="date" required max={today} value={form.date} onChange={event => {
        // A price the reader typed is theirs until they ask for the automatic one.
        if (form.price === '' || original && form.price === String(original.price)) setEdited(false)
        set({ date: event.target.value })
      }} /></label>
      <label>수량<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" {...field('quantity')} /></label>
      <label>단가{stock && ` (${stock.currency})`}<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" value={priceText}
        onChange={event => { setEdited(true); set({ price: event.target.value }) }} /></label>
      <label>수수료{stock && ` (${stock.currency})`}<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" {...field('fee')} /></label>
      <label>세금{stock && ` (${stock.currency})`}<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" {...field('tax')} /></label>
    </div>
    {stock && live && <p className="price-note" role="status">
      {!history ? '가격 조회 중' : edited ? '직접 입력한 가격' : auto ? `${auto.date} ${auto.basis}${current && auto.price === current.price ? ' · 토스' : history.source && ' · ' + history.source}`
        : history.adjustedOnly && form.date < (history.latest?.date ?? '') ? '과거 미국 종가는 조정값만 있어 자동 입력하지 않습니다. 직접 입력해 주세요.'
          : '이 날짜의 가격을 확인하지 못했습니다. 직접 입력해 주세요.'}
      {edited && auto && <button type="button" className="button button-sm" onClick={() => { setEdited(false); setMessage('') }}>자동 가격 적용</button>}
    </p>}
    {stock && quickMax > 0 && <div className="quick-quantity" role="group" aria-label={form.side === 'buy' ? '매수 수량 빠른 입력' : '매도 수량 빠른 입력'}>
      {([['25%', 0.25], ['50%', 0.5], ['최대', 1]] as const).map(([label, share]) => <button key={label} type="button" className="chip"
        onClick={() => set({ quantity: String(quickQuantity(quickMax, share)) })}>{label}</button>)}
    </div>}
    <dl className="trade-preview" aria-live="polite">
      {paper && form.side === 'buy' && <div><dt>매수 가능 현금</dt><dd className="num">{cash === null ? '환율 확인 불가' : won(cash)}</dd></div>}
      {paper && form.side === 'buy' && deposits.length > 0 && deposits.every(entry => entry.date > form.date) && <div><dt>첫 충전일</dt><dd className="num">{deposits[0].date}</dd></div>}
      {stock && <div><dt>{form.side === 'sell' ? '매도 가능 수량' : '보유 수량'}</dt><dd className="num">{quantityText(form.side === 'sell' ? sellable : held)}주</dd></div>}
      <div><dt>거래 금액</dt><dd className="num">{amount === null ? '—' : formatMoney(amount, stock?.currency ?? 'KRW')}</dd></div>
      {stock && amount !== null && <div><dt>거래 후 보유</dt><dd className="num">{quantityText(Math.round((held - replacedShares + direction * quantity) * 1e8) / 1e8)}주</dd></div>}
      {paper && amount !== null && balance !== null && rate && <div><dt>거래 후 현금</dt><dd className="num">{won(balance - replacedCash - direction * amount * rate)}</dd></div>}
    </dl>
    <label>한 줄 복기<input type="text" maxLength={120} placeholder={form.side === 'buy' ? '왜 샀는지 한 줄로' : '왜 팔았는지 한 줄로'} {...field('memo')} /></label>
    <label>태그<input type="text" placeholder="#저평가 #실적 #분할매수" {...field('tags')} /></label>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={cancel}>취소</button>
      <button className="button button-primary" type="submit" disabled={saving}>{saving ? '저장 중…' : original ? '수정 저장' : form.side === 'buy' ? '매수 기록' : '매도 기록'}</button>
    </div>
  </form>
}
