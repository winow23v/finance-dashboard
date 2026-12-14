import { financialNumber } from '../services/financialNumbers'
import { useEffect, useMemo, useRef } from 'react'
import { PriceChart } from './charts/PriceChart'

export type EcosPoint = { period: string; value: number }

export default function EcosHistoryChart({ id, name, points, unit, onClose }: {
  id: string; name: string; points: EcosPoint[]; unit: string; onClose: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [name])
  const daily = points[0].period.length === 10
  const bars = useMemo(() => points.map(point => ({ time: daily ? point.period : point.period + '-01', close: point.value })), [points, daily])
  const format = useMemo(() => (value: number) => financialNumber(value) + (unit.includes('%') ? '%' : ''), [unit])
  return <section id={id} className="panel chart-panel" aria-labelledby={id + '-title'}>
    <div className="panel-heading">
      <div><h2 id={id + '-title'} ref={heading} tabIndex={-1}>{name} 추이</h2>
        <p>{daily ? '일별 관측' : '월별 관측'} · {points[0].period} ~ {points.at(-1)?.period} · {unit}</p></div>
      <button type="button" className="button" onClick={onClose}>차트 닫기</button>
    </div>
    <div className="chart-body">
      <PriceChart readout="value" label={name + ' 추이'} mode="line" height={280} bars={bars} formatPrice={format} />
    </div>
    <details className="chart-note chart-data">
      <summary>관측값 표</summary>
      <div className="chart-data-scroll" role="region" aria-label={name + ' 관측값 표'} tabIndex={0}><table>
        <caption className="sr-only">{name} 관측값 및 단위</caption>
        <thead><tr><th scope="col">{daily ? '관측일' : '관측월'}</th><th scope="col">값 ({unit})</th></tr></thead>
        <tbody>{points.map(point => <tr key={point.period}><th scope="row"><time dateTime={point.period}>{point.period}</time></th><td>{financialNumber(point.value)}</td></tr>)}</tbody>
      </table></div>
    </details>
  </section>
}
