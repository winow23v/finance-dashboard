import { financialNumber } from '../../services/financialNumbers'
import type { Yields } from '../../services/economicData'

const names = { '2Y': '미국채 2년', '10Y': '미국채 10년', '30Y': '미국채 30년' } as const

/** Three official par yields. The change is a difference in basis points from the previous published business day. */
export function YieldTable({ result }: { result: { data: Yields | null; refreshFailed?: boolean } | undefined }) {
  if (!result) return <p className="side-empty" role="status">미국채 금리를 불러오는 중입니다.</p>
  const data = result.data
  if (!data) return <p className="side-empty" role="status">미국채 금리를 확인하지 못했습니다.</p>
  return <>
    <table className="yield-table" aria-label="미국채 금리">
      <thead><tr><th scope="col">만기</th><th scope="col">금리</th><th scope="col">전 영업일 대비</th></tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.id}>
        <th scope="row">{names[row.id]}</th>
        <td className="num">{row.value === null ? '—' : financialNumber(row.value) + '%'}</td>
        <td className={'num ' + (row.changeBp === null || row.changeBp === 0 ? 'flat' : row.changeBp > 0 ? 'up' : 'down')}>{row.changeBp === null ? '—' : `${row.changeBp > 0 ? '+' : ''}${row.changeBp}bp`}</td>
      </tr>)}</tbody>
    </table>
    {(data.refreshFailed || result.refreshFailed) && <p className="heatmap-meta" role="status">금리 갱신 지연 · {data.rows.find(row => row.date)?.date} 고시</p>}
  </>
}
