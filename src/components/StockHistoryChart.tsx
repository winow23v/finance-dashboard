import { track } from '../services/analytics'
import { FinancialTooltip } from './FinancialTooltip'
import { PriceChart, type ChartLine } from './charts/PriceChart'
import { financialAxis, financialNumber } from '../services/financialNumbers'
import { ChartNoAxesCombined } from 'lucide-react'
import { useContext, useEffect, useId, useMemo, useState } from 'react'
import { LevelsContext, minuteBasisMatches } from './detail/levels'
import { InfoTip } from './InfoTip'
import { LoadingSkeleton } from './LoadingSkeleton'
import { isNumber, isRecord } from '../services/apiFinanceService'
import { usePublicData } from '../services/usePublicData'
import { codeReason } from '../services/insights'
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatAnalysisPrice, formatVolume } from '../services/analysisPrices'
import { monthlyBars, ohlcvQuality, periodBars, technicalChartSeries, weeklyBars } from '../services/technicalIndicators'
import type { MarketDailyHistory } from '../types/marketDataProvider'

const periods = [20, 60, 120] as const
const volumeAverages = [
  { key: 'volume20', name: '거래량 평균 20', color: 'var(--favorite)' },
  { key: 'volume50', name: '거래량 평균 50', color: 'var(--green)' },
] as const
const averages = [
  { days: 20, key: 'ema20', name: 'EMA 20', color: 'var(--blue)' },
  { days: 50, key: 'ema50', name: 'EMA 50', color: 'var(--favorite)' },
  { days: 100, key: 'ema100', name: 'EMA 100', color: 'var(--green)' },
  { days: 200, key: 'ema200', name: 'EMA 200', color: 'var(--red)' },
  { days: 365, key: 'sma365', name: 'SMA 365', color: 'var(--muted)' },
] as const

const axisTick = { fill: 'var(--muted)', fontSize: 12 }
const grid = { stroke: 'var(--line)', strokeDasharray: '4 5', vertical: false }
// Room for the top tick label and for the first date, which is centred on the left edge.
const momentumMargin = { top: 10, right: 4, left: 18, bottom: 0 }

// `minute`: minute bars come from the owner-only Toss feed; other accounts see the choice disabled with the reason.
export default function StockHistoryChart({ history, symbol, minute, index }: { history: MarketDailyHistory; symbol?: string; minute?: boolean; index?: boolean }) {
  const minuteAvailable = !index && (!!minute || import.meta.env.VITE_DATA_MODE === 'sample')
  const minuteReason = index ? '지수 분봉은 제공하지 않습니다.' : '분봉은 토스증권 자료라 소유자 계정에서만 제공합니다.'
  const levels = useContext(LevelsContext)
  const [frame, setFrame] = useState<'day' | 'week' | 'month' | 'minute'>('day')
  const [includeOpen, setIncludeOpen] = useState(false)
  const weekly = frame === 'week' || frame === 'month' // aggregated frames share the weekly layout
  const unit = frame === 'month' ? '월' : '주'
  const unitCount = (days: number) => frame === 'month' ? ({ 20: 6, 60: 12, 120: 24 } as Record<number, number>)[days] : Math.ceil(days / 5)
  const [period, setPeriod] = useState<(typeof periods)[number]>(60)
  const [priceView, setPriceView] = useState<'close' | 'candle'>('close')
  const [momentum, setMomentum] = useState<'off' | 'rsi' | 'macd'>('off')
  const [selected, setSelected] = useState(new Set<string>(['ema20', 'ema50']))
  const id = useId()
  const tooltipTrigger = matchMedia('(hover: none)').matches ? 'click' : 'hover'
  const { bars, currency } = history
  const basis = history.adjustment === 'total-return-adjusted' ? '배당·분할 조정 종가'
    : history.adjustment === 'split-adjusted' ? '분할 조정 종가' : history.adjustment === 'unknown' ? '조정 여부 미확인 종가' : '미수정 종가'
  const quality = useMemo(() => ohlcvQuality(history), [history])
  const excludedWeeks = useMemo(() => weekly ? (frame === 'month' ? monthlyBars : weeklyBars)(history).filter(week => week.status === 'corporate-action-unverified').length : 0, [history, weekly, frame])
  const series = useMemo(() => technicalChartSeries(history), [history])
  const weeklySeries = useMemo(() => weekly
    ? technicalChartSeries({ ...history, bars: periodBars(history, frame === 'month' ? 'month' : 'week', includeOpen) }, false) : [], [history, weekly, frame, includeOpen])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unitCount only reads frame
  const points = useMemo(() => weekly ? weeklySeries.slice(-unitCount(period)) : series.slice(-period), [weekly, weeklySeries, series, period, frame])
  const hasVolume = points.some(point => point.volume > 0)
  const chartBars = useMemo(() => points.map(point => ({ time: point.tradingDate, open: point.open, high: point.high, low: point.low, close: point.close,
    volume: point.volume > 0 ? point.volume : undefined })), [points])
  const chartLines = useMemo((): ChartLine[] => (weekly ? [] : averages.filter(({ key }) => selected.has(key)).flatMap(({ key, name, color }) => {
    const values = points.flatMap(point => point[key] === null ? [] : [{ time: point.tradingDate, value: point[key]! }])
    return values.length ? [{ id: key, label: name, color, points: values }] : []
  }) as ChartLine[]).concat(hasVolume && !weekly ? volumeAverages.flatMap(({ key, name, color }) => {
    // Daily frames only, and only when volumes are comparable (the series leaves them null otherwise).
    const values = points.flatMap(point => point[key] === null ? [] : [{ time: point.tradingDate, value: point[key]! }])
    return values.length ? [{ id: key, label: name, color, points: values, scale: 'volume' as const }] : []
  }) : []), [points, selected, weekly, hasVolume])
  const formatPrice = useMemo(() => (value: number) => financialNumber(value, currency === 'KRW' ? 0 : 2), [currency])
  const setRange = levels?.setRange
  useEffect(() => {
    if (!setRange || frame === 'minute') return // the minute panel reports its own span
    setRange(points.length ? priceView === 'candle' ? { min: Math.min(...points.map(point => point.low)), max: Math.max(...points.map(point => point.high)) }
      : { min: Math.min(...points.map(point => point.close)), max: Math.max(...points.map(point => point.close)) } : null)
  }, [points, priceView, setRange, frame])
  const momentumAvailable = points.some(point => momentum === 'rsi' ? point.rsi !== null : point.histogram !== null)
  const dateAxis = <XAxis dataKey="tradingDate" tickFormatter={value => String(value).slice(5)} minTickGap={24}
    interval="preserveStartEnd" tick={axisTick} tickMargin={7} tickLine={false} axisLine={false} />
  const axis = { orientation: 'right' as const, width: 52, tickFormatter: (value: number) => financialAxis(value, currency === 'KRW' ? 0 : 2),
    tick: axisTick, tickLine: false, axisLine: false }

  const frames = [['day', '일', '일봉', '1D'], ['week', '주', '주봉', '1W'], ['month', '월', '월봉', '1M'], ['minute', '분', '분봉', 'minute']] as const
  return <section className="stock-history" aria-labelledby={id}>
    <div className="analysis-heading">
      <h2 id={id}><ChartNoAxesCombined size={17} aria-hidden="true" /> 가격 추이 <InfoTip label="차트 기준">
        <p>{basis}{history.adjustment !== 'unadjusted' && history.adjustmentVerification !== 'verified' && ' (공급자 표기·검증 미완료)'} · {currency}</p>
        {!minuteAvailable && <p>{minuteReason}</p>}
        <p>길게 누른 채 움직이면 그 시점의 값을 위에 표시합니다. 두 손가락으로 확대·축소합니다.</p>
      </InfoTip></h2>
      <small>{currency}</small>
    </div>
    {bars.length > 0 && <div className="chart-controls">
      <div className="periods" role="group" aria-label="봉 단위">
        {frames.map(([value, short, name, tracked]) => <button key={value} type="button" aria-pressed={frame === value} aria-label={name}
          disabled={value === 'minute' && !minuteAvailable} title={value === 'minute' && !minuteAvailable ? minuteReason : name}
          onClick={() => { setFrame(value); track('chart_interaction', { feature_name: 'price_chart', chart_period: tracked }) }}>{short}</button>)}
      </div>
      {frame !== 'minute' && <>
        <select aria-label="차트 기간" value={period} onChange={event => { setPeriod(Number(event.target.value) as typeof period); track('chart_interaction', { feature_name: 'price_chart' }) }}>
          {periods.map(days => <option key={days} value={days}>{weekly ? unitCount(days) + (frame === 'month' ? '개월' : '주') : days + '일'}</option>)}
        </select>
        <div className="periods" role="group" aria-label="가격 차트 표시">
          <button type="button" aria-pressed={priceView === 'close'} onClick={() => setPriceView('close')}>종가</button>
          <button type="button" aria-pressed={priceView === 'candle'} onClick={() => setPriceView('candle')}>캔들</button>
        </div>
        <details className="chart-settings">
          <summary>설정</summary>
          <div className="chart-settings-body">
      {!weekly && <div className="periods" role="group" aria-label="이동평균선">
        {averages.map(({ key, name }) => {
          const available = points.some(point => point[key] !== null)
          return <button type="button" key={key} aria-pressed={selected.has(key) && available} disabled={!available}
            onClick={() => setSelected(current => {
              const next = new Set(current)
              if (next.has(key)) next.delete(key)
              else next.add(key)
              return next
            })}>{name}{!available && ' · 자료 부족'}</button>
        })}
      </div>}
    {weekly && <label className="stock-history-range"><input type="checkbox" checked={includeOpen} onChange={event => setIncludeOpen(event.target.checked)} /> 진행 중인 최신 {unit}봉 포함 (미확정)</label>}
      {!weekly && <div className="periods" role="group" aria-label="모멘텀 차트">
        {(['off', 'rsi', 'macd'] as const).map(key => <button type="button" key={key} aria-pressed={momentum === key}
          onClick={() => setMomentum(key)}>{{ off: '보조 차트 없음', rsi: 'RSI 14', macd: 'MACD' }[key]}</button>)}
      </div>}
          </div>
        </details>
      </>}
    </div>}
    {frame === 'minute' ? <MinuteChartPanel currency={currency} symbol={symbol} timeZone={history.timeZone} adjustment={history.adjustment} daily={history.bars} /> : <>
    {points.length > 0 && <PriceChart label={basis + ' 차트 · 거래량 포함'} height={340} mode={priceView === 'candle' ? 'candle' : 'line'} volume={hasVolume}
      bars={chartBars} lines={chartLines} formatPrice={formatPrice} marks={levels?.marks} />}
      {!weekly && momentum !== 'off' && (momentumAvailable ? <div className="stock-volume-plot momentum-plot">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <ComposedChart data={points} margin={momentumMargin} title={momentum === 'rsi' ? 'RSI 14' : 'MACD'} accessibilityLayer>
            <CartesianGrid {...grid} />{dateAxis}{/* 'auto' widens the axis to its longest label (large-price MACD values were cut at a fixed 52px). */}
            <YAxis {...axis} width="auto" tickFormatter={value => financialAxis(value, momentum === 'rsi' || Math.abs(value) >= 100 ? 0 : 2)}
              {...(momentum === 'rsi' ? { domain: [0, 100], ticks: [0, 30, 50, 70, 100], interval: 'preserveStartEnd' as const } : { domain: ['auto', 'auto'] })} />
            <Tooltip trigger={tooltipTrigger} isAnimationActive={false} wrapperClassName="terminal-chart-tooltip" allowEscapeViewBox={{ x: false, y: false }}
              content={props => <FinancialTooltip {...props} formatValue={value => financialNumber(typeof value === 'number' ? value : null, momentum === 'rsi' ? 1 : 2)} />} />
            {momentum === 'rsi' ? <>
              <ReferenceLine y={30} stroke="var(--muted)" strokeDasharray="4 4" />
              <ReferenceLine y={70} stroke="var(--muted)" strokeDasharray="4 4" />
              <Line dataKey="rsi" name="RSI 14" stroke="var(--accent)" dot={false} isAnimationActive={false} />
            </> : <>
              <Bar dataKey="histogram" name="히스토그램" fill="var(--muted)" isAnimationActive={false} />
              <Line dataKey="macd" name="MACD" stroke="var(--accent)" dot={false} isAnimationActive={false} />
              <Line dataKey="signal" name="시그널" stroke="var(--favorite)" dot={false} isAnimationActive={false} />
            </>}
          </ComposedChart>
        </ResponsiveContainer>
      </div> : <p role="status" className="state">지표 산출 자료 부족</p>)}
    {excludedWeeks > 0 && <p className="detail-attention" role="status">가격 기준이 섞인 {unit}봉 {excludedWeeks}개는 집계에서 제외했습니다.</p>}
    <p className="stock-history-range">{points.length ? <>
      {weekly ? `일봉에서 집계한 ${unit}봉 ${points.length}개 ·` : `확보한 일봉 ${bars.length}개 중 ${points.length}거래일 ·`} <time dateTime={points[0].tradingDate}>{points[0].tradingDate}</time>
      {' ~ '}<time dateTime={points.at(-1)?.tradingDate}>{points.at(-1)?.tradingDate}</time>
    </> : weekly ? `집계할 수 있는 ${unit}봉이 없습니다.` : '유효한 일봉 데이터가 없습니다.'}</p>
    {points.length > 0 && history.completeness === 'missing-observations' && <p className="stock-history-range">
      수집된 일봉만 표시합니다. 일부 거래일의 관측값이 없습니다.
    </p>}
    {weekly && includeOpen && points.length > 0 && <p className="detail-attention" role="status">마지막 {unit}봉({points.at(-1)?.tradingDate} 기준)은 아직 마감되지 않은 미확정 봉입니다. 이후 거래일에 값이 바뀔 수 있습니다.</p>}
    {weekly && points.length > 0 && <p className="stock-history-range">자료의 첫 {unit}{includeOpen ? '은' : '과 마지막 ' + unit + '을'} 제외했습니다. 일봉 지표는 일봉에서 확인할 수 있습니다.</p>}
    {points.length > 0 && !hasVolume && <p className="stock-history-range" data-state="insufficient">표시 구간에 양수 거래량이 없습니다.</p>}
    {!weekly && points.length === 1 && <p className="state" role="status">일봉이 1개뿐이어서 가격 추이를 비교할 수 없습니다.</p>}
    {points.length > 0 && <>
      <details className="chart-data">
        <summary>종가·거래량 데이터 표</summary>
        <div className="chart-data-scroll" tabIndex={0} role="region" aria-label="종가·거래량 데이터 표">
          <table>
            <caption className="sr-only">{basis} ({currency}), 이동평균, 거래량 (주) · {points.length}{weekly ? unit : '거래일'}</caption>
            <thead><tr><th scope="col">거래일</th><th scope="col">종가 ({currency})</th>
              {!weekly && <><th scope="col">SMA 20</th><th scope="col">SMA 50</th></>}<th scope="col">거래량 (주)</th></tr></thead>
            <tbody>{points.slice().reverse().map(point => <tr key={point.tradingDate}>
              <th scope="row"><time dateTime={point.tradingDate}>{point.tradingDate}</time></th>
              <td>{formatAnalysisPrice(point.close, currency)}</td>
              {!weekly && <><td>{point.sma20 === null ? '자료 부족' : formatAnalysisPrice(point.sma20, currency)}</td>
              <td>{point.sma50 === null ? '자료 부족' : formatAnalysisPrice(point.sma50, currency)}</td></>}
              <td>{formatVolume(point.volume)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </>}
    </>}
  </section>
}

const intervals = [1, 5, 15, 30, 60]
const noBars: MinuteBar[] = []
type MinuteBar = { time: string; close: number; volume: number | null; confirmed?: boolean }
function parseMinutes(value: unknown): { bars: MinuteBar[]; source: string } {
  if (!isRecord(value) || !Array.isArray(value.bars) || !value.bars.every(bar => isRecord(bar) && typeof bar.time === 'string' && isNumber(bar.close))) throw new Error('Invalid minute bars')
  return { bars: value.bars as MinuteBar[], source: typeof value.source === 'string' ? value.source : 'Toss Securities Open API' }
}
function MinuteChartPanel({ currency, symbol, timeZone, adjustment, daily }: { currency: 'KRW' | 'USD'; symbol?: string; timeZone: string; adjustment: MarketDailyHistory['adjustment']; daily: MarketDailyHistory['bars'] }) {
  const [interval, setInterval] = useState(5)
  const sampleMode = import.meta.env.VITE_DATA_MODE === 'sample'
  const [sample, setSample] = useState<MinuteBar[]>([])
  useEffect(() => {
    // Sample intraday bars exist only in sample builds; this branch is removed from production bundles.
    if (import.meta.env.VITE_DATA_MODE !== 'sample') return
    void import('../mocks/sampleApi').then(({ makeIntraday }) => setSample(makeIntraday(currency, interval)))
  }, [currency, interval])
  // Owner-only Toss minute bars (served only when the API has the Toss provider enabled and the signed-in user is the owner).
  const tz = timeZone === 'America/New_York' ? 'America/New_York' : 'Asia/Seoul'
  const live = usePublicData(!sampleMode && symbol ? `/api/v1/toss/candles/${encodeURIComponent(symbol)}?interval=${interval}m&count=120&tz=${tz}` : undefined, 0, parseMinutes, 15_000)
  const bars = sampleMode ? sample : live?.data?.bars ?? noBars
  const chartData = bars
  const minuteBars = useMemo(() => bars.map(bar => ({ time: bar.time, close: bar.close })), [bars])
  const levels = useContext(LevelsContext)
  const setRange = levels?.setRange
  // Levels come from the daily series; they are drawn only when the minute bars are shown to share its price basis.
  const sameBasis = useMemo(() => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    return minuteBasisMatches(adjustment, daily, bars.map(bar => ({ date: day.format(new Date(bar.time)), close: bar.close })))
  }, [adjustment, daily, bars, tz])
  useEffect(() => {
    setRange?.(sameBasis && bars.length ? { min: Math.min(...bars.map(bar => bar.close)), max: Math.max(...bars.map(bar => bar.close)) } : null)
  }, [bars, setRange, sameBasis])
  return <div className="minute-panel">
    <div className="periods" role="group" aria-label="분봉 간격">
      {intervals.map(value => <button type="button" key={value} aria-pressed={interval === value} onClick={() => setInterval(value)}>{value}분</button>)}
    </div>
    {chartData.length > 0 ? <>
      {sampleMode ? <p className="sample-banner" role="note">샘플 분봉 — 가상 데이터입니다.</p>
        : <p className="stock-history-range">출처 {live?.data?.source} · {timeZone === 'America/New_York' ? '미국 동부' : '한국'} 시각 · 마지막 봉{chartData.at(-1)?.confirmed === false ? '은 진행 중(미확정)' : ' 확정'} · 수정주가 미적용</p>}
      <PriceChart label="분봉 종가 차트" intraday timeZone={tz} mode="line" height={240} bars={minuteBars} marks={sameBasis ? levels?.marks : undefined} />
      {!sameBasis && levels?.marks && <p className="detail-attention" role="status">선택한 지지·저항선은 {adjustment === 'unknown' ? '조정 여부를 확인하지 못한' : '조정'} 일봉 가격 기준이며, 미수정 분봉과 같은 기준인지 확인되지 않아 표시하지 않습니다. 일·주·월 차트에서 확인하세요.</p>}
    </> : !sampleMode && live === undefined && symbol ? <LoadingSkeleton message="분봉을 불러오는 중입니다." shape="chart" />
      : <div className="state" role="status" data-state="unavailable">
        <p>분봉 데이터를 제공하지 못합니다.</p>
        <small>사유: {codeReason(live?.errorCode, '분봉 공급자(토스증권 Open API)가 아직 연결되지 않았습니다.')} 일봉·주봉·월봉은 정상 제공됩니다.</small>
      </div>}
  </div>
}

