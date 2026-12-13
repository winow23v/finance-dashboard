import { SectorBars } from './SectorBars'
import { useEffect, useState } from 'react'
import { Clock, Compass, LayoutGrid, Zap } from 'lucide-react'
import { SubTabs } from './SubTabs'
import { getJson, isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason } from '../services/insights'
import { usDailyCloseLabel, usSession } from '../services/usSession'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { LoadingSkeleton } from './LoadingSkeleton'
import { heatmapColor, heatmapTextColor, layoutHeatmap } from '../services/marketHeatmap'
import { usHeatmapBasis, usHeatmapWeight } from '../services/usHeatmap'

type Row = { symbol: string; name: string; price: number; changePercent: number; volume?: number; live?: boolean }
type Overview = {
  source: string; collectedAt: string; tradingDate?: string | null; sessionData: Record<'premarket' | 'regular' | 'afterhours', { status: 'available' | 'unavailable'; reason?: string }>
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
// The same windows on the Korean clock: KST is ET+13 during US daylight saving, ET+14 otherwise.
const sessionKst = { daylight: { premarket: '17:00–22:30', regular: '22:30–05:00', afterhours: '05:00–09:00' },
  standard: { premarket: '18:00–23:30', regular: '23:30–06:00', afterhours: '06:00–10:00' } } as const

type TossLast = { price: number; observedAt: string | null }
/** Owner only: Toss last trades for the leaders during the ET extended day (owner-only route, never the shared overview cache). */
function useTossLast(symbols: string[], enabled: boolean) {
  const [quotes, setQuotes] = useState<Map<string, TossLast>>(new Map())
  const key = symbols.join(',')
  useEffect(() => {
    if (!enabled || !key) { setQuotes(new Map()); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (document.visibilityState === 'visible') try {
        const body = await getJson('/api/v1/toss/quotes?symbols=' + encodeURIComponent(key), false, controller.signal, 8_000)
        const rows = isRecord(body) && Array.isArray(body.quotes) ? body.quotes : []
        setQuotes(new Map(rows.flatMap(row => isRecord(row) && typeof row.symbol === 'string' && isNumber(row.price)
          ? [[row.symbol, { price: row.price, observedAt: typeof row.observedAt === 'string' ? row.observedAt : null }] as const] : [])))
      } catch { /* keep the previous values; the daily close stays visible */ }
      if (!controller.signal.aborted) timer = setTimeout(tick, 60_000)
    }
    void tick()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [key, enabled])
  return quotes
}
type Vix = { value: number; change: number | null; changePercent: number | null; tradingDate: string; source: string }
/**
 * Admin accounts only: Cboe VIX daily close from /api/v1/market/us/vix (the server checks the role; other accounts never
 * call it). null while loading or when the feature is off (card hidden), 'error' when the read failed.
 */
function useVix(enabled: boolean) {
  const [vix, setVix] = useState<Vix | null | 'error'>(null)
  useEffect(() => {
    if (!enabled) { setVix(null); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const body = await getJson('/api/v1/market/us/vix', false, controller.signal, 12_000)
        // enabled: false — the source is switched off on the server; the card stays hidden and is not polled.
        if (isRecord(body) && body.enabled === false) { setVix(null); return }
        if (!isRecord(body) || !isNumber(body.value) || typeof body.tradingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.tradingDate)) throw new Error('Invalid VIX')
        setVix({ value: body.value, change: isNumber(body.change) ? body.change : null, changePercent: isNumber(body.changePercent) ? body.changePercent : null,
          tradingDate: body.tradingDate, source: typeof body.source === 'string' ? body.source : 'Cboe' })
      } catch {
        if (controller.signal.aborted) return
        setVix('error')
      }
      // The server keeps the close for 30 minutes; one read per half hour is enough and never loops on failure.
      if (!controller.signal.aborted) timer = setTimeout(load, 30 * 60_000)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [enabled])
  return vix
}
const sessionWord = { premarket: '프리마켓', regular: '정규장', afterhours: '애프터마켓', closed: '' } as const

export function UsMarketPanel({ owner = false, vixEnabled = false }: { owner?: boolean; vixEnabled?: boolean }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer) }, [])
  const session = usSession(now)
  const [sectorView, setSectorView] = useState<'heat' | 'bars'>('heat')
  const result = usePublicData('/api/v1/market/us/overview', 0, parseOverview, 15_000, false, cache)
  const data = result?.data
  const vix = useVix(vixEnabled)
  const vixClose = vix && vix !== 'error' ? usDailyCloseLabel(vix.tradingDate, now) : null
  // Toss symbols use plain tickers; class shares such as BRK-B are left on the daily close.
  const extended = session.id === 'premarket' || session.id === 'regular' || session.id === 'afterhours'
  const toss = useTossLast(data?.movers.map(row => row.symbol).filter(symbol => /^[A-Z]{1,6}$/.test(symbol)) ?? [], owner && extended && !!data && !data.live)
  const basisNote = data && <p className="heatmap-meta">{data.live ? <>{({ premarket: '프리마켓', regular: '정규장', afterhours: '애프터마켓' } as const)[data.live.session]} 준실시간 · {etFormat.format(new Date(data.live.observedAt))} ET 기준 · </> : '일 종가 기준 · '}출처 {data.source.replace('(cached daily collection)', '(일 종가 · 저장 수집분)')}</p>
  const sessions = <section className="panel" aria-label="미국 거래 세션">
    <div className="panel-heading"><div><h2><Clock size={17} aria-hidden="true" /> 미국 시장 세션</h2>
      <p>{session.nyTime} · {session.kstTime}{session.dst ? ' · 서머타임 적용(EDT)' : ' · 표준시(EST)'}</p></div></div>
    <p className="heatmap-meta">{session.reason && session.reason + ' · '}다음 전환: {session.nextChange}{session.earlyClose && ' · 조기 폐장일'}</p>
    <ul className="session-list">{(Object.keys(sessionNames) as (keyof typeof sessionNames)[]).map(id => {
      const status = data?.sessionData[id]
      return <li key={id} data-active={session.id === id}>
        <strong>{sessionNames[id]} <span className="session-kst">ET · 한국 {sessionKst[session.dst ? 'daylight' : 'standard'][id]}</span></strong>
        <small>{!result ? '확인 중' : !data ? '세션별 시세 미연동' : status?.status === 'available' ? '시세 제공' + (status.reason ? ' · ' + status.reason : '')
          : session.id === id && toss.size > 0 ? '세션별 확정 시세 미제공 · 토스 최근 체결가만 참고용 표시 (주요 종목 탭)' : '시세 미제공' + (status?.reason ? ' · ' + status.reason : '')}</small></li>
    })}</ul>
  </section>
  const heatmap = data && (() => {
    const basis = usHeatmapBasis(data.movers)
    const tiles = layoutHeatmap(data.movers, row => usHeatmapWeight(row, basis))
    return tiles.length ? <section className="panel" aria-label="미국 주요 종목 히트맵">
      <div className="panel-heading"><h2>주요 {data.movers.length}종목 히트맵</h2></div>
      <p className="heatmap-meta">미국 시장 전체가 아닌 주요 {data.movers.length}종목입니다 · 면적 {basis === 'turnover-estimate' ? '일 거래대금 추정(종가×거래량, yfinance 일봉)' : '동일 크기(거래량 미확보)'} · 시가총액 미제공</p>
      <div className="heatmap-map us-movers-map">{tiles.map(({ row, rect }) => {
        const background = heatmapColor('US', row.changePercent)
        return <a key={row.symbol} className="heatmap-tile" href={stockHref({ market: 'US', exchange: 'XNAS', symbol: row.symbol })}
          aria-label={`${row.name} ${financialPercent(row.changePercent, true)}`}
          style={{ left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%', background, color: heatmapTextColor(background) }}>
          <span className="heatmap-ticker">{row.symbol}</span><span className="heatmap-rate">{financialPercent(row.changePercent, true)}</span></a>
      })}</div>
      {basisNote}
    </section> : <p className="panel state" role="status">히트맵에 표시할 종목 시세가 없습니다.</p>
  })()
  const movers = data && <section className="panel" aria-label="미국 주요 종목">
    <div className="panel-heading"><h2>주요 종목</h2></div>
    {data.movers.length ? <div className="table-scroll" role="region" aria-label="미국 주요 종목" tabIndex={0}><table className="data-grid us-movers">
      <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">가격(USD)</th><th scope="col" className="num-col">등락률</th>
        {toss.size > 0 && <th scope="col" className="num-col">토스 최근 체결가 <small>(참고)</small></th>}</tr></thead>
      <tbody>{data.movers.map(row => <tr key={row.symbol}>
        <th scope="row"><a className="table-stock" href={stockHref({ market: 'US', exchange: 'XNAS', symbol: row.symbol })}><b>{row.name}</b><small>{row.symbol}</small></a></th>
        <td className="num-col">{financialNumber(row.price, 2)}{data.live && !row.live && <small className="muted"> 일 종가</small>}</td>
        <td className="num-col"><span className="change-text" data-tone={row.changePercent > 0 ? 'up' : row.changePercent < 0 ? 'down' : 'flat'}>{financialPercent(row.changePercent, true)}</span></td>
        {toss.size > 0 && <td className="num-col">{(() => {
          const last = toss.get(row.symbol)
          if (!last) return <span className="muted">—</span>
          const move = (last.price / row.price - 1) * 100
          return <>{financialNumber(last.price, 2)} <small className="change-text" data-tone={move > 0 ? 'up' : move < 0 ? 'down' : 'flat'}>{financialPercent(move, true)}</small>
            {last.observedAt && <small className="muted toss-observed"> {etFormat.format(new Date(last.observedAt))} ET</small>}</>
        })()}</td>}
      </tr>)}</tbody></table></div> : <p className="state" role="status">수집된 종목 시세가 없습니다.</p>}
    {basisNote}
    {toss.size > 0 && <p className="heatmap-meta">토스 최근 체결가: 토스증권 Open API 현재가 · 1분마다 갱신 · 등락은 {data.tradingDate ?? '최근'} 일 종가 대비.
      토스 시세에는 세션 구분이 없어 {sessionWord[session.id] || '해당 세션'} 확정 시세가 아니며, 시각은 마지막 체결 시각(ET)입니다.</p>}
  </section>
  const sectors = data && <section className="panel" aria-label="미국 업종 동향">
    <div className="panel-heading compact"><h2>업종 동향 <small>업종 ETF 등락률</small></h2>
      {data.sectors.length > 0 && <div className="periods" role="group" aria-label="업종 동향 보기">
        {(['heat', 'bars'] as const).map(key => <button key={key} type="button" aria-pressed={sectorView === key} onClick={() => setSectorView(key)}>{key === 'heat' ? '히트맵' : '막대'}</button>)}
      </div>}</div>
    {!data.sectors.length ? <p className="state" role="status">업종 ETF 시세가 아직 수집되지 않았습니다.</p>
      : sectorView === 'heat' ? <div className="us-heat" role="list" aria-label="미국 업종 히트맵 (동일 크기 타일)">{data.sectors.map(sector => {
        const strength = Math.min(1, Math.abs(sector.changePercent) / 3)
        return <div role="listitem" key={sector.id} className="us-heat-tile"
          style={{ background: `color-mix(in srgb, var(${sector.changePercent >= 0 ? '--up' : '--down'}) ${Math.round(15 + strength * 60)}%, var(--panel, transparent))` }}>
          <strong>{sector.name}</strong><small>{sector.etf}</small><b>{financialPercent(sector.changePercent, true)}</b></div>
      })}</div>
        : <SectorBars label="미국 업종 ETF 등락률" rows={data.sectors.map(sector => ({ id: sector.id, name: sector.name, note: sector.etf, changePercent: sector.changePercent }))} />}
    {basisNote}
  </section>
  return <div className="us-market-panel">
    <div className="us-market-strip" role="group" aria-label="미국 시장 상태">
      <span className="badge" data-session={session.id}>{session.label}</span>
      {vix !== null && <span className="us-vix"><span>VIX</span>{vix === 'error' ? <small>불러오지 못함</small> : <>
        <strong className="num">{financialNumber(vix.value)}</strong>
        {vix.change !== null && <small className={vix.change > 0 ? 'rise' : 'fall'}>{financialNumber(vix.change, 2, true)}{vix.changePercent !== null && ` (${financialPercent(vix.changePercent, true)})`}</small>}
        <small className="muted">{vixClose?.label} · {vix.source} · 기준일 {vix.tradingDate}{vixClose?.stale ? ' · 갱신 지연' : ''}</small>
      </>}</span>}
    </div>
    {!result ? <LoadingSkeleton message="미국 시장 지표를 불러오는 중입니다." shape="rows" />
      : !data ? <div className="panel state insight-unconnected" role="status" data-state="unavailable">
        <p>업종별 동향·주요 종목 데이터를 아직 불러오지 못합니다.</p>
        <small>{codeReason(result.errorCode, '미국 시장 요약 API 미배포')}. 지수·종목 일봉은 종목 상세에서 확인하세요.</small>
        {sessions}</div>
      : <SubTabs label="해외시장 보기" sticky items={[
        { id: 'movers', label: '주요 종목', icon: Zap, content: movers },
        { id: 'heatmap', label: '히트맵', icon: LayoutGrid, content: heatmap },
        { id: 'sectors', label: '업종(ETF)', icon: Compass, content: sectors },
        { id: 'sessions', label: '거래 세션', icon: Clock, content: sessions },
      ]} />}
  </div>
}
