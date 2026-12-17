import { financialNumber } from '../../services/financialNumbers'
import { ownerName, useSymbolNames } from '../../services/symbolNames'
import { holdingKey } from '../../services/portfolio'
import type { SellCandidate } from '../../services/tradeEntry'
import type { PickedStock } from '../StockPicker'

const count = (value: number) => financialNumber(value, value % 1 ? 4 : 0)

/** The sell side's stock choice: this account's holdings and nothing else. No search and no suggestions. */
export function SellPicker({ candidates, value, onPick, empty = '매도할 수 있는 보유 종목이 없습니다.' }: {
  candidates: readonly SellCandidate[]; value: PickedStock | null; onPick: (stock: PickedStock) => void; empty?: string
}) {
  useSymbolNames()
  if (!candidates.length) return <p className="sell-picker-empty" role="status">{empty}</p>
  const selected = value ? holdingKey(value) : ''
  return <ul className="sell-picker" aria-label="매도할 보유 종목">
    {candidates.map(({ stock, held, reserved, sellable, reason }) => <li key={holdingKey(stock)}>
      <button type="button" aria-pressed={selected === holdingKey(stock)} disabled={!!reason} onClick={() => onPick(stock)}>
        <span className="sell-picker-name"><b>{ownerName(stock) ?? stock.name}</b><small>{stock.market === 'KR' ? '국내' : '미국'} · {stock.symbol}</small></span>
        <span className="sell-picker-figures num">
          <span>보유 {count(held)}주{reserved > 0 && ` · 예약 ${count(reserved)}주`}</span>
          <b>매도 가능 {count(sellable)}주</b>
        </span>
        {reason && <small className="sell-picker-reason">{reason}</small>}
      </button>
    </li>)}
  </ul>
}
