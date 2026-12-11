import { Flag } from '../ui/Flag'
import { Scale } from 'lucide-react'
import type { FredIndicator } from '../../types/finance'
import { financialNumber } from '../../services/financialNumbers'
import { InfoTip } from '../InfoTip'

export type KoreaRow = { id: string; status: 'published' | 'unavailable'; value?: number; observationDate?: string; observationPeriod?: string
  yearOverYear?: { value: number; period: string } }

type Side = { value: number | null; basis: string | null }
const missing: Side = { value: null, basis: null }

function korea(rows: KoreaRow[] | undefined, id: 'base-rate' | 'cpi'): Side {
  const row = rows?.find(item => item.id === id && item.status === 'published')
  if (!row) return missing
  if (id === 'cpi') return row.yearOverYear ? { value: row.yearOverYear.value, basis: row.observationPeriod ?? null } : missing
  return row.value === undefined ? missing : { value: row.value, basis: row.observationDate ?? row.observationPeriod ?? null }
}
function us(rows: FredIndicator[] | undefined, id: 'FEDFUNDS' | 'CPIAUCSL_YOY'): Side {
  const row = rows?.find(item => item.id.toUpperCase() === id)
  return row && row.value !== null ? { value: row.value, basis: row.observationDate?.slice(0, id === 'CPIAUCSL_YOY' ? 7 : 10) ?? null } : missing
}

/** Side-by-side KR/US policy rate and CPI inflation. Only published observations; the gap is shown only when both exist. */
export function EconomyCompare({ koreaRows, usRows }: { koreaRows?: KoreaRow[]; usRows?: FredIndicator[] }) {
  const lines = [
    { label: '정책금리', kr: korea(koreaRows, 'base-rate'), us: us(usRows, 'FEDFUNDS'), note: '한국은 한국은행 기준금리(목표치), 미국은 연방기금 실효금리 월평균(FEDFUNDS)으로 산출 방식이 다릅니다.' },
    { label: '소비자물가 (전년 동월 대비)', kr: korea(koreaRows, 'cpi'), us: us(usRows, 'CPIAUCSL_YOY'), note: '한국 ECOS CPI 전년 동월 대비 · 미국 FRED CPIAUCSL 전년 동월 대비(계절조정), 각국 공표 기준월' },
  ]
  const cell = (side: Side) => side.value === null ? <span className="muted">미제공</span>
    : <><strong className="num">{financialNumber(side.value, 2)}%</strong>{side.basis && <small className="num">{side.basis}</small>}</>
  return <section className="panel economy-compare" aria-labelledby="economy-compare-title">
    <header className="panel-heading">
      <h2 id="economy-compare-title"><Scale size={17} strokeWidth={1.75} aria-hidden="true" /> 한·미 비교</h2>
      <InfoTip label="한·미 비교 기준">
        <ul className="info-list">{lines.map(line => <li key={line.label}><b>{line.label}</b> {line.note}</li>)}</ul>
        <p>두 나라의 관측 시점이 다를 수 있습니다. 한쪽 값이 없으면 차이를 계산하지 않습니다.</p>
      </InfoTip>
    </header>
    <table className="compare-table">
      <thead><tr><th scope="col">지표</th><th scope="col"><Flag code="KR" /> 한국</th><th scope="col"><Flag code="US" /> 미국</th><th scope="col">차이 (한−미)</th></tr></thead>
      <tbody>{lines.map(line => {
        const gap = line.kr.value !== null && line.us.value !== null ? line.kr.value - line.us.value : null
        return <tr key={line.label}>
          <th scope="row">{line.label}</th>
          <td data-label="한국">{cell(line.kr)}</td>
          <td data-label="미국">{cell(line.us)}</td>
          <td data-label="차이">{gap === null ? <span className="muted">계산 불가</span> : <strong className="num">{financialNumber(gap, 2, true)}%p</strong>}</td>
        </tr>
      })}</tbody>
    </table>
  </section>
}
