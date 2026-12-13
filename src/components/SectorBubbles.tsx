import { track } from '../services/analytics'
import { useEffect, useMemo, useState } from 'react'
import { hierarchy, pack } from 'd3-hierarchy'
import { parseSectorBubbles, type SectorRow } from '../services/sectorBubbles'
import { usePublicData } from '../services/usePublicData'
import { createRequestCache } from '../services/requestCache'
import { heatmapColor, heatmapTextColor } from '../services/marketHeatmap'
import { financialPercent } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'

const size = 340
const cache = createRequestCache<ReturnType<typeof parseSectorBubbles>>(1, 60_000)
type Node = { children?: SectorRow[] } & Partial<SectorRow>
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** Owner only (Toss data): static circle packing of the top turnover sectors. Area is market cap, colour is the day's change. */
export default function SectorBubbles() {
  useEffect(() => { track('sector_bubble_view', { market: 'KR' }) }, [])
  const result = usePublicData('/api/v1/toss/sectors/rankings?market=KR&duration=1d&type=MARKET_TRADING_AMOUNT', 0, parseSectorBubbles, 10_000, false, cache)
  const data = result?.data
  const [picked, setPicked] = useState<string>()
  const circles = useMemo(() => data?.sectors.length ? pack<Node>().size([size, size]).padding(3)(
    hierarchy<Node>({ children: data.sectors }).sum(node => node.marketCapitalization ?? 0)).leaves() : [], [data])
  const selected = data?.sectors.find(row => row.sectorId === picked)
  return <section className="panel sector-bubbles" aria-label="업종 버블 차트">
    <div className="panel-heading compact"><h2>거래대금 상위 업종</h2></div>
    {!result ? <p className="state" role="status">업종 자료를 불러오는 중입니다.</p>
      : !circles.length ? <p className="state" role="status">업종 시가총액·등락률 자료가 제공되지 않아 표시하지 않습니다.</p> : <>
        <svg viewBox={`0 0 ${size} ${size}`} role="group" aria-label={`업종 ${circles.length}개, 면적은 시가총액, 색은 등락률`}>
          {circles.map(node => {
            const row = node.data as SectorRow
            const fill = heatmapColor('KR', row.changePercent)
            const select = () => setPicked(row.sectorId)
            return <g key={row.sectorId} transform={`translate(${node.x},${node.y})`} role="button" tabIndex={0} aria-pressed={picked === row.sectorId}
              aria-label={`${row.name} ${financialPercent(row.changePercent, true)}`} onClick={select}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select() } }}>
              <circle r={node.r} fill={fill} />
              {node.r >= 26 && <text fill={heatmapTextColor(fill)} textAnchor="middle">
                <tspan x="0" dy="-0.2em">{row.name.length > Math.floor(node.r / 6) ? row.name.slice(0, Math.floor(node.r / 6)) + '…' : row.name}</tspan>
                <tspan x="0" dy="1.3em">{financialPercent(row.changePercent, true)}</tspan></text>}
            </g>
          })}
        </svg>
        <p className="heatmap-meta" aria-live="polite">{selected
          ? `${selected.name} · ${financialPercent(selected.changePercent, true)} · 시가총액 ${formatWon(selected.marketCapitalization)}`
          : '원을 누르면 업종 값을 보여 줍니다.'}</p>
        <p className="heatmap-meta">거래대금 상위 {circles.length}업종 · 토스증권 업종 분류(공식 산업지수 아님) · 1일 · 조회 {time.format(new Date(data!.collectedAt))} KST{data!.excluded > 0 && ` · 자료가 없는 업종 ${data!.excluded}개 제외`}</p>
      </>}
  </section>
}
