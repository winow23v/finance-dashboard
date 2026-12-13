import { useEffect, useState } from 'react'
import { readTossShared } from '../services/tossIndicesShared'
import { useTossDaily } from '../services/useTossOwner'
import { intradayIndicators, type IntradayIndicators, type TossCandleResponse } from '../services/tossHistory'
import { calculateTechnicalIndicators, completedMonthlyBars, completedWeeklyBars, ohlcvQuality, technicalQualityMessage } from '../services/technicalIndicators'
import type { MarketDailyHistory } from '../types/marketDataProvider'
import { SegmentTabs } from './SegmentTabs'

// Owner-only. Toss daily bars (adjusted series; unadjusted used as evidence only) feed the same indicator engine as KRX/US.
// Nothing is rendered when the owner API is unavailable. The quality gates of the engine are not relaxed here.
type Intraday = { result: IntradayIndicators; minutes: number } | null
const num = (value: number | null | undefined, digits = 2) => value === null || value === undefined || !Number.isFinite(value) ? 'N/A' : value.toLocaleString('ko-KR', { maximumFractionDigits: digits })

function Table({ title, history, note }: { title: string; history: MarketDailyHistory; note?: string }) {
  const quality = ohlcvQuality(history)
  const result = calculateTechnicalIndicators(history)
  if (!result) return <p className="state">{title}: {technicalQualityMessage(quality)}</p>
  return <div>
    <p className="heatmap-meta">{title} · {result.tradingDate} 기준 · {technicalQualityMessage(quality)}{note ? ` ${note}` : ''}</p>
    <dl className="stock-detail-fields">
      <div><dt>SMA 365</dt><dd>{num(result.sma[365])}</dd></div>
      {[20, 50, 100, 200].map(period => <div key={period}><dt>EMA {period} ({result.smoothing[period]?.state === 'stable' ? '안정' : result.smoothing[period]?.state === 'warming-up' ? '초기화 구간' : '데이터 부족'})</dt><dd>{num(result.ema[period])}</dd></div>)}
      <div><dt>RSI 14</dt><dd>{num(result.rsi14)}</dd></div>
      <div><dt>MACD / Signal / Hist</dt><dd>{num(result.macd.line)} / {num(result.macd.signal)} / {num(result.macd.histogram)}</dd></div>
      <div><dt>OBV</dt><dd>{result.obv ? num(result.obv.value, 0) : 'N/A (거래량 조정 기준 미확인)'}</dd></div>
    </dl>
  </div>
}

const asHistory = (history: MarketDailyHistory, bars: MarketDailyHistory['bars']): MarketDailyHistory => ({ ...history, bars })

export function TossTechnical({ symbol }: { symbol: string }) {
  // Daily bars come from the shared hook (one request for both the main analysis and this panel).
  const { result: daily } = useTossDaily(symbol)
  const [intraday, setIntraday] = useState<Intraday>(null)
  useEffect(() => {
    if (import.meta.env.VITE_DATA_MODE === 'sample') return
    let active = true
    setIntraday(null)
    // Shared read: reopening the same stock within 25 s reuses the response instead of requesting it again.
    void readTossShared(`/api/v1/toss/candles/${encodeURIComponent(symbol)}?interval=15m&count=53&adjusted=true`, 0).then(
      value => { if (active) setIntraday({ result: intradayIndicators((value as TossCandleResponse).bars, 15), minutes: 15 }) }, () => undefined)
    return () => { active = false }
  }, [symbol])
  if (!daily) return null
  const history = daily.history
  return <section className="technical-detail-group" aria-label="토스 일봉 기술적 분석">
    <h3>토스 보조 분석: 주봉 · 월봉 · 15분봉 <small>(토스증권 Open API · 일봉 지표는 위 종합 분석에 통합)</small></h3>
    <p className="heatmap-meta">
      수정주가 일봉 {daily.received}/{daily.requested}개{daily.shortfall ? ' · 요청 개수 미달' : ''}{history?.bars.at(-1) ? ` · 최신 ${history.bars.at(-1)!.tradingDate}` : ''}
    </p>
    {/* Data-quality warnings stay visible; only the explanatory detail is folded. */}
    {(daily.gaps.length > 0 || daily.volumeAdjustment === 'unknown' || daily.basisChanges.length > 0) && <p className="heatmap-meta" role="status">
      {daily.gaps.length ? `연속성 경고: ${daily.gaps.map(gap => `${gap.from}~${gap.to}`).join(', ')}. ` : ''}
      {daily.basisChanges.length ? `가격 기준 변경 ${daily.basisChanges.length}건. ` : ''}
      {daily.volumeAdjustment === 'unknown' ? '거래량 조정 기준 미확인.' : ''}
    </p>}
    <details className="heatmap-meta"><summary>자료 기준·조정 상태</summary>
      <p>{daily.shortfall ? '상장 기간 또는 공급자 한도로 요청보다 적게 수신했습니다. SMA 365/EMA 200은 데이터 부족 시 N/A입니다. ' : ''}
        {daily.basisChanges.length ? `가격 기준 변경: ${daily.basisChanges.map(item => `${item.tradingDate}(${item.kind}, ×${num(item.factor, 3)})`).join(', ')}.` : '수정/비수정 비교에서 가격 기준 변경이 관측되지 않았습니다(기업행위가 없다는 증명은 아님).'}</p>
    </details>
    {!history ? <p className="state">일봉이 부족하거나 검증에 실패해 지표를 계산하지 않았습니다 ({daily.notes.join(', ')}).</p> :
      <details><summary>주봉·월봉·15분봉 지표 (SMA · EMA · OBV)</summary><SegmentTabs label="토스 기술적 분석 주기" items={[
        { label: '주봉', content: <Table title="주봉(확정 주만)" history={asHistory(history, completedWeeklyBars(history))} note="진행 중인 주는 제외합니다." /> },
        { label: '월봉', content: <Table title="월봉(확정 월만)" history={asHistory(history, completedMonthlyBars(history))} note="진행 중인 달은 제외합니다." /> },
        { label: '15분봉', content: !intraday ? <p className="state">15분봉을 불러오지 못했습니다.</p> : <div>
          <p className="heatmap-meta">1분봉 최대 800개를 집계한 {intraday.result.observations}개 중 확정 {intraday.result.confirmedObservations}개 사용
            {intraday.result.unconfirmedAt ? ` · 미확정 봉(${intraday.result.unconfirmedAt}) 제외` : ''} · 세션 간 갭 포함 · 표본이 짧아 장기 지표는 N/A.</p>
          <dl className="stock-detail-fields">
            {[5, 20, 60, 120].map(period => <div key={period}><dt>SMA {period}</dt><dd>{num(intraday.result.sma[period])}</dd></div>)}
            {[20, 50, 100, 200].map(period => <div key={period}><dt>EMA {period}</dt><dd>{num(intraday.result.ema[period])}</dd></div>)}
            <div><dt>RSI 14</dt><dd>{num(intraday.result.rsi14)}</dd></div>
            <div><dt>MACD / Signal</dt><dd>{num(intraday.result.macd.line)} / {num(intraday.result.macd.signal)}</dd></div>
            <div><dt>OBV</dt><dd>{num(intraday.result.obv, 0)}</dd></div>
          </dl></div> },
      ]} /></details>}
  </section>
}
