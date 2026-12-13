import type { DailyOhlcvBar } from '../types/marketDataProvider'
import { pricePosition } from '../services/pricePosition'
import { financialPercent } from '../services/financialNumbers'
import { formatAnalysisPrice, formatMetric, type PriceDisplay } from '../services/analysisPrices'
import { InfoTip } from './InfoTip'

// Semicircle: value 0 at the left end, 100 at the right end.
const point = (value: number, radius: number) => {
  const angle = Math.PI * (1 - value / 100)
  return `${(60 + radius * Math.cos(angle)).toFixed(2)} ${(60 - radius * Math.sin(angle)).toFixed(2)}`
}
const arc = (from: number, to: number) => `M ${point(from, 50)} A 50 50 0 0 1 ${point(to, 50)}`
const rsiZone = (value: number) => value >= 70 ? '과매수' : value <= 30 ? '과매도' : '중립'

/** 52-week position and RSI(14) side by side, from the daily bars the analysis already loaded. */
export function PriceGauges({ bars, rsi, rsiNote, display, stale }: {
  bars: readonly DailyOhlcvBar[]; rsi: number | null; rsiNote?: string; display: PriceDisplay; stale?: boolean
}) {
  const range = pricePosition(bars)
  const title = !range || range.fullYear ? '52주 가격 위치' : `${range.sessions}일 가격 위치`
  return <section className="price-gauges" aria-label="가격 위치와 RSI">
    <div className="gauge-card">
      <h3>{title} <InfoTip label={title + ' 설명'}>
        <p>기간 안의 가장 낮은 가격을 0%, 가장 높은 가격을 100%로 볼 때 마지막 확정 종가의 위치입니다.</p>
        {range && <p><time dateTime={range.from}>{range.from}</time>~<time dateTime={range.to}>{range.to}</time> 고가·저가 기준{!range.fullYear && ' · 1년치가 안 되어 확보한 기간만 사용'}</p>}
      </InfoTip></h3>
      {range ? <>
        <strong className="num">{financialPercent(range.position * 100)}</strong>
        <div className="range-track" role="img" aria-label={`저가 ${formatAnalysisPrice(range.low, display.unit)}부터 고가 ${formatAnalysisPrice(range.high, display.unit)} 사이 ${financialPercent(range.position * 100)} 위치`}>
          <i style={{ left: range.position * 100 + '%' }} /></div>
        <div className="range-ends num"><span>저 {formatAnalysisPrice(range.low, display.unit)}</span><span>고 {formatAnalysisPrice(range.high, display.unit)}</span></div>
      </> : <strong className="state-word">산출 불가</strong>}
      {stale && <small>갱신 지연</small>}
    </div>
    <div className="gauge-card">
      <h3>RSI 14 <InfoTip label="RSI 14 설명">
        <p>최근 14봉의 상승폭과 하락폭을 비교한 값입니다. 70 이상은 과매수, 30 이하는 과매도 참고 구간이며 매매 신호가 아닙니다.</p>
        {rsiNote && <p>{rsiNote}</p>}
      </InfoTip></h3>
      {rsi !== null ? <>
        <svg className="rsi-gauge" viewBox="0 0 120 68" role="img" aria-label={`RSI ${formatMetric(rsi, 1)}, ${rsiZone(rsi)}`}>
          <path className="edge" d={arc(0, 29)} /><path className="middle" d={arc(31, 69)} /><path className="edge" d={arc(71, 100)} />
          <line x1="60" y1="60" x2={point(rsi, 40).split(' ')[0]} y2={point(rsi, 40).split(' ')[1]} /><circle cx="60" cy="60" r="3.5" />
        </svg>
        <strong className="num">{formatMetric(rsi, 1)} <small>{rsiZone(rsi)}</small></strong>
      </> : <strong className="state-word">산출 불가</strong>}
      {stale && <small>갱신 지연</small>}
    </div>
  </section>
}
