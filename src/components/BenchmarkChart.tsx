import { useEffect, useState } from 'react'
import { guestPreferences } from '../storage/guestStorage'
import { addSnapshot, cumulativeReturns, parseSnapshots, type Hold, type HoldReason, type Snapshot } from '../services/benchmark'
import { financialPercent } from '../services/financialNumbers'

const width = 600, height = 180, edge = 4
const holdText: Record<HoldReason, string> = {
  'no-benchmark': 'KOSPI 종가 미확인', loading: '조회 중', 'no-price': '가격 없음·조회 실패', behind: '가격이 기준일보다 이전(공급 지연·거래 없음)',
  ahead: '가격이 기준일보다 이후(국내 휴장 등)', 'no-fx': '원달러 환율 없음', 'trade-rate': '거래일 환율 확인 중', 'trade-rate-failed': '거래일 환율 조회 실패(화면을 다시 열면 재시도)',
}

/**
 * The account beside KOSPI since the first day this device recorded it. No past value is reconstructed: a row is saved
 * only when every holding is priced for that trading day, so the chart starts empty and fills one trading day at a time.
 */
export default function BenchmarkChart({ storageKey, current, day, holds }: { storageKey: string; current: Snapshot | null; day?: string; holds: readonly Hold[] }) {
  const [rows, setRows] = useState(() => parseSnapshots(guestPreferences.load(storageKey)))
  const signature = current && JSON.stringify(current)
  useEffect(() => {
    const stored = parseSnapshots(guestPreferences.load(storageKey))
    if (!signature) { setRows(stored); return }
    const next = addSnapshot(stored, JSON.parse(signature) as Snapshot)
    guestPreferences.save(storageKey, next)
    setRows(next)
  }, [storageKey, signature])
  const { points, gap, approximate } = cumulativeReturns(rows)
  const [hover, setHover] = useState<number | null>(null)
  const values = points.flatMap(point => [point.account, point.kospi, 0])
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  // The plot keeps a margin so the first and last point and the line width are not cut off.
  const x = (index: number) => edge + (index / Math.max(1, points.length - 1)) * (width - edge * 2)
  const y = (value: number) => height - 6 - ((value - min) / span) * (height - 12)
  const line = (key: 'account' | 'kospi') => points.map((point, index) => `${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ')
  const last = points.at(-1)
  const shown = hover === null ? last : points[Math.min(hover, points.length - 1)]
  const waiting = holds.some(hold => hold.reason === 'loading' || hold.reason === 'trade-rate')
  const rateDate = rows.at(-1)?.usdKrwDate
  return <section className="panel benchmark" aria-labelledby="benchmark-title">
    <div className="panel-heading compact"><h2 id="benchmark-title">KOSPI 대비 누적 수익률 <small>일별 근사</small></h2></div>
    {points.length >= 2 && last && <p className="benchmark-summary num">{points[0].date} ~ {last.date} · 내 계좌 {financialPercent(last.account, true)} · KOSPI {financialPercent(last.kospi, true)} · <strong>초과 {(last.account - last.kospi > 0 ? '+' : '') + (last.account - last.kospi).toFixed(2)}%p</strong></p>}
    {points.length < 2 || !last || !shown ? <p className="state" role="status">기록을 쌓는 중입니다 ({points.length}일). 다음 거래일에 다시 열면 비교가 시작됩니다.</p> : <>
      <ul className="benchmark-legend">
        <li data-series="account"><i aria-hidden="true" />내 계좌 <b className="num">{financialPercent(shown.account, true)}</b></li>
        <li data-series="kospi"><i aria-hidden="true" />KOSPI <b className="num">{financialPercent(shown.kospi, true)}</b></li>
        <li className="num" aria-live="polite">{shown.date}</li>
      </ul>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" onPointerLeave={() => setHover(null)}
        onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect()
          setHover(Math.max(0, Math.round((event.clientX - box.left) / box.width * (points.length - 1))))
        }}
        aria-label={`${points[0].date}부터 ${last.date}까지 내 계좌 ${financialPercent(last.account, true)}, KOSPI ${financialPercent(last.kospi, true)}`}>
        <line className="zero" x1="0" x2={width} y1={y(0)} y2={y(0)} />
        <polyline data-series="kospi" points={line('kospi')} /><polyline data-series="account" points={line('account')} />
        {hover !== null && <line className="cursor" x1={x(Math.min(hover, points.length - 1))} x2={x(Math.min(hover, points.length - 1))} y1="0" y2={height} />}
      </svg>
      <div className="range-ends num"><span>{points[0].date}</span><span>{last.date}</span></div>
      <details><summary>날짜별 값</summary><table className="data-table"><thead><tr><th scope="col">기준일</th><th scope="col">내 계좌</th><th scope="col">KOSPI</th></tr></thead>
        <tbody>{points.slice(-30).reverse().map(point => <tr key={point.date}><th scope="row">{point.date}</th><td>{financialPercent(point.account, true)}</td><td>{financialPercent(point.kospi, true)}</td></tr>)}</tbody></table></details>
    </>}
    {gap && <p className="data-message" data-state="info" role="status">{gap.from} ~ {gap.to} 구간은 당시 환율 기록이 없어 수익률을 계산할 수 없습니다. {gap.to}부터 다시 비교합니다.</p>}
    {!current && day && !waiting && holds.length > 0 && rows.at(-1)?.date !== day && <p className="heatmap-meta" role="status">{day} 기록 보류: {holds.map(hold => (hold.name ? hold.name + ' ' : '') + holdText[hold.reason]).join(', ')}</p>}
    {approximate && <p className="heatmap-meta">일부 달러 매매 금액은 거래일 환율이 없어 기록일 환율로 환산했습니다.</p>}
    <details className="heatmap-meta"><summary>자세히 · 계산 방법과 한계</summary>
      <p>이 기기에서 계좌를 열어 본 거래일만 저장합니다. 추가 매수·매도 금액은 수익에서 제외하며, 거래를 삭제·수정하면 오차가 생길 수 있습니다. 매수·매도 금액만 자금 유출입으로 보며 현금·배당·세금은 반영하지 않으므로 정확한 시간가중수익률이 아닙니다. 달러 매매 금액은 거래일 ECB 기준환율(Frankfurter, 휴일은 직전 공시), 평가금액은 기록일 환율{rateDate ? ` (${rateDate} 공시)` : ''}을 씁니다. 거래정지 종목은 KRX 일별 자료에 그날 종가가 있을 때만 기록합니다.</p>
    </details>
  </section>
}
