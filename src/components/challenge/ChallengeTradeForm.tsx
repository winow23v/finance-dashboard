import { useEffect, useRef, useState, type FormEvent } from 'react'
import { StockPicker, type PickedStock } from '../StockPicker'
import { challengeMessage, sessionLine, type Challenge, type ChallengeSessions } from '../../services/challenge'
import { holdingKey, buildHoldings, type Side } from '../../services/portfolio'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import { financialNumber } from '../../services/financialNumbers'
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
  challenge: Challenge; sessions: ChallengeSessions | null; now: number; initial: { stock: PickedStock | null; side: Side }; live: boolean; usdKrw: number | null
  onSave: (trade: { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; side: Side; quantity: number; memo?: string }, requestId: string) => Promise<void>
  onCancel: () => void
}

/** A market order. There is no price field: the server fills at the quote it observes when the order arrives. */
export function ChallengeTradeForm({ challenge, sessions, now, initial, live, usdKrw, onSave, onCancel }: Props) {
  const [side, setSide] = useState<Side>(initial.side)
  const [stock, setStock] = useState<PickedStock | null>(initial.stock)
  const [quantity, setQuantity] = useState('')
  const [memo, setMemo] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const submitted = useRef(false)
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

  const held = stock ? buildHoldings(challenge.trades).holdings.find(item => item.key === key)?.quantity ?? 0 : 0
  const count = Number(quantity)
  const valid = Number.isInteger(count) && count > 0
  const rate = stock?.currency === 'USD' ? usdKrw : 1
  const estimate = valid && shown?.price && rate ? shown.price * count * rate : null
  const allowed = challenge.markets === 'KR_US' || challenge.markets === stock?.market

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitted.current) return
    if (!stock) { setMessage('종목을 검색해 선택해 주세요.'); return }
    if (!allowed) { setMessage('이 챌린지에서 선택하지 않은 시장입니다.'); return }
    if (!valid) { setMessage('수량은 1주 이상의 정수로 입력해 주세요.'); return }
    if (side === 'sell' && count > held) { setMessage('보유 수량보다 많이 매도할 수 없습니다.'); return }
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
  return <form className="trade-form" onSubmit={submit} noValidate>
    <div className="segmented segmented-lg side-toggle" role="group" aria-label="매수 또는 매도">
      <button type="button" data-side="buy" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setMessage('') }}>매수</button>
      <button type="button" data-side="sell" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setMessage('') }}>매도</button>
    </div>
    <StockPicker value={stock} onPick={next => { setStock(next); setQuantity(''); setMessage('') }} live={live} />
    <div className="trade-grid">
      <label>수량(주)<input type="number" min="1" step="1" inputMode="numeric" placeholder="0" value={quantity}
        onChange={event => { setQuantity(event.target.value); setMessage('') }} /></label>
    </div>
    <p className="price-note" role="status">시장가 주문입니다. 체결 가격은 주문이 서버에 도착한 시점의 최근 체결 시세로 정해지며 직접 입력할 수 없습니다.
      프리마켓·정규장·애프터마켓 중 해당 종목이 실제로 거래되는 시간에만 체결되며, 그 세션 안에서 체결된 유효한 시세를 확인하지 못하면 체결되지 않습니다. 국내 프리마켓(오전 8시대)은 지원하지 않습니다.</p>
    {stock && <p className="price-note" role="status" data-market-session={stock.market}>{sessionLine(stock.market, sessions?.[stock.market], now)}</p>}
    <dl className="trade-preview" aria-live="polite">
      <div><dt>주문 가능 현금</dt><dd className="num">{formatMoney(challenge.cash, 'KRW')}</dd></div>
      {stock && <div><dt>{side === 'sell' ? '매도 가능 수량' : '보유 수량'}</dt><dd className="num">{financialNumber(held, 0)}주</dd></div>}
      {stock && live && <div><dt>참고 가격</dt><dd className="num">{!shown ? '조회 중' : shown.price ? `${formatMoney(shown.price, stock.currency)} · ${shown.date} 종가 기준` : '—'}</dd></div>}
      {estimate !== null && <div><dt>예상 거래 금액</dt><dd className="num">약 {formatMoney(estimate, 'KRW')}</dd></div>}
    </dl>
    <label>한 줄 메모<input type="text" maxLength={120} placeholder="거래 이유를 한 줄로 (체결 정보와 별도로 저장)" value={memo} onChange={event => setMemo(event.target.value)} /></label>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={onCancel}>취소</button>
      <button className="button button-primary" type="submit" disabled={saving}>{saving ? '체결 중…' : side === 'buy' ? '시장가 매수' : '시장가 매도'}</button>
    </div>
  </form>
}
