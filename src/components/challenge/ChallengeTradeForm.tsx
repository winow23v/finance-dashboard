import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useCloseGuard } from '../Dialog'
import { StockPicker, type PickedStock } from '../StockPicker'
import { SellPicker } from '../orders/SellPicker'
import { challengeMessage, sessionLine, tradeGate, type Challenge, type ChallengeSessions, type ChallengeView } from '../../services/challenge'
import { holdingKey, buildHoldings, type Side } from '../../services/portfolio'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import { financialNumber } from '../../services/financialNumbers'
import { orderSellCandidates, quickQuantity, sameListing } from '../../services/tradeEntry'
import { formatMoney } from '../../services/money'

type Reference = { key: string; price?: number; date?: string }

async function referencePrice(stock: PickedStock): Promise<Omit<Reference, 'key'>> {
  if (stock.market === 'KR') {
    const data = await readKrxStockHistory(stock.symbol)
    return data.quote ? { price: data.quote.price, date: data.quote.tradingDate } : {}
  }
  const data = await readUsStockHistory(stock.symbol)
  return data.status === 'unavailable' ? {} : { price: data.quote.close, date: data.quote.tradingDate }
}

type Props = {
  challenge: Challenge
  /** What open limit orders hold: it is not available to a market order. */
  reserved: { cash: number; shares: (stock: PickedStock) => number }
  sessions: ChallengeSessions | null; now: number; initial: { stock: PickedStock | null; side: Side }; live: boolean; usdKrw: number | null; trading: ChallengeView['trading']
  onSave: (trade: { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; side: Side; quantity: number; memo?: string }, requestId: string) => Promise<void>
  onCancel: () => void
}

/** A market order. There is no price field: the server fills at the quote it observes when the order arrives. */
export function ChallengeTradeForm({ challenge, reserved, sessions, now, initial, live, usdKrw, trading, onSave, onCancel }: Props) {
  const [side, setSide] = useState<Side>(initial.side)
  const [picked, setStock] = useState<PickedStock | null>(initial.stock)
  const { holdings } = useMemo(() => buildHoldings(challenge.trades), [challenge.trades])
  const candidates = orderSellCandidates(holdings, reserved.shares)
  const listed = picked ? sameListing<{ market: string; exchange: string; symbol: string }>(side === 'sell' ? candidates.map(item => item.stock) : holdings.filter(item => item.quantity > 0), picked, side === 'sell' ? holdings : []) : undefined
  const exchange = listed?.exchange ?? picked?.exchange
  const stock = useMemo(() => !picked || side === 'sell' && !listed ? null : exchange === picked.exchange ? picked : { ...picked, exchange: exchange! },
    [picked, side, !listed, exchange])
  const [quantity, setQuantity] = useState('')
  const [memo, setMemo] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const submitted = useRef(false)
  const dirty = !!quantity || !!memo || (picked ? holdingKey(picked) : '') !== (initial.stock ? holdingKey(initial.stock) : '')
  const cancel = useCloseGuard(dirty, saving, onCancel)
  const request = useRef<{ signature: string; id: string }>(undefined)

  const key = stock ? holdingKey(stock) : ''
  const [reference, setReference] = useState<Reference>()
  useEffect(() => {
    if (!stock || !live) return
    let active = true
    const done = (value: Omit<Reference, 'key'>) => { if (active) setReference({ key: holdingKey(stock), ...value }) }
    void referencePrice(stock).then(done, () => done({}))
    return () => { active = false }
  }, [stock, live])
  const shown = reference?.key === key ? reference : undefined

  const owned = stock ? holdings.find(item => item.key === key)?.quantity ?? 0 : 0
  const held = side === 'sell' && stock ? Math.max(0, owned - reserved.shares(stock)) : owned
  const count = Number(quantity)
  const valid = Number.isInteger(count) && count > 0
  const rate = stock?.currency === 'USD' ? usdKrw : 1
  const estimate = valid && shown?.price && rate ? shown.price * count * rate : null
  // For buying this is an estimate from the reference price; the server decides what the cash covers.
  const quickMax = !stock ? 0 : side === 'sell' ? Math.floor(held) : shown?.price && rate ? Math.floor(Math.max(0, challenge.cash - reserved.cash) / (shown.price * rate)) : 0
  const gate = tradeGate({ status: challenge.status, endsAt: challenge.endsAt, markets: challenge.markets, now, trading, sessions, stock, side, quantity, held, saving })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitted.current) return
    if (!gate.ok || !stock) { setMessage(gate.reason); return }
    const trade = { market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name: stock.name.slice(0, 120), side, quantity: count,
      ...(memo.trim() ? { memo: memo.trim().slice(0, 120) } : {}) }
    submitted.current = true
    // The same entry sent again (after a lost answer) carries the same id, so it cannot be recorded twice.
    const signature = JSON.stringify(trade)
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() }
    setSaving(true)
    setMessage('')
    onSave(trade, request.current.id).catch(error => { submitted.current = false; setSaving(false); setMessage(challengeMessage(error)) })
  }
  return <form className="trade-form challenge-trade" onSubmit={submit} noValidate>
    <div className="segmented segmented-lg side-toggle" role="group" aria-label="매수 또는 매도">
      <button type="button" data-side="buy" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setMessage('') }}>매수</button>
      <button type="button" data-side="sell" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setMessage('') }}>매도</button>
    </div>
    {side === 'sell'
      ? <SellPicker candidates={candidates} value={stock} onPick={next => { setStock(next); setQuantity(''); setMessage('') }} />
      : <StockPicker value={stock} onPick={next => { setStock(next); setQuantity(''); setMessage('') }} live={live} />}
    <div className="trade-grid">
      <label>수량(주)<input type="number" min="1" step="1" inputMode="numeric" placeholder="0" value={quantity}
        onChange={event => { setQuantity(event.target.value); setMessage('') }} /></label>
    </div>
    {quickMax > 0 && <div className="quick-quantity" role="group" aria-label={side === 'buy' ? '매수 수량 빠른 입력 (참고 가격 기준)' : '매도 수량 빠른 입력'}>
      {([['25%', 0.25], ['50%', 0.5], ['최대', 1]] as const).map(([label, share]) => <button key={label} type="button" className="chip"
        onClick={() => { setQuantity(String(Math.max(1, Math.floor(quickQuantity(quickMax, share))))); setMessage('') }}>{label}</button>)}
      {side === 'buy' && <small className="muted">참고 가격 기준</small>}
    </div>}
    {stock && <p className="price-note challenge-trade-status" role="status" data-market-session={stock.market} data-open={gate.ok || undefined}>{sessionLine(stock.market, sessions?.[stock.market], now)}</p>}
    <dl className="trade-preview challenge-trade-info" aria-live="polite">
      <div><dt>주문 가능 현금</dt><dd className="num">{formatMoney(Math.max(0, challenge.cash - reserved.cash), 'KRW')}</dd></div>
      <div><dt>{side === 'sell' ? '매도 가능 수량' : '보유 수량'}</dt><dd className="num">{stock ? `${financialNumber(held, 0)}주` : '—'}</dd></div>
      <div className="wide"><dt>참고 가격</dt><dd className="num">{!stock || !live ? '—' : !shown ? '조회 중' : shown.price ? formatMoney(shown.price, stock.currency) : '—'}</dd>
        {shown?.price && <small>{shown.date} 종가 기준 · 실제 체결가가 아닙니다</small>}</div>
      <div className="wide"><dt>예상 거래금액</dt><dd className="num">{estimate !== null ? `약 ${formatMoney(estimate, 'KRW')}` : '—'}</dd>
        <small>참고 가격 기준 추정치이며 체결 여부와 금액은 서버가 확정합니다</small></div>
    </dl>
    <p className="price-note" role="note">시장가 주문입니다. 체결가는 서버가 주문 시점에 확인한 최근 체결 시세로 정해지며 직접 입력할 수 없습니다. 국내 프리마켓(오전 8시대)은 지원하지 않습니다.</p>
    <details className="price-note"><summary>체결 규칙 자세히</summary>
      <p>프리마켓·정규장·애프터마켓 중 해당 종목이 실제로 거래되는 시간에만 체결됩니다. 거래시간이어도 그 세션 안에서 체결된 유효한 시세를 확인하지 못하면 체결되지 않습니다.</p></details>
    <label>한 줄 메모<input type="text" maxLength={120} placeholder="거래 이유를 한 줄로 (체결 정보와 별도로 저장)" value={memo} onChange={event => setMemo(event.target.value)} /></label>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={cancel}>취소</button>
      <button className="button button-primary" type="submit" disabled={!gate.ok} aria-disabled={!gate.ok}>{gate.label}</button>
    </div>
  </form>
}
