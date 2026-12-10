import { useMemo, useState } from 'react'
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { usePublicData } from '../services/usePublicData'
import { financialAxis, financialNumber, financialPercent } from '../services/financialNumbers'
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
const axisTick = { fill: 'var(--muted)', fontSize: 11 }

export default function KrIndexHistory({ symbol }: { symbol: 'KOSPI' | 'KOSDAQ' }) {
  const [frame, setFrame] = useState<typeof frames[number][0]>('60')
  const minute = frame === '1m'
  const result = usePublicData(`/api/v1/toss/kr/indicators/${symbol}/candles?interval=${minute ? '1m' : '1d'}&count=${minute ? 400 : 240}`, 0, parse, 20_000)
  const points = useMemo(() => {
    const bars = result?.data?.bars ?? []
    return (minute ? bars : bars.slice(-Number(frame))).map(bar => ({ ...bar, label: minute ? kstTime.format(new Date(bar.time)) : bar.tradingDate ?? bar.time.slice(0, 10) }))
  }, [result, frame, minute])
  const first = points[0]?.close, last = points.at(-1)?.close
  const change = first !== undefined && last !== undefined && first !== 0 ? (last - first) / first * 100 : null
  return <section className="stock-history" aria-label={symbol + ' 지수 추이'}>
    <div className="analysis-heading">
      <div><h2>{symbol} 추이</h2><small>토스증권 지수 {minute ? '1분봉 (봉 시작 시각)' : '일봉 종가'} · 소유자 전용</small></div>
      <div className="periods" role="group" aria-label="기간">
        {frames.map(([key, label]) => <button key={key} type="button" aria-pressed={frame === key} onClick={() => setFrame(key)}>{label}</button>)}
      </div>
    </div>
    {!result ? <LoadingSkeleton message="지수 추이를 불러오는 중입니다." shape="chart" />
      : !result.data ? <p className="state" role="status">지수 추이를 불러오지 못했습니다. {codeReason(result.errorCode, '토스 지수 캔들 응답 없음')}</p>
        : points.length < 2 ? <p className="state" role="status">표시할 봉이 없습니다.</p>
          : <>
            <p className="heatmap-meta">{points[0].label} → {points.at(-1)!.label} · {financialNumber(first)} → {financialNumber(last)}
              {change !== null && <span className={change > 0 ? 'krx-up' : change < 0 ? 'krx-down' : 'krx-flat'}> ({financialPercent(change, true)})</span>}
              {minute && result.data.tradingDate && ` · ${result.data.tradingDate} 세션`}</p>
            <div className="chart-frame" style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={points} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="2 4" vertical={false} />
                  <XAxis dataKey="label" minTickGap={28} interval="preserveStartEnd" tick={axisTick} tickLine={false} axisLine={false}
                    tickFormatter={value => minute ? String(value) : String(value).slice(5)} />
                  <YAxis orientation="right" width={56} domain={['auto', 'auto']} tick={axisTick} tickLine={false} axisLine={false} tickFormatter={value => financialAxis(value, 0)} />
                  {first !== undefined && <ReferenceLine y={first} stroke="var(--muted)" strokeDasharray="3 3" />}
                  <Tooltip formatter={value => financialNumber(Number(value))} labelStyle={{ color: 'var(--text)' }}
                    contentStyle={{ background: 'var(--panel)', border: '1px solid var(--line)' }} />
                  <Line type="monotone" dataKey="close" name="지수" stroke="var(--blue)" dot={false} strokeWidth={1.6} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>}
  </section>
}
