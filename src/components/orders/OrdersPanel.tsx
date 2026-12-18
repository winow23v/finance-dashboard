import { ownerName } from '../../services/symbolNames'
import { ProgressiveList } from '../ui/ProgressiveList'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { kstText } from '../../services/challenge'
import { isActive, orderMessage, orderNote, statusLabels, type Order, type OrderKind } from '../../services/orders'
import { cancelOrder, loadOrders, type OrdersState } from '../../services/ordersApi'
import { financialNumber, financialRate } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { InfoTip } from '../InfoTip'
import { LoadingSkeleton } from '../LoadingSkeleton'

/** Open limit orders and the orders that have ended, inside a practice account or a challenge. Ledger trades stay in their own list. */
export function OrdersPanel({ userId, kind, account, state }: { userId: string; kind: OrderKind; account: string; state: OrdersState }) {
  const [tab, setTab] = useState<'open' | 'past'>('open')
  const [cancelling, setCancelling] = useState<string>()
  const busy = useRef(false)
  const [message, setMessage] = useState('')
  const orders = state.data?.orders ?? []
  const open = orders.filter(isActive)
  const past = orders.filter(order => !isActive(order))
  const shown = tab === 'open' ? open : past
  const cancel = (order: Order) => {
    if (busy.current) return
    busy.current = true
    setCancelling(order.id)
    setMessage('')
    cancelOrder(userId, kind, account, order.id)
      .then(() => { toast('주문이 취소되었습니다.') }, error => setMessage(orderMessage(error)))
      .finally(() => { busy.current = false; setCancelling(undefined) })
  }
  const retry = <button type="button" className="button button-sm" onClick={() => { void loadOrders(userId, kind, account, true) }}>다시 불러오기</button>
  return <section className="panel orders-panel" aria-labelledby={kind + '-orders'}>
    <div className="panel-heading">
      <h2 id={kind + '-orders'}>지정가 주문
        <InfoTip label="모의 지정가 주문 기준"><p>모의 체결입니다. 서버가 주문 이후에 관측한 체결가가 조건을 충족하면 그 가격으로 전량 체결되며, 호가 잔량과 체결 순서는 재현하지 않습니다.</p>
          <p>미체결 매수 금액은 현금 안에서 예약될 뿐 총자산에서 빠지지 않고, 미체결 매도 수량도 체결 전까지 보유 자산에 포함됩니다.</p></InfoTip></h2>
      <div className="segmented segmented-sm" role="group" aria-label="주문 구분">
        <button type="button" aria-pressed={tab === 'open'} onClick={() => setTab('open')}>미체결 주문{state.data && <span className="num"> {open.length}</span>}</button>
        <button type="button" aria-pressed={tab === 'past'} onClick={() => setTab('past')}>주문 내역</button>
      </div>
    </div>
    {state.failed && <p className="data-message" data-state="error" role="alert">{state.data ? '주문의 최신 상태를 확인하지 못했습니다.' : '주문을 불러오지 못했습니다. 주문이 없는 것이 아니라 확인하지 못한 상태입니다.'} {retry}</p>}
    {message && <p className="data-message" data-state="error" role="alert">{message}</p>}
    {!state.data ? (state.failed ? null : <LoadingSkeleton message="주문을 불러오는 중입니다." shape="rows" />)
      : shown.length === 0 ? <p className="state" role="status">{tab === 'open' ? '미체결 주문이 없습니다.' : '종료된 주문이 없습니다.'}</p>
      : <ProgressiveList key={tab} rows={shown}>{rows => <ul className="order-list">{rows.map(order => {
        const note = orderNote(order)
        return <li key={order.id}>
          <div className="order-head">
            <b className={order.side === 'buy' ? 'up' : 'down'}>{order.side === 'buy' ? '매수' : '매도'}</b>
            <strong>{ownerName(order) ?? order.name ?? order.symbol}</strong>
            <span className="order-status" data-status={order.status}>{statusLabels[order.status]}</span>
            {isActive(order) && <button type="button" className="button button-sm" disabled={cancelling !== undefined}
              aria-label={`${ownerName(order) ?? order.name ?? order.symbol} ${order.side === 'buy' ? '매수' : '매도'} 주문 취소`} onClick={() => cancel(order)}>{cancelling === order.id ? '취소 중…' : '주문 취소'}</button>}
          </div>
          <dl className="order-facts">
            <div><dt>지정가</dt><dd className="num">{formatMoney(order.limitPrice, order.currency)}</dd></div>
            <div><dt>수량</dt><dd className="num">{financialNumber(order.quantity, 0)}주</dd></div>
            {isActive(order) && <div><dt>{order.side === 'buy' ? '예약금' : '예약 수량'}</dt><dd className="num">{order.side === 'buy' ? formatMoney(order.reservedKrw, 'KRW') : `${financialNumber(order.reservedQuantity, 0)}주`}</dd></div>}
            {order.status === 'filled' && order.fillPrice !== undefined && <div><dt>체결가</dt><dd className="num">{formatMoney(order.fillPrice, order.currency)}</dd></div>}
            {order.status === 'filled' && order.fillFxRate !== undefined && <div><dt>체결 환율</dt><dd className="num">{financialRate(order.fillFxRate, 'KRW')}</dd></div>}
            <div><dt>접수</dt><dd className="num">{kstText(order.placedAt)}</dd></div>
            {isActive(order) ? <div><dt>만료</dt><dd className="num">{kstText(order.expiresAt)}</dd></div>
              : order.closedAt && <div><dt>{statusLabels[order.status] === '체결 완료' ? '체결' : statusLabels[order.status]}</dt><dd className="num">{kstText(order.closedAt)}</dd></div>}
          </dl>
          {note && <p className="order-note">{note}</p>}
        </li>
      })}</ul>}</ProgressiveList>}
  </section>
}
