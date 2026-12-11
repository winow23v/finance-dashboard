import { useState } from 'react'
import { barHalf, barScale, defaultSectorView, sectorCounts, selectSectors, type SectorRow, type SectorView } from '../services/sectorBars'
import { compactMoney } from '../services/insights'
import { financialPercent } from '../services/financialNumbers'

const views: [SectorView, string][] = [['turnover', '거래대금 10'], ['gainers', '상승'], ['losers', '하락'], ['all', '전체']]

export function SectorBars({ rows, label, turnoverCurrency, domestic }: { rows: SectorRow[]; label: string; turnoverCurrency?: 'KRW'; domestic?: boolean }) {
  const [up, down] = domestic ? ['krx-up', 'krx-down'] : ['rise', 'fall']
  const [view, setView] = useState<SectorView>(() => defaultSectorView(rows, !!turnoverCurrency))
  const [query, setQuery] = useState('')
  const available = turnoverCurrency ? views : views.filter(([key]) => key !== 'turnover')
  const shown = selectSectors(rows, view, query)
  const counts = sectorCounts(rows)
  const capped = (view === 'gainers' || view === 'losers') && counts[view] > shown.length
  // The scale comes from the whole set so switching views never rescales the same value.
  const scale = barScale(rows)
  return <div className="sector-view">
    <div className="periods" role="group" aria-label={label + ' 보기'}>
      {available.map(([key, text]) => <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{key === 'turnover' ? text : `${text} (${counts[key]})`}</button>)}
    </div>
    {view === 'all' && <label className="sector-search"><span className="sr-only">업종명 검색</span>
      <input type="search" value={query} placeholder="업종명 검색" onChange={event => setQuery(event.target.value)} /></label>}
    {shown.length === 0 ? <p className="state" role="status">{query ? '검색 결과가 없습니다.' : '해당하는 업종이 없습니다.'}</p> :
      <ul className="sector-bars diverging" aria-label={label}>{shown.map(row => {
        const half = barHalf(row.changePercent, scale)
        return <li key={row.id}>
          <span>{row.name} <small>{[row.note, turnoverCurrency && row.turnover !== undefined ? `거래대금 ${compactMoney(row.turnover, turnoverCurrency)}` : null].filter(Boolean).join(' · ')}</small></span>
          <span className="bar" aria-hidden="true"><i style={{ width: half + '%', [row.changePercent >= 0 ? 'left' : 'right']: '50%' }} className={(row.changePercent >= 0 ? up : down) + '-bg'} /></span>
          <b className={row.changePercent > 0 ? up : row.changePercent < 0 ? down : undefined}>{financialPercent(row.changePercent, true)}</b></li>
      })}</ul>}
    {capped && <p className="heatmap-meta">{counts[view]}개 중 상위 {shown.length}개를 표시합니다. 전체는 '전체' 탭에서 볼 수 있습니다.</p>}
  </div>
}
