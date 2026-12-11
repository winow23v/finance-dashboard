import { SectorBars } from './SectorBars'
import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason } from '../services/insights'
import { usSession } from '../services/usSession'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { LoadingSkeleton } from './LoadingSkeleton'
import { heatmapColor, heatmapTextColor, layoutHeatmap } from '../services/marketHeatmap'
import { usHeatmapBasis, usHeatmapWeight } from '../services/usHeatmap'

type Row = { symbol: string; name: string; price: number; changePercent: number; volume?: number }
type Overview = {
  source: string; collectedAt: string; sessionData: Record<'premarket' | 'regular' | 'afterhours', { status: 'available' | 'unavailable'; reason?: string }>
  vix: { value: number; change: number; changePercent: number; observedAt: string; live?: boolean } | null
  live?: { session: 'premarket' | 'regular' | 'afterhours'; source: string; observedAt: string } | null
  sectors: { id: string; name: string; etf: string; changePercent: number }[]; movers: Row[]
}
const cache = createRequestCache<Overview>(2, 60_000)
function parseOverview(value: unknown): Overview {
  if (!isRecord(value) || typeof value.source !== 'string' || !Array.isArray(value.sectors) || !Array.isArray(value.movers) || !isRecord(value.sessionData)
    || !value.sectors.every(row => isRecord(row) && typeof row.name === 'string' && isNumber(row.changePercent))
    || !value.movers.every(row => isRecord(row) && typeof row.symbol === 'string' && isNumber(row.price) && isNumber(row.changePercent))) throw new Error('Invalid US overview')
  return value as unknown as Overview
}
const etFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const sessionNames = { premarket: '프리마켓 04:00–09:30', regular: '정규장 09:30–16:00', afterhours: '애프터마켓 16:00–20:00' } as const

export function UsMarketPanel() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer) }, [])
  const session = usSession(now)
  const [sectorView, setSectorView] = useState<'heat' | 'bars'>('heat')
  const result = usePublicData('/api/v1/market/us/overview', 0, parseOverview, 15_000, false, cache)
  const data = result?.data
  return <section className="panel us-market-panel" aria-label="미국 시장 현황">
    <div className="panel-heading"><div><h2><Clock size={17} aria-hidden="true" /> 미국 시장 세션</h2>
      <p>{session.nyTime} · {session.kstTime}{session.dst ? ' · 서머타임 적용(EDT)' : ' · 표준시(EST)'}</p></div>
      <span className="badge" data-session={session.id}>{session.label}</span></div>
    <p className="heatmap-meta">{session.reason && session.reason + ' · '}다음 전환: {session.nextChange}{session.earlyClose && ' · 조기 폐장일'}</p>
    <ul className="session-list">{(Object.keys(sessionNames) as (keyof typeof sessionNames)[]).map(id => {
      const status = data?.sessionData[id]
      return <li key={id} data-active={session.id === id}>
        <strong>{sessionNames[id]}</strong>
        <small>{!result ? '확인 중' : !data ? '세션별 시세 미연동' : status?.status === 'available' ? '시세 제공' : '시세 미제공' + (status?.reason ? ' · ' + status.reason : '')}</small></li>
    })}</ul>
    {!result ? <LoadingSkeleton message="미국 시장 지표를 불러오는 중입니다." shape="rows" />
      : !data ? <div className="state insight-unconnected" role="status" data-state="unavailable">
        <p>VIX·업종별 동향·주요 종목 데이터를 아직 불러오지 못합니다.</p>
        <small>화면 구현: 완료 · 실데이터 연동: 대기 — {codeReason(result.errorCode, '미국 시장 요약 API 미배포')}. 지수·종목 일봉은 종목 상세에서 확인하세요.</small></div>
      : <>
        <dl className="stock-detail-fields">
          <div><dt>VIX (변동성지수)</dt><dd>{data.vix ? <>{financialNumber(data.vix.value)}<small className={data.vix.change > 0 ? 'rise' : 'fall'}>{financialNumber(data.vix.change, 2, true)} ({financialPercent(data.vix.changePercent, true)})</small></> : '미제공'}</dd></div>
        </dl>
        {data.sectors.length > 0 && <>
          <div className="panel-heading compact"><h3>업종 동향 <small>업종 ETF 등락률</small></h3>
            <div className="periods" role="group" aria-label="업종 동향 보기">
              {(['heat', 'bars'] as const).map(key => <button key={key} type="button" aria-pressed={sectorView === key} onClick={() => setSectorView(key)}>{key === 'heat' ? '히트맵' : '막대'}</button>)}
            </div></div>
          {sectorView === 'heat' ? <div className="us-heat" role="list" aria-label="미국 업종 히트맵 (동일 크기 타일)">{data.sectors.map(sector => {
            const strength = Math.min(1, Math.abs(sector.changePercent) / 3)
            return <div role="listitem" key={sector.id} className="us-heat-tile"
              style={{ background: `color-mix(in srgb, var(${sector.changePercent >= 0 ? '--up' : '--down'}) ${Math.round(15 + strength * 60)}%, var(--panel, transparent))` }}>
              <strong>{sector.name}</strong><small>{sector.etf}</small><b>{financialPercent(sector.changePercent, true)}</b></div>
          })}</div>
            : <SectorBars label="미국 업종 ETF 등락률" rows={data.sectors.map(sector => ({ id: sector.id, name: sector.name, note: sector.etf, changePercent: sector.changePercent }))} />}
        </>}
        {data.movers.length > 0 && (() => {
          const basis = usHeatmapBasis(data.movers)
          const tiles = layoutHeatmap(data.movers, row => usHeatmapWeight(row, basis))
          return tiles.length > 0 && <>
            <h3>주요 {data.movers.length}종목 히트맵</h3>
            <p className="heatmap-meta">미국 시장 전체가 아닌 주요 {data.movers.length}종목입니다 · 면적 {basis === 'turnover-estimate' ? '일 거래대금 추정(종가×거래량, yfinance 일봉)' : '동일 크기(거래량 미확보)'} · 시가총액 미제공</p>
            <div className="heatmap-map us-movers-map">{tiles.map(({ row, rect }) => {
              const background = heatmapColor('US', row.changePercent)
              return <a key={row.symbol} className="heatmap-tile" href={stockHref({ market: 'US', exchange: 'XNAS', symbol: row.symbol })}
                aria-label={`${row.name} ${financialPercent(row.changePercent, true)}`}
                style={{ left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%', background, color: heatmapTextColor(background) }}>
                <span className="heatmap-ticker">{row.symbol}</span><span className="heatmap-rate">{financialPercent(row.changePercent, true)}</span></a>
            })}</div></>
        })()}
        <h3>주요 종목</h3>
        <div className="table-scroll" role="region" aria-label="미국 주요 종목" tabIndex={0}><table className="data-grid us-movers">
          <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">가격(USD)</th><th scope="col" className="num-col">등락률</th></tr></thead>
          <tbody>{data.movers.map(row => <tr key={row.symbol}>
            <th scope="row"><a className="table-stock" href={stockHref({ market: 'US', exchange: 'XNAS', symbol: row.symbol })}><b>{row.name}</b><small>{row.symbol}</small></a></th>
            <td className="num-col">{financialNumber(row.price, 2)}</td>
            <td className="num-col"><span className="change-text" data-tone={row.changePercent > 0 ? 'up' : row.changePercent < 0 ? 'down' : 'flat'}>{financialPercent(row.changePercent, true)}</span></td>
          </tr>)}</tbody></table></div>
        <p className="heatmap-meta">{data.live ? <>{({ premarket: '프리마켓', regular: '정규장', afterhours: '애프터마켓' } as const)[data.live.session]} 준실시간 · {etFormat.format(new Date(data.live.observedAt))} ET 기준 · </> : '일 종가 기준 · '}출처 {data.source}</p>
      </>}
  </section>
}
