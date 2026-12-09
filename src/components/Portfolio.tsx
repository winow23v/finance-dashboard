import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Trash2 } from 'lucide-react'
import { guestPreferences } from '../storage/guestStorage'
import { buildHoldings, parseTransactions, totalsByCurrency, valueHoldings, type Side, type Transaction } from '../services/portfolio'
import { readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { StockPicker, type PickedStock } from './StockPicker'

const storageKeyFor = (userId?: string) => userId ? `finance.portfolio.${userId}` : 'finance.portfolio'
const money = (value: number, currency: 'KRW' | 'USD') => currency === 'KRW' ? Math.round(value).toLocaleString('ko-KR') + '원' : '$' + financialNumber(value, 2)
const today = () => new Date().toISOString().slice(0, 10)
let sequence = 0

export function Portfolio({ live, storage, userId }: { live: boolean; storage: 'account' | 'browser'; userId?: string }) {
  const storageKey = storageKeyFor(userId)
  const [transactions, setTransactions] = useState<Transaction[]>(() => parseTransactions(guestPreferences.load(storageKey)))
  const [saveError, setSaveError] = useState(false)
  const [prices, setPrices] = useState<Record<string, number | null>>({})
  const [form, setForm] = useState({ side: 'buy' as Side, date: today(), quantity: '', price: '', fee: '' })
  const [picked, setPicked] = useState<PickedStock | null>(null)
  const [message, setMessage] = useState('')
  const { holdings, errors } = useMemo(() => buildHoldings(transactions), [transactions])

  useEffect(() => { setSaveError(!guestPreferences.save(storageKey, transactions)) }, [transactions, storageKey])
  useEffect(() => {
    if (!live) return
    let active = true
    for (const holding of holdings.filter(item => item.quantity > 0)) {
      const load = holding.market === 'KR' ? readKrxStockHistory(holding.symbol).then(data => data.quote?.price ?? null)
        : readUsStockHistory(holding.symbol).then(data => data.status === 'unavailable' ? null : data.quote.close)
      void load.then(price => { if (active) setPrices(previous => ({ ...previous, [holding.key]: price })) },
        () => { if (active) setPrices(previous => ({ ...previous, [holding.key]: null })) })
    }
    return () => { active = false }
  }, [holdings, live])

  const valued = useMemo(() => valueHoldings(holdings, prices), [holdings, prices])
  const totals = useMemo(() => totalsByCurrency(valued), [valued])
  // Domestic (KRW) results use the domestic price colors; overseas ones keep the user's color setting.
  const rise = (value: number, currency: string) => value > 0 ? (currency === 'KRW' ? 'krx-up' : 'rise') : value < 0 ? (currency === 'KRW' ? 'krx-down' : 'fall') : undefined

  const quantityValue = Number(form.quantity), priceValue = Number(form.price), feeValue = Number(form.fee || 0)
  const estimate = form.quantity && form.price && quantityValue > 0 && priceValue >= 0 && feeValue >= 0
    ? quantityValue * priceValue + (form.side === 'buy' ? feeValue : -feeValue) : null

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!picked) { setMessage('종목을 검색해 선택해 주세요.'); return }
    const tx: Transaction = { id: 'tx' + Date.now() + '-' + sequence++, market: picked.market, exchange: picked.exchange, symbol: picked.symbol, name: picked.name,
      side: form.side, date: form.date, quantity: Number(form.quantity), price: Number(form.price), fee: Number(form.fee || 0), currency: picked.currency }
    const check = buildHoldings([...transactions, tx]).errors.find(error => error.id === tx.id)
    if (check) { setMessage(check.reason === 'oversell' ? '보유 수량보다 많이 매도할 수 없습니다.' : '수량·가격·수수료·날짜를 확인해 주세요.'); return }
    setMessage('')
    setTransactions(previous => [...previous, tx])
    setForm(previous => ({ ...previous, quantity: '', price: '', fee: '' }))
  }

  return <section className="panel portfolio" aria-label="포트폴리오">
    <div className="panel-heading"><div><h2>포트폴리오</h2>
      <p>{storage === 'account' ? '이 브라우저에만 저장됩니다 (계정별로 분리 저장되며 동기화는 후속 제공). 브라우저 데이터를 삭제하면 거래 기록이 사라집니다' : '이 브라우저에 저장됩니다 (브라우저 데이터를 삭제하면 기록이 사라집니다)'} · 평균 매입단가는 이동평균법, 통화는 합산하지 않습니다.</p></div></div>
    {saveError && <p className="detail-attention" role="alert">브라우저 저장소에 저장하지 못했습니다. 새로고침하면 입력이 사라질 수 있습니다.</p>}
    {totals.length > 0 && <div className="portfolio-totals">{totals.map(total => <dl key={total.currency} className="stock-detail-fields" aria-label={total.currency + ' 합계'}>
      <div><dt>{total.currency} 평가금액</dt><dd>{money(total.marketValue, total.currency)}<small>투자원금 {money(total.costBasis, total.currency)}</small></dd></div>
      <div><dt>평가손익</dt><dd className={rise(total.unrealizedPnl, total.currency)}>{money(total.unrealizedPnl, total.currency)}{total.returnPercent !== null && <small>{financialPercent(total.returnPercent, true)}</small>}</dd></div>
      <div><dt>실현손익</dt><dd className={rise(total.realizedPnl, total.currency)}>{money(total.realizedPnl, total.currency)}</dd></div>
      {total.priced < total.open && <div><dt>시세 미확인</dt><dd>{total.open - total.priced}종목<small>합계에서 제외</small></dd></div>}
    </dl>)}</div>}
    <h3>보유 종목</h3>
    {valued.filter(row => row.quantity > 0).length === 0 ? <p className="state" role="status">보유 종목이 없습니다. 아래에서 거래를 추가하세요.</p>
      : <div className="table-scroll"><table className="data-table"><thead><tr><th scope="col">종목</th><th scope="col">수량</th><th scope="col">평균단가</th><th scope="col">현재가</th><th scope="col">평가금액</th><th scope="col">평가손익</th><th scope="col">수익률</th></tr></thead>
        <tbody>{valued.filter(row => row.quantity > 0).map(row => <tr key={row.key}>
          <th scope="row"><a href={stockHref(row)}>{row.name ?? row.symbol}</a> <small>{row.market === 'KR' ? '국내' : '미국'} · {row.symbol}</small></th>
          <td>{financialNumber(row.quantity, row.quantity % 1 ? 4 : 0)}</td><td>{money(row.averageCost, row.currency)}</td>
          <td>{row.price === null ? (live ? (row.key in prices ? '시세 미확인' : '조회 중') : '시세 미연결') : money(row.price, row.currency)}</td>
          <td>{row.marketValue === null ? '-' : money(row.marketValue, row.currency)}</td>
          <td className={rise(row.unrealizedPnl ?? 0, row.currency)}>{row.unrealizedPnl === null ? '-' : money(row.unrealizedPnl, row.currency)}</td>
          <td className={rise(row.returnPercent ?? 0, row.currency)}>{row.returnPercent === null ? '-' : financialPercent(row.returnPercent, true)}</td></tr>)}</tbody></table></div>}
    <h3>거래 추가</h3>
    <form className="portfolio-form" onSubmit={submit}>
      <div className="portfolio-form-wide"><StockPicker value={picked} onPick={setPicked} live={live} /></div>
      <label>구분<select value={form.side} onChange={event => setForm({ ...form, side: event.target.value as Side })}><option value="buy">매수</option><option value="sell">매도</option></select></label>
      <label>거래일<input type="date" required max={today()} value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} /></label>
      <label>수량<input type="number" required min="0" step="any" inputMode="decimal" value={form.quantity} onChange={event => setForm({ ...form, quantity: event.target.value })} /></label>
      <label>단가<input type="number" required min="0" step="any" inputMode="decimal" value={form.price} onChange={event => setForm({ ...form, price: event.target.value })} /></label>
      <label>수수료<input type="number" min="0" step="any" inputMode="decimal" value={form.fee} onChange={event => setForm({ ...form, fee: event.target.value })} /></label>
      <p className="portfolio-estimate portfolio-form-wide" aria-live="polite">{estimate === null ? '수량과 단가를 입력하면 예상 거래 금액이 표시됩니다.'
        : <>예상 거래 금액 <strong>{money(estimate, picked?.currency ?? 'KRW')}</strong> <small>({form.side === 'buy' ? '수량×단가+수수료' : '수량×단가−수수료'}, 기록용 계산)</small></>}</p>
      <button className="button portfolio-form-wide" type="submit">추가</button>
    </form>
    {message && <p role="alert" className="detail-attention">{message}</p>}
    {errors.length > 0 && <p className="detail-attention" role="status">계산에서 제외된 거래 {errors.length}건 (보유 수량 초과 매도 또는 잘못된 값)</p>}
    {transactions.length > 0 && <details><summary>거래 내역 {transactions.length}건</summary>
      <ul className="transaction-list">{[...transactions].sort((a, b) => b.date.localeCompare(a.date)).map(tx => <li key={tx.id}>
        <span>{tx.date} · {tx.side === 'buy' ? '매수' : '매도'} · {tx.name ?? tx.symbol} {financialNumber(tx.quantity, tx.quantity % 1 ? 4 : 0)}주 @ {money(tx.price, tx.currency)}{tx.fee > 0 && ` (수수료 ${money(tx.fee, tx.currency)})`}</span>
        <button type="button" className="button" aria-label="거래 삭제" onClick={() => setTransactions(previous => previous.filter(item => item.id !== tx.id))}><Trash2 size={14} aria-hidden="true" /></button></li>)}</ul></details>}
    <p className="heatmap-meta">세금·환전 손익은 반영하지 않으며 투자 판단의 근거가 아닌 기록용 계산입니다.</p>
  </section>
}
