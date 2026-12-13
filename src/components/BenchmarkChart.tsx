import { useEffect, useState } from 'react'
import { guestPreferences } from '../storage/guestStorage'
import { addSnapshot, cumulativeReturns, parseSnapshots, type Snapshot } from '../services/benchmark'
import { financialPercent } from '../services/financialNumbers'

const width = 600, height = 180

/**
 * The account beside KOSPI since the first day this device recorded it. No past value is reconstructed: a row is saved
 * only when every holding is priced for that trading day, so the chart starts empty and fills one trading day at a time.
 */
export default function BenchmarkChart({ storageKey, current, day }: { storageKey: string; current: Snapshot | null; day?: string }) {
  const [rows, setRows] = useState(() => parseSnapshots(guestPreferences.load(storageKey)))
  const signature = current && JSON.stringify(current)
  useEffect(() => {
    const stored = parseSnapshots(guestPreferences.load(storageKey))
    if (!signature) { setRows(stored); return }
    const next = addSnapshot(stored, JSON.parse(signature) as Snapshot)
    guestPreferences.save(storageKey, next)
    setRows(next)
  }, [storageKey, signature])
  const { points, gap } = cumulativeReturns(rows)
  const values = points.flatMap(point => [point.account, point.kospi, 0])
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  const x = (index: number) => (index / Math.max(1, points.length - 1)) * width
  const y = (value: number) => height - 6 - ((value - min) / span) * (height - 12)
  const line = (key: 'account' | 'kospi') => points.map((point, index) => `${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ')
  const last = points.at(-1)
  return <section className="panel benchmark" aria-labelledby="benchmark-title">
    <div className="panel-heading compact"><h2 id="benchmark-title">KOSPI 대비 누적 수익률</h2></div>
    {points.length < 2 || !last ? <p className="state" role="status">기록을 쌓는 중입니다 ({points.length}일). 다음 거래일에 다시 열면 비교가 시작됩니다.</p> : <>
      <ul className="benchmark-legend">
        <li data-series="account"><i aria-hidden="true" />내 계좌 <b className="num">{financialPercent(last.account, true)}</b></li>
        <li data-series="kospi"><i aria-hidden="true" />KOSPI <b className="num">{financialPercent(last.kospi, true)}</b></li>
      </ul>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
        aria-label={`${points[0].date}부터 ${last.date}까지 내 계좌 ${financialPercent(last.account, true)}, KOSPI ${financialPercent(last.kospi, true)}`}>
        <line className="zero" x1="0" x2={width} y1={y(0)} y2={y(0)} />
        <polyline data-series="kospi" points={line('kospi')} /><polyline data-series="account" points={line('account')} />
      </svg>
      <div className="range-ends num"><span>{points[0].date}</span><span>{last.date}</span></div>
      <details><summary>날짜별 값</summary><table className="data-table"><thead><tr><th scope="col">기준일</th><th scope="col">내 계좌</th><th scope="col">KOSPI</th></tr></thead>
        <tbody>{points.slice(-30).reverse().map(point => <tr key={point.date}><th scope="row">{point.date}</th><td>{financialPercent(point.account, true)}</td><td>{financialPercent(point.kospi, true)}</td></tr>)}</tbody></table></details>
    </>}
    {gap && <p className="data-message" data-state="info" role="status">{gap.from} ~ {gap.to} 구간은 당시 환율 기록이 없어 수익률을 계산할 수 없습니다. {gap.to}부터 다시 비교합니다.</p>}
    {!current && day && rows.at(-1)?.date !== day && <p className="heatmap-meta" role="status">{day} 기록 보류: 보유 종목의 가격 기준일이 맞지 않거나 가격·환율이 없습니다.</p>}
    <p className="heatmap-meta">이 기기에서 계좌를 열어 본 거래일만 저장합니다. 추가 매수·매도 금액은 수익에서 제외하며, 거래를 삭제·수정하면 오차가 생길 수 있습니다. 달러 자산에는 환율 변동이 포함되며, 달러 매수·매도 금액은 해당 기록일에 저장한 환율로 환산합니다.</p>
  </section>
}
