import { useCompanyAnalysis } from './StockInsights'
import { formatWon } from '../services/formatWon'
import { formatMetric } from '../services/analysisPrices'

export type Company = {
  symbol: string; market: 'KR' | 'US'
  /** ETF/ETN and other products without company financials. */
  fund?: boolean
  /** KRX market capitalisation of the listing; undefined while it is read. US caps are not collected. */
  marketCap?: number | null
}

/** Market cap, PER, PBR, trend and reward-to-risk at the top of a stock page. A value that cannot be had is never 0. */
export function KeyFigures({ symbol, market, fund, marketCap, trend, rewardRisk }: Company & { trend: string; rewardRisk: number | null }) {
  const result = useCompanyAnalysis(fund ? undefined : symbol, market)
  const data = result?.data
  // Latest fiscal year by its label, whatever order the series arrives in.
  const loss = ([...(data?.annual ?? [])].sort((a, b) => a.year.localeCompare(b.year)).at(-1)?.netIncome ?? 0) < 0
  const multiple = (value: number | null | undefined, lossAware: boolean) => fund ? '해당 없음'
    : !result ? '조회 중' : !data ? '미제공' : typeof value === 'number' && value > 0 ? value.toFixed(2) + '배'
      : lossAware && loss ? '적자' : '산출 불가'
  const cap = market === 'US' ? '미제공' : marketCap === undefined ? '조회 중' : marketCap === null ? '미제공' : formatWon(marketCap)
  return <dl className="key-figures" aria-label="핵심 지표">
    <div><dt>시가총액</dt><dd className="num">{fund && market === 'US' ? '해당 없음' : cap}</dd></div>
    <div><dt>PER <small>연간</small></dt><dd className="num">{multiple(data?.valuation?.per, true)}</dd></div>
    <div><dt>PBR <small>연간</small></dt><dd className="num">{multiple(data?.valuation?.pbr, false)}</dd></div>
    <div><dt>추세</dt><dd>{trend}</dd></div>
    <div><dt>손익비</dt><dd className="num">{rewardRisk === null ? '계산 불가' : formatMetric(rewardRisk) + ':1'}</dd></div>
  </dl>
}
