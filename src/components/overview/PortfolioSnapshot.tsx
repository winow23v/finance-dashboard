import { useState } from 'react'
import { ArrowUpRight, Briefcase } from 'lucide-react'
import { defaultPaperSeed, paperSeedKey, usePortfolio } from '../../storage/usePortfolio'
import { guestPreferences } from '../../storage/guestStorage'
import { combinedKrw, paperSummary } from '../../services/portfolio'
import { historyCache, historyPath, parseHistory } from '../../services/fxRates'
import { usePublicData } from '../../services/usePublicData'
import { financialPercent } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { href } from '../../services/routes'

const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'
type Props = { userId?: string; live: boolean; usdKrw: number | null }

/** Real and practice accounts side by side, computed with the same functions as the portfolio page; never added together. */
export function PortfolioSnapshot(props: Props) {
  return <section className="panel portfolio-summary" aria-labelledby="portfolio-snapshot-title">
    <header className="side-card-head">
      <h2 id="portfolio-snapshot-title"><Briefcase size={16} strokeWidth={1.75} aria-hidden="true" />내 포트폴리오</h2>
      <a className="text-link" href={href('portfolio')}>상세 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    <div className="account-summaries">
      <RealAccount {...props} />
      <PaperAccount {...props} />
    </div>
  </section>
}

function Figures({ total, pnl, percent, pnlLabel }: { total: number; pnl: number; percent: number | null; pnlLabel: string }) {
  return <dl className="account-figures">
    <div><dt>총자산</dt><dd className="num">{formatMoney(total, 'KRW')}</dd></div>
    <div><dt>{pnlLabel}</dt><dd className={'num ' + tone(pnl)}>{formatMoney(pnl, 'KRW', true)}</dd></div>
    <div><dt>수익률</dt><dd className={'num ' + tone(percent)}>{percent === null ? '—' : financialPercent(percent, true)}</dd></div>
  </dl>
}

function RealAccount({ userId, live, usdKrw }: Props) {
  const { transactions, valued, totals, dayChange } = usePortfolio({ userId, live })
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
            <Figures total={combined.marketValue} pnl={combined.unrealizedPnl} percent={combined.returnPercent} pnlLabel="평가손익" />
            <small className="num">
              {today.length > 0 && <>전일 대비 {today.map(item => <b key={item.currency} className={tone(item.amount)}> {formatMoney(item.amount, item.currency, true)}</b>)} · </>}
              {combined.rate ? '원화 환산' : '원화 자산만'}{unpriced > 0 && ` · 시세 미확인 ${unpriced}종목 제외`}
            </small>
          </>}
  </div>
}

function PaperAccount({ userId, live, usdKrw }: Props) {
  const { transactions, valued } = usePortfolio({ account: 'paper', userId, live })
  const [seed] = useState(() => {
    const stored = guestPreferences.load(paperSeedKey(userId))
    return typeof stored === 'number' && stored > 0 ? stored : defaultPaperSeed
  })
  // USD practice trades convert at the trade date's rate, as on the portfolio page (same cached history).
  const usdLedger = transactions.some(tx => tx.currency === 'USD')
  const history = usePublicData(usdLedger && live ? historyPath('USD/KRW', '1Y') : undefined, 0, parseHistory, undefined, false, historyCache)
  const rates = history?.data?.points ?? (!live && usdKrw ? transactions.map(tx => ({ observationDate: tx.date, rate: usdKrw })) : [])
  const practice = paperSummary(transactions, seed, valued, rates, usdKrw)
  return <div className="account-summary">
    <h3>모의 계좌</h3>
    {!transactions.length ? <p className="side-empty">모의 거래가 없습니다. <a href={href('portfolio')}>시작하기</a></p>
      : practice.total === null ? <p className="side-empty" role="status">{practice.unpriced ? `시세 미확인 ${practice.unpriced}종목이 있어 계산할 수 없습니다.`
        : practice.missingRates && !history ? '거래일 환율 조회 중' : '환율을 확인하지 못해 계산할 수 없습니다.'}</p> : <>
        <Figures total={practice.total} pnl={practice.pnl ?? 0} percent={practice.returnPercent} pnlLabel="총손익" />
        <small className="num">잔여 현금 {formatMoney(practice.cash ?? 0, 'KRW')} · 실전 자산에 합산하지 않음</small>
      </>}
  </div>
}
