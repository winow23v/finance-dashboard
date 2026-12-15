import { FxBasis, type FxBasisInfo } from '../FxBasis'
import { useVix } from '../../services/useVix'
import { financialNumber, financialRate, financialPercent } from '../../services/financialNumbers'
import type { FredIndicator } from '../../types/finance'

const point = (value: number, radius: number) => {
  const angle = Math.PI * (1 - value / 50)
  return [60 + radius * Math.cos(angle), 60 - radius * Math.sin(angle)].map(part => part.toFixed(2))
}
const arc = (from: number, to: number) => `M ${point(from, 50).join(' ')} A 50 50 0 0 1 ${point(to, 50).join(' ')}`
// Common reading of the VIX level; a reference only, not a signal.
const vixZone = (value: number) => value >= 30 ? '변동성 높음' : value >= 20 ? '변동성 주의' : '변동성 낮음'

/**
 * USD/KRW, US 10-year yield and VIX in one place, from data the page already loads. VIX is the Cboe daily close that the
 * server offers to the owner only (and only while it is switched on); everyone else sees why it is missing.
 */
export function MacroThermometer({ usdKrw, tenYear, admin }: {
  usdKrw?: FxBasisInfo & { rate: number | null }; tenYear?: FredIndicator; admin: boolean
}) {
  const vix = useVix(admin)
  const value = vix && vix !== 'error' ? Math.min(50, Math.max(0, vix.value)) : null
  return <section className="panel macro-thermometer" aria-label="매크로 체온계">
    <div className="panel-heading compact"><h2>매크로 체온계</h2></div>
    <div className="macro-cards">
      <div className="gauge-card">
        <h3>VIX</h3>
        {vix && vix !== 'error' && value !== null ? <>
          <svg className="rsi-gauge" viewBox="0 0 120 68" role="img" aria-label={`VIX ${financialNumber(vix.value)}, ${vixZone(vix.value)}`}>
            <path className="middle" d={arc(0, 19.5)} /><path className="edge" d={arc(20.5, 29.5)} /><path className="high" d={arc(30.5, 50)} />
            <line x1="60" y1="60" x2={point(value, 40)[0]} y2={point(value, 40)[1]} /><circle cx="60" cy="60" r="3.5" />
          </svg>
          <strong className="num">{financialNumber(vix.value)} <small>{vixZone(vix.value)}</small></strong>
          <small>{vix.source} 일 종가 · 기준일 {vix.tradingDate}{vix.changePercent !== null && ` · ${financialPercent(vix.changePercent, true)}`} · 20·30 구간은 참고용</small>
        </> : <><strong>데이터 없음</strong><small>{vix === 'error' ? 'VIX를 불러오지 못했습니다.' : admin ? '현재 VIX를 제공하지 않습니다.' : 'VIX는 회원에게 제공하지 않습니다.'}</small></>}
      </div>
      <div className="gauge-card">
        <h3>원/달러 환율</h3>
        {usdKrw?.rate ? <><strong className="num">{financialRate(usdKrw.rate, 'KRW')}원</strong>
          <small><FxBasis basis={usdKrw} /></small></>
          : <><strong>데이터 없음</strong><small>환율을 확인하지 못했습니다.</small></>}
      </div>
      <div className="gauge-card">
        <h3>미국 10년물 금리</h3>
        {tenYear && tenYear.value !== null ? <><strong className="num">{financialNumber(tenYear.value)}%</strong>
          <small>FRED DGS10{tenYear.observationDate && ` · ${tenYear.observationDate} 기준`}</small></>
          : <><strong>데이터 없음</strong><small>FRED 지표를 확인하지 못했습니다.</small></>}
      </div>
    </div>
  </section>
}
