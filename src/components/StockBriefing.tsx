import { useMemo, useSyncExternalStore } from 'react'
import { LineChart } from 'lucide-react'
import { InfoTip } from './InfoTip'
import { buildBriefing } from '../services/stockBriefing'
import { formatAnalysisPrice, type PriceDisplay } from '../services/analysisPrices'
import { strategyById, useDiscovery } from '../services/discovery'
import { cachedName } from '../services/symbolNames'
import { apiBacked } from '../services/financeService'
import type { TechnicalAnalysis } from '../services/technicalAnalysis'
import type { Company } from './KeyFigures'

const query = '(max-width: 767px)'
export const useNarrow = () => useSyncExternalStore(change => {
  const media = window.matchMedia(query)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}, () => window.matchMedia(query).matches, () => false)

/** Short reading of the confirmed daily bars already analysed on this page. The live price never enters it. */
export function StockBriefing({ analysis, company, display, tradingDate, close, stale }: {
  analysis: TechnicalAnalysis; company: Company; display: PriceDisplay; tradingDate: string | null; close: number | null; stale: boolean
}) {
  const briefing = useMemo(() => buildBriefing(analysis, display), [analysis, display.unit, display.tick])
  // The stored batch result, shared with the discovery screen and cached; opening a stock never runs an analysis.
  const discovery = useDiscovery(apiBacked)
  const market = discovery?.data?.markets[company.market]
  const row = market?.rows?.find(item => item.s === company.symbol && item.st !== 'released')
  const found = row ? row.strategies.filter(item => item.st !== 'released').map(item => strategyById(item.id)?.name ?? item.id).join(' · ') : null
  const showCharts = () => {
    const advanced = document.querySelector<HTMLDetailsElement>('details.technical-advanced')
    if (!advanced) return
    advanced.open = true
    advanced.scrollIntoView({ block: 'start' })
  }
  return <section className="stock-briefing" data-tone={briefing.tone} aria-label="종목 분석 브리핑">
    <header>
      <small>{cachedName(company) ?? company.symbol} · {company.market === 'KR' ? '국내' : '미국'}</small>
      <InfoTip label="브리핑 기준">
        <p>확정 일봉에 이미 계산된 지표를 규칙으로 요약한 문구입니다. 현재가(장중 시세)는 반영하지 않습니다.</p>
        <p>매매 권유나 가격 예측이 아닙니다.</p>
      </InfoTip>
    </header>
    <h3>{briefing.headline}</h3>
    <p>{briefing.text}</p>
    <dl>
      {briefing.rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      {row ? <div><dt>자동발굴</dt><dd>{found || '조건 충족'}{market?.tradingDate && ` · ${market.tradingDate} 기준`}</dd></div>
        : market?.rows && <div><dt>자동발굴</dt><dd>현재 발굴 목록에 없음 (미충족 또는 분석 대상 밖)</dd></div>}
    </dl>
    <footer>
      <small>{tradingDate ? <>분석 기준: <time dateTime={tradingDate}>{tradingDate}</time> 확정 일봉{close !== null && ' · 종가 ' + formatAnalysisPrice(close, display.unit)}{stale && ' · 갱신 지연'}</> : '분석 기준일 미확보'}</small>
      <button type="button" className="button button-sm" onClick={showCharts}><LineChart size={14} aria-hidden="true" /> 상세 기술 분석</button>
    </footer>
  </section>
}
