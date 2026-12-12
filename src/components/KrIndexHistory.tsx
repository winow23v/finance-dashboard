import { useMemo, useState } from 'react'
import { PriceChart } from './charts/PriceChart'
import { dayBase, latestSession, percentFrom, periodBars } from '../services/indexWindow'
import { indexCandlesPath, useTossIndices } from '../services/tossIndicesShared'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { codeReason } from '../services/insights'
import { LoadingSkeleton } from './LoadingSkeleton'

// Owner-only KOSPI/KOSDAQ history from Toss index candles (daily bars, or the latest session's minute bars).
type Bar = { time: string; tradingDate: string | null; close: number }
type Candles = { tradingDate: string | null; bars: Bar[] }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function parse(value: unknown): Candles {
  if (!record(value) || !Array.isArray(value.bars)) throw new Error('Invalid index candles')
  return { tradingDate: typeof value.tradingDate === 'string' ? value.tradingDate : null,
    bars: value.bars.flatMap(bar => record(bar) && typeof bar.time === 'string' && typeof bar.close === 'number' && Number.isFinite(bar.close)
      ? [{ time: bar.time, tradingDate: typeof bar.tradingDate === 'string' ? bar.tradingDate : null, close: bar.close }] : []) }
}
const frames = [['1m', '당일 분봉'], ['20', '1개월'], ['60', '3개월'], ['120', '6개월'], ['240', '1년']] as const
const kstTime = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const candleCache = createRequestCache<Candles>(8, 60_000)
const formatIndex = (value: number) => financialNumber(value)

export default function KrIndexHistory({ symbol }: { symbol: 'KOSPI' | 'KOSDAQ' }) {
  const [frame, setFrame] = useState<typeof frames[number][0]>('60')
  const minute = frame === '1m'
  const result = usePublicData(indexCandlesPath(symbol, minute), 0, parse, 20_000, false, candleCache)
  const official = useTossIndices(minute, 0)?.data?.indices.find(row => row.symbol === symbol)
  const { points, session } = useMemo(() => {
    const bars = result?.data?.bars ?? []
    const session = minute ? latestSession(bars) : null
    return { session, points: (session ? session.bars : periodBars(bars, Number(frame)))
      .map(bar => ({ ...bar, label: minute ? kstTime.format(new Date(bar.time)) : bar.tradingDate ?? bar.time.slice(0, 10) })) }
  }, [result, frame, minute])
  const chartBars = useMemo(() => points.map(point => ({ time: minute ? point.time : point.label, close: point.close })), [points, minute])
  const first = points[0]?.close, last = points.at(-1)?.close
  const day = session ? dayBase(session, official) : null
  const base = day ? day.value : first
  const change = percentFrom(base, last)
  const daily = minute ? null : percentFrom(points.at(-2)?.close, last)
  return <section className="stock-history" aria-label={symbol + ' 지수 추이'}>
    <div className="analysis-heading">
      <div><h2>{symbol} 추이</h2><small>토스증권 지수 {minute ? '1분봉 (봉 시작 시각)' : '일봉 종가'}</small></div>
      <div className="periods" role="group" aria-label="기간">
        {frames.map(([key, label]) => <button key={key} type="button" aria-pressed={frame === key} onClick={() => setFrame(key)}>{label}</button>)}
      </div>
    </div>
    {!result ? <LoadingSkeleton message="지수 추이를 불러오는 중입니다." shape="chart" />
      : !result.data ? <p className="state" role="status">지수 추이를 불러오지 못했습니다. {codeReason(result.errorCode, '토스 지수 캔들 응답 없음')}</p>
        : points.length < 2 ? <p className="state" role="status">표시할 봉이 없습니다.</p>
          : <>
            <p className="heatmap-meta">{points[0].label} → {points.at(-1)!.label} · {financialNumber(first)} → {financialNumber(last)}
              {change !== null && <span className={change > 0 ? 'krx-up' : change < 0 ? 'krx-down' : 'krx-flat'}> ({day ? day.fromPreviousClose ? '전일 대비' : '당일 첫 봉 대비' : '기간 누적'} {financialPercent(change, true)})</span>}
              {daily !== null && ` · 일간 ${financialPercent(daily, true)}`}
              {minute && result.data.tradingDate && ` · ${result.data.tradingDate} 세션`}</p>
            <PriceChart label={symbol + ' 지수 추이'} mode="area" height={300} intraday={minute} baseline={base} formatPrice={formatIndex}
              bars={chartBars} />
          </>}
  </section>
}
