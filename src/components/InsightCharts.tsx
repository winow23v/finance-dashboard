import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compactMoney, compactShares, type AnnualPoint, type FlowRow } from '../services/insights'

const tooltipStyle = { contentStyle: { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 8 }, itemStyle: { color: 'var(--text)' }, labelStyle: { color: 'var(--muted)' }, wrapperStyle: { zIndex: 5 }, cursor: { fill: 'var(--line)', fillOpacity: 0.45 } }
const tick = { fill: 'var(--muted)', fontSize: 12 }
type Props = { kind: 'flows'; rows: FlowRow[]; unit?: 'shares' | 'KRW' } | { kind: 'annual'; rows: AnnualPoint[]; currency: 'KRW' | 'USD' }

const touchQuery = '(hover: none), (pointer: coarse)'
const watchTouch = (change: () => void) => {
  const media = matchMedia(touchQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}

function FlowChart({ rows: all, unit }: { rows: FlowRow[]; unit?: 'shares' | 'KRW' }) {
  const touch = useSyncExternalStore(watchTouch, () => matchMedia(touchQuery).matches, () => false)
  const [picked, setPicked] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // A tap anywhere outside the chart clears the selection.
  useEffect(() => {
    if (!picked) return
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setPicked(null) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [picked])
  // 20 days x 3 series: the default 4px bar gap leaves sub-pixel (invisible) bars on a phone, hence barGap={0}.
  const rows = all.slice(-20)
  const fmt = (value: number) => unit === 'shares' ? compactShares(value) : compactMoney(value, 'KRW')
  const row = touch ? rows.find(item => item.tradingDate === picked) ?? rows.at(-1) : undefined
  return <div ref={box} className="flow-chart">
    {row && <dl className="flow-summary" aria-live="polite">
      <div className="flow-summary-date"><dt>{picked ? '선택일' : '최근일'}</dt><dd><time dateTime={row.tradingDate}>{row.tradingDate.slice(5)}</time></dd></div>
      {([['individual', '개인'], ['foreign', '외국인'], ['institution', '기관']] as const).map(([key, label]) => <div key={key}>
        <dt>{label}</dt><dd className={'num' + (row[key] > 0 ? ' net-buy' : row[key] < 0 ? ' net-sell' : '')}>{row[key] > 0 ? '+' : ''}{fmt(row[key])}</dd></div>)}
    </dl>}
    <div className="stock-volume-plot insight-chart" role="img" aria-label="최근 20거래일 투자자별 순매수 추이">
      <ResponsiveContainer width="100%" height={240}><BarChart data={rows} barGap={0} barCategoryGap="12%" margin={{ top: 6, right: 8, left: 0, bottom: 8 }}
        onClick={touch ? state => {
          const date = state.activeLabel == null ? null : String(state.activeLabel)
          setPicked(current => date === current ? null : date)
        } : undefined}>
        <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
        <XAxis dataKey="tradingDate" tick={tick} tickFormatter={(value: string) => value.slice(5)} interval="preserveStartEnd" tickLine={false} axisLine={false} />
        <YAxis orientation="right" width={64} tick={tick} tickFormatter={(value: number) => fmt(value)} tickLine={false} axisLine={false} />
        {/* On touch the values are in the summary line above; a floating box would cover the bars. */}
        <Tooltip {...tooltipStyle} formatter={(value) => fmt(Number(value))} {...(touch && { trigger: 'click' as const, content: () => null, active: !!picked })} /><Legend wrapperStyle={{ paddingTop: 8 }} />
        <Bar dataKey="foreign" name="외국인" fill="var(--flow-foreign)" isAnimationActive={false} />
        <Bar dataKey="institution" name="기관" fill="var(--flow-institution)" isAnimationActive={false} />
        <Bar dataKey="individual" name="개인" fill="var(--muted)" isAnimationActive={false} />
      </BarChart></ResponsiveContainer></div>
  </div>
}

export default function InsightCharts(props: Props) {
  if (props.kind === 'flows') return <FlowChart rows={props.rows} unit={props.unit} />
  const { currency, rows } = props
  // Revenue is usually an order of magnitude above profit and cash flow, so they get separate scales.
  const chart = (label: string, series: [keyof AnnualPoint, string, string][]) => <div className="stock-volume-plot insight-chart" role="img" aria-label={label}>
    <ResponsiveContainer width="100%" height={240}><BarChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 8 }}>
      <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
      <XAxis dataKey="year" tick={tick} tickLine={false} axisLine={false} />
      <YAxis orientation="right" width={64} tick={tick} tickFormatter={(value: number) => compactMoney(value, currency)} tickLine={false} axisLine={false} />
      <Tooltip {...tooltipStyle} formatter={(value) => compactMoney(Number(value), currency)} /><Legend wrapperStyle={{ paddingTop: 8 }} />
      {series.map(([key, name, fill]) => <Bar key={key} dataKey={key} name={name} fill={fill} isAnimationActive={false} />)}
    </BarChart></ResponsiveContainer></div>
  return <>
    {chart('연간 매출액 추이', [['revenue', '매출액', 'var(--blue)']])}
    {chart('연간 이익·현금흐름 추이', [['operatingIncome', '영업이익', 'var(--green)'], ['netIncome', '순이익', 'var(--favorite)'], ['freeCashFlow', '잉여현금흐름', 'var(--muted)']])}
  </>
}
