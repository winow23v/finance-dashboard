import { lazy, Suspense, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { InfoTip } from './InfoTip'
import { useNarrow } from './StockBriefing'
import { financialNumber } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import { cumulativeRealized, dayTone, monthCells, shiftMonth, tradingDays } from '../services/realizedCalendar'
import type { replayLedger } from '../services/performance'
import type { Transaction } from '../services/portfolio'

const PriceChart = lazy(() => import('./charts/PriceChart').then(module => ({ default: module.PriceChart })))
const periods = [['1M', 31], ['3M', 92], ['1Y', 366], ['전체', null]] as const
const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
const won = (value: number) => formatMoney(value, 'KRW', true)
const toneLabel = { none: '거래 없음', trade: '매수만', up: '수익일', down: '손실일', flat: '손익 0', unknown: '원화 환산 불가' }
const weekdays = ['일', '월', '화', '수', '목', '금', '토']

/** Cumulative realized P&L and a month calendar of one account's executed trades. Accounts are never combined. */
export function RealizedPerformance({ transactions, ledger }: { transactions: readonly Transaction[]; ledger: ReturnType<typeof replayLedger> }) {
  const narrow = useNarrow()
  const [open, setOpen] = useState<boolean | null>(null)
  const shown = open ?? !narrow
  const [period, setPeriod] = useState<typeof periods[number][0]>('전체')
  const days = useMemo(() => tradingDays(transactions, ledger.closed, ledger.refused), [transactions, ledger])
  const dates = useMemo(() => [...days.keys()].sort(), [days])
  const [month, setMonth] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const points = useMemo(() => {
    const span = periods.find(([id]) => id === period)![1]
    return cumulativeRealized(days, span === null ? null : new Date(Date.parse(kstToday()) - span * 86_400_000).toISOString().slice(0, 10))
  }, [days, period])
  const unknown = useMemo(() => [...days.values()].reduce((sum, day) => sum + day.unknown, 0), [days])
  if (!dates.length) return null
  const current = month ?? dates.at(-1)!.slice(0, 7)
  const day = picked?.startsWith(current) ? days.get(picked) : undefined
  return <details className="realized-performance" open={shown}>
    <summary onClick={event => { event.preventDefault(); setOpen(!shown) }}>누적 실현손익 · 매매 달력</summary>
    {shown && <div className="rp-grid">
      <div className="rp-chart">
      <h4 className="with-info">누적 실현손익 (원화)<InfoTip label="실현손익 계산 기준">
        <p>이 계좌에 체결 기록이 있는 매도만, 평균 단가 기준으로 수수료·세금을 반영해 계산합니다. 평가손익·입출금·주문 예약금은 포함하지 않습니다.</p>
        <p>미국 주식은 거래에 기록된 환율로 환산하며, 기록이 없는 매도는 제외합니다. 현재 환율로 다시 계산하지 않습니다.</p>
      </InfoTip></h4>
      <div className="periods" role="group" aria-label="기간">
        {periods.map(([id]) => <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)}>{id}</button>)}
      </div>
      {points.length ? <><p className="price-note">{period} 누적 <strong className="num">{won(points.at(-1)!.close)}</strong></p>
        <Suspense fallback={<p className="state" role="status">차트를 준비하는 중…</p>}>
          <PriceChart bars={points} mode="line" height={200} baseline={0} readout="value" label="누적 실현손익 추이" formatPrice={value => financialNumber(value, 0)} />
        </Suspense></>
        : <p className="state" role="status">이 기간에 원화로 확인되는 실현손익이 없습니다.</p>}
      {unknown > 0 && <p className="data-message" data-state="info" role="status">거래 당시 환율이 없는 매도 {unknown}건은 제외했습니다.</p>}
      </div>
      <div className="rp-calendar">
      <h4>매매 달력</h4>
      <div className="trade-calendar-head">
        <button type="button" className="icon-button" aria-label="이전 달" onClick={() => setMonth(shiftMonth(current, -1))}><ChevronLeft size={18} aria-hidden="true" /></button>
        <strong aria-live="polite">{current.replace('-', '년 ')}월</strong>
        <button type="button" className="icon-button" aria-label="다음 달" onClick={() => setMonth(shiftMonth(current, 1))}><ChevronRight size={18} aria-hidden="true" /></button>
      </div>
      <div className="trade-calendar">
        {weekdays.map(label => <span key={label} className="trade-calendar-weekday" aria-hidden="true">{label}</span>)}
        {monthCells(current).map((date, index) => {
          if (!date) return <span key={'pad' + index} aria-hidden="true" />
          const info = days.get(date), tone = dayTone(info)
          if (!info) return <span key={date} className="trade-calendar-day" data-tone="none">{Number(date.slice(8))}</span>
          return <button key={date} type="button" className="trade-calendar-day" data-tone={tone} aria-pressed={picked === date}
            aria-label={`${date} ${toneLabel[tone]} · 거래 ${info.trades.length}건${info.pnlKrw !== null ? ' · 실현손익 ' + won(info.pnlKrw) : ''}`}
            onClick={() => setPicked(picked === date ? null : date)}>
            {Number(date.slice(8))}<small>{info.trades.length}건</small>
          </button>
        })}
      </div>
      <ul className="trade-calendar-legend">{(['up', 'down', 'trade', 'unknown'] as const).map(tone => <li key={tone} data-tone={tone}><i aria-hidden="true" />{toneLabel[tone]}</li>)}</ul>
      {day ? <div className="trade-calendar-detail" role="status">
        <p><strong>{day.date}</strong> · {toneLabel[dayTone(day)]}{day.pnlKrw !== null && <> · 실현손익 <span className="num">{won(day.pnlKrw)}</span></>}{day.unknown > 0 && ` · 환산 불가 ${day.unknown}건`}</p>
        <ul>{day.trades.map(tx => <li key={tx.id}>{tx.side === 'buy' ? '매수' : '매도'} {tx.name ?? tx.symbol} · <span className="num">{financialNumber(tx.quantity, tx.quantity % 1 ? 4 : 0)}주 × {formatMoney(tx.price, tx.currency)}</span></li>)}</ul>
      </div> : <p className="price-note">거래가 있는 날짜를 누르면 그날의 체결 내역을 봅니다.</p>}
      </div>
    </div>}
  </details>
}
