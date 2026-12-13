import { track } from '../services/analytics'
import { useEffect, useMemo, useState } from 'react'
import { hierarchy, pack } from 'd3-hierarchy'
import { parseSectorBubbles, parseSectorStocks, type SectorRow } from '../services/sectorBubbles'
import { usePublicData } from '../services/usePublicData'
import { createRequestCache } from '../services/requestCache'
import { heatmapColor, heatmapTextColor } from '../services/marketHeatmap'
import { financialPercent } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'
import { stockHref } from '../services/marketListings'

const cache = createRequestCache<ReturnType<typeof parseSectorBubbles>>(1, 60_000)
const stockCache = createRequestCache<ReturnType<typeof parseSectorStocks>>(10, 60_000)
type Node = { children?: SectorRow[] } & Partial<SectorRow>
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The chart is drawn at the width it has, so labels keep their real pixel size on a phone and on a PC. */
function useWidth() {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(340)
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(Math.min(560, Math.max(280, entry.contentRect.width)))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width] as const
}

/** Owner only (Toss data): static circle packing of the top turnover sectors. Area is market cap, colour is the day's change. */
export default function SectorBubbles() {
  useEffect(() => { track('sector_bubble_view', { market: 'KR' }) }, [])
  const result = usePublicData('/api/v1/toss/sectors/rankings?market=KR&duration=1d&type=MARKET_TRADING_AMOUNT', 0, parseSectorBubbles, 10_000, false, cache)
  const data = result?.data
  const [picked, setPicked] = useState<string>()
  const [host, size] = useWidth()
  // `sectors` arrive in turnover order, which is the rank shown in the list below the circles.
  const circles = useMemo(() => data?.sectors.length ? pack<Node>().size([size, size]).padding(4)(
    hierarchy<Node>({ children: data.sectors }).sum(node => node.marketCapitalization ?? 0)).leaves() : [], [data, size])
  const selected = data?.sectors.find(row => row.sectorId === picked)
  const stocks = usePublicData(selected ? `/api/v1/toss/sectors/${encodeURIComponent(selected.sectorId)}/stocks` : undefined, 0, parseSectorStocks, 10_000, false, stockCache)
  return <section className="panel sector-bubbles" aria-label="업종 버블 차트">
    <div className="panel-heading compact"><h2>거래대금 상위 업종</h2></div>
    {!result ? <p className="state" role="status">업종 자료를 불러오는 중입니다.</p>
      : !data ? <p className="state" role="status">업종 자료를 조회하지 못했습니다. 잠시 후 다시 열어 주세요.</p>
      : !circles.length ? <p className="state" role="status">업종 시가총액·등락률 자료가 제공되지 않아 표시하지 않습니다.</p> : <>
        <div ref={host} className="sector-bubbles-host">
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="group" aria-label={`업종 ${circles.length}개, 면적은 시가총액, 색은 등락률`}>
            {circles.map(node => {
              const row = node.data as SectorRow
              const fill = heatmapColor('KR', row.changePercent)
              const select = () => setPicked(row.sectorId)
              // About 11px per Korean character; a circle too small for two short lines carries no label, only its detail.
              const fit = Math.floor((node.r * 2 - 10) / 11)
              return <g key={row.sectorId} transform={`translate(${node.x},${node.y})`} role="button" tabIndex={0} aria-pressed={picked === row.sectorId}
                aria-label={`${row.name} ${financialPercent(row.changePercent, true)}`} onClick={select}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select() } }}>
                <circle r={node.r} fill={fill} />
                {node.r >= 27 && <text fill={heatmapTextColor(fill)} textAnchor="middle">
                  <tspan x="0" dy="-0.2em">{row.name.length > fit ? row.name.slice(0, Math.max(1, fit - 1)) + '…' : row.name}</tspan>
                  <tspan x="0" dy="1.3em">{financialPercent(row.changePercent, true)}</tspan></text>}
              </g>
            })}
          </svg>
        </div>
        <ol className="sector-rank" aria-label="거래대금 순위">{data.sectors.map((row, index) => <li key={row.sectorId}>
          <button type="button" aria-pressed={picked === row.sectorId} onClick={() => setPicked(row.sectorId)}>
            <span>{index + 1}. {row.name}</span><b data-tone={row.changePercent > 0 ? 'up' : row.changePercent < 0 ? 'down' : 'flat'} className="change-text">{financialPercent(row.changePercent, true)}</b>
          </button></li>)}</ol>
        <div className="sector-detail" aria-live="polite">{selected ? <>
          <p><strong>{selected.name}</strong> · {financialPercent(selected.changePercent, true)} · 시가총액 {formatWon(selected.marketCapitalization)} · 거래대금 {formatWon(selected.tradingAmount)}</p>
          {!stocks ? <p className="heatmap-meta">연관 종목을 불러오는 중입니다.</p>
            : !stocks.data?.length ? <p className="heatmap-meta">연관 종목 자료를 확인하지 못했습니다.</p>
            : <ul className="sector-stocks" aria-label={selected.name + ' 거래대금 상위 종목'}>{stocks.data.map(stock => <li key={stock.symbol}>
              <a href={stockHref({ market: 'KR', exchange: 'XKRX', symbol: stock.symbol })}><span>{stock.name}</span><small>{stock.tradingAmount === null ? '거래대금 미제공' : formatWon(stock.tradingAmount)}</small></a></li>)}</ul>}
        </> : <p className="heatmap-meta">원이나 순위 목록을 누르면 업종 값과 연관 종목을 보여 줍니다.</p>}</div>
        <p className="heatmap-meta">거래대금 상위 {circles.length}업종 · 면적 시가총액, 색 등락률 · 출처 토스증권 업종 분류(공식 산업지수 아님) · 1일 기준 · 조회 {time.format(new Date(data.collectedAt))} KST{data.excluded > 0 && ` · 자료가 없는 업종 ${data.excluded}개 제외`}</p>
      </>}
  </section>
}
