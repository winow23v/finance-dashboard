import { ArrowUpRight, Briefcase } from 'lucide-react'
import { usePortfolio } from '../../storage/usePortfolio'
import { financialPercent } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { href } from '../../services/routes'

/** Today's P&L and value of the real account, per currency (never mixed without a rate). */
export function PortfolioSnapshot({ userId, live }: { userId?: string; live: boolean }) {
  const { totals, dayChange } = usePortfolio({ userId, live })
  return <section className="panel side-card" aria-labelledby="portfolio-snapshot-title">
    <header className="side-card-head">
      <h2 id="portfolio-snapshot-title"><Briefcase size={16} strokeWidth={1.75} aria-hidden="true" />오늘의 손익</h2>
    </header>
    {!totals.length ? <p className="side-empty">기록한 거래가 없습니다. <a href={href('portfolio')}>거래 추가</a></p>
      : <ul className="side-rows">{totals.map(total => {
        const day = dayChange.find(item => item.currency === total.currency)
        const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'
        return <li key={total.currency} className="pnl-row">
          <span>{total.currency === 'KRW' ? '원화 자산' : '달러 자산'}<small className="num">평가 {formatMoney(total.marketValue, total.currency)}{total.priced < total.open && ` · 시세 미확인 ${total.open - total.priced}종목 제외`}</small></span>
          <span className="pnl-values">
            {day && day.known > 0 ? <strong className={'num ' + tone(day.amount)}>{formatMoney(day.amount, total.currency, true)}</strong> : <strong className="num">—</strong>}
            <small className={'num ' + tone(total.unrealizedPnl)}>누적 {formatMoney(total.unrealizedPnl, total.currency, true)}{total.returnPercent !== null && ` (${financialPercent(total.returnPercent, true)})`}</small>
          </span>
        </li>
      })}</ul>}
    <a className="text-link side-card-more" href={href('portfolio')}>포트폴리오<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
  </section>
}
