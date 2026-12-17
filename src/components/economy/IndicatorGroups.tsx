import { useState } from 'react'
import { Layers } from 'lucide-react'
import { InfoTip } from '../InfoTip'
import { financialNumber } from '../../services/financialNumbers'
import { useIndicatorGroup, type GroupId, type GroupRow } from '../../services/economicData'

const groups: readonly [GroupId, string][] = [['rates', '금리'], ['prices', '물가'], ['growth', '경기·고용'], ['liquidity', '유동성']]

export function groupValue(row: GroupRow, value: number, signed = false) {
  const unit = row.unit === '%' && signed ? '%p' : row.unit
  return financialNumber(value, row.unit === '십억 달러' || row.unit === '천 명' || row.unit === '천 건' ? 0 : 2, signed) + (unit.length > 2 ? ' ' : '') + unit
}

/** US series beyond the default cards, by category. Only the category being looked at is requested. */
export function IndicatorGroups({ revision }: { revision: number }) {
  const [opened, setOpened] = useState(false)
  const [group, setGroup] = useState<GroupId>('rates')
  const result = useIndicatorGroup(opened ? group : undefined, revision)
  const data = result?.data
  return <details className="panel indicator-groups" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary><Layers size={17} aria-hidden="true" /> 미국 경제지표 더 보기</summary>
    {opened && <>
      <div className="indicator-groups-head">
        <div className="periods" role="group" aria-label="지표 분류">
          {groups.map(([id, label]) => <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)}>{label}</button>)}
        </div>
        <InfoTip label="경제지표 데이터 기준">
          <p>FRED (Federal Reserve Bank of St. Louis) 관측값입니다. 지표마다 발표 시차와 주기가 달라 기준일이 서로 다릅니다.</p>
          {data?.indicators.map(row => <p key={row.seriesId}><a className="text-link" href={row.url}>{row.seriesId}</a> {row.name}{row.previousObservationDate && ` · 비교 ${row.previousObservationDate}`}</p>)}
        </InfoTip>
      </div>
      {!result ? <p className="state" role="status">지표를 불러오는 중입니다.</p>
        : !data ? <p className="state data-message" data-state="unavailable" role="status">{result.errorCode === 'FRED_DISABLED' ? 'FRED 실데이터 연동이 꺼져 있습니다.' : '이 분류의 지표를 불러오지 못했습니다.'}</p>
          : <><ul className="indicator-group-rows">{data.indicators.map(row => <li key={row.seriesId}>
            <span><strong>{row.name}</strong><small>{row.observationDate ? row.observationDate + ' 관측' : '관측일 미확인'}</small></span>
            <span className="num"><b>{row.value === null ? '—' : groupValue(row, row.value)}</b>
              {row.change !== null && <small>직전 대비 {groupValue(row, row.change, true)}</small>}</span>
          </li>)}</ul>
          {data.missing > 0 && <p className="heatmap-meta" role="status">{data.missing}개 지표는 확인하지 못했습니다.</p>}</>}
    </>}
  </details>
}
