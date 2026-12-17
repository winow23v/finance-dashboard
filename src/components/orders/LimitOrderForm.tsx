import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { useCloseGuard, useDiscardGuard } from '../Dialog'
import { StockPicker, type PickedStock } from '../StockPicker'
import { SellPicker } from './SellPicker'
import { holdingKey, type Holding, type Side } from '../../services/portfolio'
import { limitGate, maxReservableQuantity, orderMessage, phaseText, reserveEstimate, reservedShares, validityText, OrderError, type OrderKind } from '../../services/orders'
import { placeOrder, type OrdersState } from '../../services/ordersApi'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import { liveLabel, useLiveTrades } from '../../services/liveQuotes'
import { selectQuote } from '../../services/priceBasis'
import { financialNumber } from '../../services/financialNumbers'
import { orderSellCandidates, quickQuantity, sameListing } from '../../services/tradeEntry'
import { formatMoney } from '../../services/money'

export type OrderType = 'market' | 'limit'

/** 시장가 / 지정가. Shown above the trade form of the practice account and of a challenge. */
export function OrderTypeToggle({ value, onChange }: { value: OrderType; onChange: (value: OrderType) => void }) {
  // Switching replaces the form, and with it whatever was typed into it.
  const discard = useDiscardGuard()
  const choose = (next: OrderType) => { if (next !== value) discard(() => onChange(next)) }
  return <div className="segmented order-type" role="group" aria-label="주문 유형">
    <button type="button" aria-pressed={value === 'market'} onClick={() => choose('market')}>시장가</button>
    <button type="button" aria-pressed={value === 'limit'} onClick={() => choose('limit')}>지정가</button>
  </div>
}

type Reference = { key: string; price?: number; change?: number | null; date?: string }
async function referenceClose(stock: PickedStock): Promise<Omit<Reference, 'key'>> {
  if (stock.market === 'KR') {
    const data = await readKrxStockHistory(stock.symbol)
    return data.quote ? { price: data.quote.price, date: data.quote.tradingDate } : {}
  }
  const data = await readUsStockHistory(stock.symbol)
  return data.status === 'unavailable' ? {} : { price: data.quote.close, date: data.quote.tradingDate }
}

type Props = {
  userId: string; kind: OrderKind; account: string; orders: OrdersState
  initial: { stock: PickedStock | null; side: Side }; live: boolean; usdKrw: number | null
  holdings: readonly Holding[]
  /** All the cash of the account in won; null while it cannot be calculated. */
  cash: number | null
  markets?: 'KR' | 'US' | 'KR_US'; endsAt?: string
  onDone: () => void; onCancel: () => void
}

/** A limit order. Submitting only registers it: the fill happens on the server, later or not at all. */
export function LimitOrderForm({ userId, kind, account, orders, initial, live, usdKrw, holdings, cash, markets, endsAt, onDone, onCancel }: Props) {
  const view = orders.data
  const [side, setSide] = useState<Side>(initial.side)
  const [picked, setStock] = useState<PickedStock | null>(initial.stock)
  const candidates = orderSellCandidates(holdings, stock => view ? reservedShares(view.orders, stock) : 0)
  const listed = picked ? sameListing<{ market: string; exchange: string; symbol: string }>(side === 'sell' ? candidates.map(item => item.stock) : holdings.filter(item => item.quantity > 0), picked, side === 'sell' ? holdings : []) : undefined
  const exchange = listed?.exchange ?? picked?.exchange
  const stock = useMemo(() => !picked || side === 'sell' && !listed ? null : exchange === picked.exchange ? picked : { ...picked, exchange: exchange! },
    [picked, side, !listed, exchange])
  const [quantity, setQuantity] = useState('')
  const [price, setPrice] = useState('')
  const [memo, setMemo] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const submitted = useRef(false)
  const dirty = !!quantity || !!price || !!memo || (picked ? holdingKey(picked) : '') !== (initial.stock ? holdingKey(initial.stock) : '')
  const cancel = useCloseGuard(dirty, saving, onCancel)
  const request = useRef<{ signature: string; id: string }>(undefined)
  // The server's clock, carried forward, so a session that closes while the sheet is open is not offered.
  const [, tick] = useState(0)
  useEffect(() => { const timer = window.setInterval(() => tick(value => value + 1), 15_000); return () => window.clearInterval(timer) }, [])
  const now = view ? Date.parse(view.serverTime) + (Date.now() - orders.readAt) : Date.now()

  const key = stock ? holdingKey(stock) : ''
  const [reference, setReference] = useState<Reference>()
  useEffect(() => {
    if (!stock || !live) return
    let active = true
    const done = (value: Omit<Reference, 'key'>) => { if (active) setReference({ key: holdingKey(stock), ...value }) }
    void referenceClose(stock).then(done, () => done({}))
    return () => { active = false }
  }, [stock, live])
  const close = reference?.key === key ? reference : undefined
  const trades = useLiveTrades(stock && live ? [stock.symbol] : [])
  const quote = stock && close?.price && close.date ? selectQuote(stock.market, { price: close.price, change: null, changePercent: null, tradingDate: close.date },
    trades.trades.get(stock.symbol), trades.krPrevious) : undefined
  const current = quote?.price ?? close?.price
  const basis = quote?.live ? `${liveLabel(quote.live.observedAt)} 기준` : close?.date ? `${close.date} 종가 기준` : null

  const held = stock ? holdings.find(item => item.key === key)?.quantity ?? 0 : 0
  const reserved = stock && view ? reservedShares(view.orders, stock) : 0
  const sellable = Math.max(0, Math.floor(held - reserved + 1e-9))
  const available = cash === null || !view ? null : Math.max(0, Math.floor(cash - view.reservedKrw))
  const rate = stock?.currency === 'USD' ? usdKrw : 1
  const count = Number(quantity), limit = Number(price)
  const amount = count > 0 && limit > 0 ? count * limit : null
  const need = side === 'buy' ? reserveEstimate(count, limit, rate) : null
  const quickMax = !stock ? 0 : side === 'sell' ? sellable : available === null ? 0 : maxReservableQuantity(available, limit, rate)
  const session = stock ? view?.sessions[stock.market] : undefined
  const validity = validityText(session, endsAt)
  const gate = limitGate({ view, now, stock, side, quantity, price, sellable, availableKrw: available, rate, markets, endsAt, saving })
  const pick = (next: PickedStock | null) => { setStock(next); setQuantity(''); setPrice(''); setMessage('') }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitted.current) return
    if (!gate.ok || !stock) { setMessage(gate.reason); return }
    const order = { market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name: stock.name.slice(0, 120), side, quantity: count, limitPrice: limit,
      ...(memo.trim() ? { memo: memo.trim().slice(0, 120) } : {}) }
    submitted.current = true
    // The same entry sent again after a lost answer carries the same id, so it cannot be registered twice.
    const signature = JSON.stringify(order)
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() }
    setSaving(true)
    setMessage('')
    placeOrder(userId, kind, account, request.current.id, order).then(() => {
      toast.success('지정가 주문이 등록되었습니다.', { description: '지정가 조건 충족을 기다리고 있습니다.' })
      onDone()
    }, error => {
      // A definite answer closes this intent: the next attempt is a new request. An unknown one keeps its id.
      if (error instanceof OrderError && error.code !== 'UNKNOWN' && error.code !== 'ORDERS_UNAVAILABLE') request.current = undefined
      submitted.current = false
      setSaving(false)
      setMessage(orderMessage(error))
    })
  }

  return <form className="trade-form limit-form" onSubmit={submit} noValidate>
    <div className="segmented segmented-lg side-toggle" role="group" aria-label="매수 또는 매도">
      <button type="button" data-side="buy" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setMessage('') }}>매수</button>
      <button type="button" data-side="sell" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setMessage('') }}>매도</button>
    </div>
    {side === 'sell' ? <SellPicker candidates={candidates} value={stock} onPick={pick} /> : <StockPicker value={stock} onPick={pick} live={live} />}
    <div className="trade-grid">
      <label>지정 가격{stock && ` (${stock.currency})`}<input type="number" min="0" step="any" inputMode="decimal" placeholder="0" value={price}
        onChange={event => { setPrice(event.target.value); setMessage('') }} /></label>
      <label>수량(주)<input type="number" min="1" step="1" inputMode="numeric" placeholder="0" value={quantity}
        onChange={event => { setQuantity(event.target.value); setMessage('') }} /></label>
    </div>
    {quickMax > 0 && <div className="quick-quantity" role="group" aria-label={side === 'buy' ? '매수 수량 빠른 입력' : '매도 수량 빠른 입력'}>
      {([['25%', 0.25], ['50%', 0.5], ['최대', 1]] as const).map(([label, share]) => <button key={label} type="button" className="chip"
        onClick={() => { setQuantity(String(Math.max(1, Math.floor(quickQuantity(quickMax, share))))); setMessage('') }}>{label}</button>)}
    </div>}
    <dl className="trade-preview limit-preview" aria-live="polite">
      <div><dt>현재 기준 시세</dt><dd className="num">{!stock || !live ? '—' : !close ? '조회 중' : current ? formatMoney(current, stock.currency) : '—'}</dd>
        {stock && basis && <small>{basis}</small>}</div>
      <div><dt>{side === 'sell' ? '매도 가능 수량' : '주문 가능 현금'}</dt>
        <dd className="num">{side === 'sell' ? (stock ? `${financialNumber(sellable, 0)}주` : '—') : available === null ? '—' : formatMoney(available, 'KRW')}</dd>
        {side === 'sell' && reserved > 0 && <small className="num">보유 {financialNumber(held, held % 1 ? 4 : 0)}주 중 {financialNumber(reserved, 0)}주 예약</small>}</div>
      <div><dt>주문 예상금액</dt><dd className="num">{amount !== null && stock ? formatMoney(amount, stock.currency) : '—'}</dd>
        {need !== null && <small className="num">{stock?.currency === 'USD' ? `예약금 약 ${formatMoney(need, 'KRW')} · 예약 환율은 서버가 확정` : `예약금 ${formatMoney(need, 'KRW')} · 체결금액은 체결 시 확정`}</small>}</div>
      <div><dt>주문 유효기간</dt><dd className="num">{validity ?? '—'}</dd>
        {phaseText(session) && <small>현재 {phaseText(session)}</small>}</div>
    </dl>
    <p className="price-note" role="note">모의 체결입니다. 서버가 주문 이후에 관측한 체결가가 {side === 'buy' ? '지정가 이하' : '지정가 이상'}이면 그 가격으로 전량 체결됩니다.</p>
    <details className="price-note"><summary>체결 규칙 자세히</summary>
      <p>호가 잔량과 체결 순서는 재현하지 않습니다. 시세는 약 30초 간격으로 확인하므로 그 사이에 잠깐 지정가에 닿았던 경우, 시세를 확인하지 못한 시간, 거래가 없는 종목(거래정지 포함)은 체결되지 않습니다. 지난 시세로 소급 체결하지 않습니다.</p>
      {stock?.currency === 'USD' && <p>예약금은 주문 시점의 ECB 기준환율로 계산하고, 체결 시점의 기준환율로 다시 계산합니다. 더 적으면 차액이 해제되고, 더 많으면 다른 주문에 예약되지 않은 현금에서 충당합니다. 그래도 모자라면 미체결로 남습니다.</p>}
    </details>
    <label>한 줄 메모<input type="text" maxLength={120} placeholder="주문 이유를 한 줄로" value={memo} onChange={event => setMemo(event.target.value)} /></label>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={cancel}>취소</button>
      <button className="button button-primary" type="submit" disabled={!gate.ok} aria-disabled={!gate.ok}>{gate.label}</button>
    </div>
  </form>
}
