import { ArrowUpRight, Briefcase } from 'lucide-react'
import { useMemberPortfolio, usePortfolio } from '../../storage/usePortfolio'
import { principalOf, type AccountState } from '../../services/portfolioApi'
import { combinedKrw, paperSummary, type Transaction } from '../../services/portfolio'
import { financialPercent } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { href } from '../../services/routes'

const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
type Props = { userId?: string; live: boolean; usdKrw: number | null }

/** Real and practice accounts side by side, computed with the same functions as the portfolio page; never added together. */
export function PortfolioSnapshot({ userId, live, usdKrw }: Props) {
  const view = useMemberPortfolio(userId)
  return <section className="panel portfolio-summary" aria-labelledby="portfolio-snapshot-title">
    <header className="side-card-head">
      <h2 id="portfolio-snapshot-title"><Briefcase size={16} strokeWidth={1.75} aria-hidden="true" />내 포트폴리오</h2>
      <a className="text-link" href={href('portfolio')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!userId ? <p className="side-empty">로그인하면 내 계좌를 볼 수 있습니다. <a href={href('portfolio')}>샘플 보기</a></p>
      : view.data ? <>
        {view.failed && <p className="side-empty" role="status">최신 내용을 확인하지 못해 마지막으로 불러온 값을 표시합니다.</p>}
        <div className="account-summaries">
          <RealAccount key={view.data.real.id} transactions={view.data.real.transactions} live={live} usdKrw={usdKrw} />
          <PaperAccount key={view.data.paper.id} account={view.data.paper} live={live} usdKrw={usdKrw} />
        </div>
      </> : <p className="side-empty" role="status">{view.failed ? '계좌를 불러오지 못했습니다.' : '계좌를 불러오는 중입니다.'}</p>}
  </section>
}

function Figures({ totalLabel, total, pnl, percent, pnlLabel, percentLabel }: { totalLabel: string; total: number; pnl: number; percent: number | null; pnlLabel: string; percentLabel: string }) {
  return <dl className="account-figures">
    <div><dt>{totalLabel}</dt><dd className="num">{formatMoney(total, 'KRW')}</dd></div>
    <div><dt>{pnlLabel}</dt><dd className={'num ' + tone(pnl)}>{formatMoney(pnl, 'KRW', true)}</dd></div>
    <div><dt>{percentLabel}</dt><dd className={'num ' + tone(percent)}>{percent === null ? '—' : financialPercent(percent, true)}</dd></div>
  </dl>
}

type Valuation = { live: boolean; usdKrw: number | null }

function RealAccount({ transactions, live, usdKrw }: Valuation & { transactions: Transaction[] }) {
  const { valued, totals, dayChange } = usePortfolio({ transactions, live })
  const open = valued.filter(row => row.quantity > 0)
  const unpriced = open.filter(row => row.marketValue === null).length
  const combined = combinedKrw(totals, usdKrw)
  const today = dayChange.filter(item => item.known > 0)
  return <div className="account-summary">
    <h3>실전 계좌</h3>
    {!transactions.length ? <p className="side-empty">기록한 거래가 없습니다. <a href={href('portfolio')}>거래 추가</a></p>
      : !open.length ? <p className="side-empty">보유 종목이 없습니다.</p>
        : unpriced === open.length ? <p className="side-empty" role="status">보유 {open.length}종목의 시세를 확인하지 못했습니다.</p>
          : !combined ? <p className="side-empty" role="status">환율을 확인하지 못해 합산할 수 없습니다.</p> : <>
            <Figures totalLabel="주식 평가금액" total={combined.marketValue} pnl={combined.unrealizedPnl} percent={combined.returnPercent} pnlLabel="주식 평가손익" percentLabel="주식 평가수익률" />
            <small className="num">
              {today.length > 0 && <>전일 대비 {today.map(item => <b key={item.currency} className={tone(item.amount)}> {formatMoney(item.amount, item.currency, true)}</b>)} · </>}
              {open.some(row => row.currency === 'USD') ? '원화 환산' : '원화 자산'}{unpriced > 0 && ` · 시세 미확인 ${unpriced}종목 제외`}
            </small>
          </>}
  </div>
}

function PaperAccount({ account, live, usdKrw }: Valuation & { account: AccountState }) {
  const { valued } = usePortfolio({ transactions: account.transactions, live })
  // Every stored dollar practice trade carries the rate of its day.
  const practice = paperSummary(account.transactions, principalOf(account.cash), valued, [], usdKrw)
  return <div className="account-summary">
    <h3>모의 계좌</h3>
    {!account.cash.length && !account.transactions.length ? <p className="side-empty">충전 전입니다. <a href={href('portfolio')}>시작하기</a></p>
      : practice.total === null ? <p className="side-empty" role="status">{practice.unpriced ? `시세 미확인 ${practice.unpriced}종목이 있어 계산할 수 없습니다.` : '환율을 확인하지 못해 계산할 수 없습니다.'}</p> : <>
        <Figures totalLabel="총자산" total={practice.total} pnl={practice.pnl ?? 0} percent={practice.returnPercent} pnlLabel="총손익" percentLabel="계좌 전체 수익률" />
        <small className="num">주식 <span>{formatMoney(practice.holdingsValue ?? 0, 'KRW')}</span> · 주문 가능 현금 <span>{formatMoney(practice.cash ?? 0, 'KRW')}</span> · 실전 자산에 합산하지 않음</small>
      </>}
  </div>
}
