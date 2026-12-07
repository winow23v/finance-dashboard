import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compactMoney, compactShares, type AnnualPoint, type FlowRow } from '../services/insights'

const tooltipStyle = { contentStyle: { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 8 }, itemStyle: { color: 'var(--text)' }, labelStyle: { color: 'var(--muted)' }, wrapperStyle: { zIndex: 5 }, cursor: { fill: 'var(--line)', fillOpacity: 0.45 } }
const tick = { fill: 'var(--muted)', fontSize: 11 }
type Props = { kind: 'flows'; rows: FlowRow[]; unit?: 'shares' | 'KRW' } | { kind: 'annual'; rows: AnnualPoint[]; currency: 'KRW' | 'USD' }

export default function InsightCharts(props: Props) {
  if (props.kind === 'flows') {
    const rows = props.rows.slice(-20)
    const fmt = (value: number) => props.unit === 'shares' ? compactShares(value) : compactMoney(value, 'KRW')
    return <div className="stock-volume-plot insight-chart" role="img" aria-label="최근 20거래일 투자자별 순매수 추이">
      <ResponsiveContainer width="100%" height={240}><BarChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 8 }}>
        <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
        <XAxis dataKey="tradingDate" tick={tick} tickFormatter={(value: string) => value.slice(5)} interval="preserveStartEnd" tickLine={false} axisLine={false} />
        <YAxis orientation="right" width={64} tick={tick} tickFormatter={(value: number) => fmt(value)} tickLine={false} axisLine={false} />
        <Tooltip {...tooltipStyle} formatter={(value) => fmt(Number(value))} /><Legend wrapperStyle={{ paddingTop: 8 }} />
        <Bar dataKey="foreign" name="외국인" fill="var(--flow-foreign)" isAnimationActive={false} />
        <Bar dataKey="institution" name="기관" fill="var(--flow-institution)" isAnimationActive={false} />
        <Bar dataKey="individual" name="개인" fill="var(--muted)" isAnimationActive={false} />
      </BarChart></ResponsiveContainer></div>
  }
  const { currency } = props
  return <div className="stock-volume-plot insight-chart" role="img" aria-label="연간 매출·이익·현금흐름 추이">
    <ResponsiveContainer width="100%" height={240}><BarChart data={props.rows} margin={{ top: 6, right: 8, left: 0, bottom: 8 }}>
      <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
      <XAxis dataKey="year" tick={tick} tickLine={false} axisLine={false} />
      <YAxis orientation="right" width={64} tick={tick} tickFormatter={(value: number) => compactMoney(value, currency)} tickLine={false} axisLine={false} />
      <Tooltip {...tooltipStyle} formatter={(value) => compactMoney(Number(value), currency)} /><Legend wrapperStyle={{ paddingTop: 8 }} />
      <Bar dataKey="revenue" name="매출액" fill="var(--blue)" isAnimationActive={false} />
      <Bar dataKey="operatingIncome" name="영업이익" fill="var(--green)" isAnimationActive={false} />
      <Bar dataKey="netIncome" name="순이익" fill="var(--favorite)" isAnimationActive={false} />
      <Bar dataKey="freeCashFlow" name="잉여현금흐름" fill="var(--muted)" isAnimationActive={false} />
    </BarChart></ResponsiveContainer></div>
}
