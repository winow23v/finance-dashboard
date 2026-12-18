import { DisplayCurrencyToggle, DisplayPrice } from './DisplayCurrency'
import { ProgressiveList } from './ui/ProgressiveList'
import { QuoteStatus } from './ui/QuoteStatus'
import { WatchStar } from './watch/WatchStar'
import { marketListings } from '../services/marketListings'
import { rememberOwnerNames } from '../services/symbolNames'
import { SectorBars } from './SectorBars'
import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { LazySection } from './LazySection'
import { DataSourceInfo } from './InfoTip'
import { track } from '../services/analytics'
import { getJson, isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason } from '../services/insights'
import { usDailyCloseLabel, usSession } from '../services/usSession'
import { stockHref } from '../services/marketListings'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { LoadingSkeleton } from './LoadingSkeleton'
import { useVix } from '../services/useVix'
import { heatmapColor, heatmapTextColor, layoutHeatmap } from '../services/marketHeatmap'
import { usHeatmapBasis, usHeatmapWeights } from '../services/usHeatmap'

type Row = { symbol: string; name: string; price: number; changePercent: number; volume?: number; live?: boolean; tradingDate?: string; delayed?: boolean }
type Overview = {
  source: string; collectedAt: string; tradingDate?: string | null; sessionData: Record<'premarket' | 'regular' | 'afterhours', { status: 'available' | 'unavailable'; reason?: string }>
  live?: { session: 'premarket' | 'regular' | 'afterhours'; source: string; observedAt: string } | null
  sectors: { id: string; name: string; etf: string; changePercent: number; tradingDate?: string; delayed?: boolean; live?: boolean }[]; movers: Row[]
}
// Each sector states its own session: one late ETF must not borrow the others' date.
const sectorBasis = (sector: Overview['sectors'][number]) => sector.live ? '장중' : (sector.tradingDate ?? '기준일 미확인') + (sector.delayed ? ' · 공급 지연' : '')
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

type TossMovers = { rankedAt: string | null; rows: { symbol: string; name: string; price: number; changePercent: number | null }[] }
/**
 * Owner only: the leaders list from the Toss trading-value ranking (owner-only route, never the shared overview cache).
 * Null until it has answered once or while it has nothing: the shared yfinance list is shown instead, never mixed in.
 */
function useTossMovers(enabled: boolean) {
  const [state, setState] = useState<{ data: TossMovers | null; failed: boolean }>({ data: null, failed: false })
  useEffect(() => {
    if (!enabled) { setState({ data: null, failed: false }); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let loaded = false
    const tick = async () => {
      if (!loaded || document.visibilityState === 'visible') try {
        const body = await getJson('/api/v1/toss/rankings?market=US&duration=1d&type=MARKET_TRADING_AMOUNT&count=20', false, controller.signal, 8_000)
        const rows = (isRecord(body) && Array.isArray(body.rankings) ? body.rankings : []).flatMap(row => {
          if (!isRecord(row) || typeof row.symbol !== 'string' || !isNumber(row.price)) return []
          const symbol = row.symbol.toUpperCase().replace(/\./g, '-')
          return [{ symbol, name: typeof row.name === 'string' && row.name ? row.name : symbol, price: row.price, changePercent: isNumber(row.changePercent) ? row.changePercent : null }]
        })
        if (controller.signal.aborted) return
        rememberOwnerNames(rows.filter(row => row.name !== row.symbol).map(row => [{ market: 'US' as const, symbol: row.symbol }, row.name] as const))
        loaded = rows.length > 0
        setState({ data: rows.length && isRecord(body) ? { rankedAt: typeof body.rankedAt === 'string' ? body.rankedAt : null, rows } : null, failed: !rows.length })
      } catch {
        if (!controller.signal.aborted) setState(previous => ({ ...previous, failed: true }))
      }
      if (!controller.signal.aborted) timer = setTimeout(tick, 60_000)
    }
    void tick()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [enabled])
  return state
}
const listingOf = (symbol: string) => marketListings.find(item => item.listing.market === 'US' && item.listing.symbol === symbol)?.listing
  ?? { market: 'US' as const, exchange: 'US', symbol }

export function UsMarketPanel({ owner = false, vixEnabled = false }: { owner?: boolean; vixEnabled?: boolean }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer) }, [])
  const session = usSession(now)
  const [sectorView, setSectorView] = useState<'heat' | 'bars'>('heat')
  const result = usePublicData('/api/v1/market/us/overview', 0, parseOverview, 15_000, false, cache)
  const data = result?.data
  const vix = useVix(vixEnabled)
  const vixClose = vix && vix !== 'error' ? usDailyCloseLabel(vix.tradingDate, now) : null
  const toss = useTossMovers(owner)
  // Which basis the figures have stays on screen once; provider names and how they are computed are behind the one ⓘ.
  const basisNote = data && <p className="heatmap-meta">{data.live ? <>{({ premarket: '프리마켓', regular: '정규장', afterhours: '애프터마켓' } as const)[data.live.session]} 준실시간 · {etFormat.format(new Date(data.live.observedAt))} ET</> : '일 종가 기준'}</p>
  const sourceInfo = data && <DataSourceInfo label="미국 시장 데이터 출처">
    {toss.data && <p><strong>주요 종목</strong> 토스증권 Open API · 1일 거래대금 순위{toss.data.rankedAt && ` · ${etFormat.format(new Date(toss.data.rankedAt))} ET 기준`}</p>}
    <p><strong>{toss.data ? '히트맵·업종' : '주요 종목·히트맵·업종'}</strong> {data.source.replace('(cached daily collection)', '(일 종가 · 저장 수집분)')}</p>
    <p><strong>히트맵</strong> 면적은 일 거래대금 추정(종가×거래량, yfinance 일봉)이며 거래량이 없으면 동일 크기입니다. 시가총액은 제공되지 않습니다.</p>
    <p><strong>업종</strong> 섹터 ETF의 가격 등락률이며 업종 순매수 금액이 아닙니다. 날짜는 ETF별 최신 확정 거래일입니다.</p>
  </DataSourceInfo>
  const sessions = <section className="panel" aria-label="미국 거래 세션">
    <div className="panel-heading"><div><h2><Clock size={17} aria-hidden="true" /> 미국 시장 세션</h2>
      <p>{session.nyTime} · {session.kstTime}{session.dst ? ' · 서머타임 적용(EDT)' : ' · 표준시(EST)'}</p></div></div>
    <p className="heatmap-meta">{session.reason && session.reason + ' · '}다음 전환: {session.nextChange}{session.earlyClose && ' · 조기 폐장일'}</p>
    <ul className="session-list">{(Object.keys(sessionNames) as (keyof typeof sessionNames)[]).map(id => {
      const status = data?.sessionData[id]
      return <li key={id} data-active={session.id === id}>
        <strong>{sessionNames[id]} <span className="session-kst">ET · 한국 {sessionKst[session.dst ? 'daylight' : 'standard'][id]}</span></strong>
        <small>{!result ? '확인 중' : !data ? '세션별 시세 미연동' : status?.status === 'available' ? '시세 제공' + (status.reason ? ' · ' + status.reason : '')
          : '시세 미제공' + (status?.reason ? ' · ' + status.reason : '')}</small></li>
    })}</ul>
  </section>
  const heatmap = data && (() => {
    const basis = usHeatmapBasis(data.movers)
    const { weights, floored } = usHeatmapWeights(data.movers, basis)
    const tiles = layoutHeatmap(data.movers, row => weights.get(row.symbol) ?? 0)
    return tiles.length ? <section className="panel" aria-label="미국 주요 종목 히트맵">
      <div className="panel-heading"><h2>주요 {data.movers.length}종목 히트맵</h2></div>
      <p className="heatmap-meta">미국 시장 전체가 아닌 주요 {data.movers.length}종목 · 면적 {basis === 'turnover-estimate' ? '거래대금 추정' : '동일 크기(거래량 미확보)'}{floored && ' · 작은 종목은 최소 크기로 표시'}</p>
      <div className="heatmap-map us-movers-map">{tiles.map(({ row, rect }) => {
        const background = heatmapColor('US', row.changePercent)
        return <a key={row.symbol} className="heatmap-tile" href={stockHref({ market: 'US', exchange: 'XNAS', symbol: row.symbol })}
          aria-label={`${row.name} ${financialPercent(row.changePercent, true)}`}
          style={{ left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%', background, color: heatmapTextColor(background) }}>
          <span className="heatmap-ticker">{row.symbol}</span><span className="heatmap-rate">{financialPercent(row.changePercent, true)}</span></a>
      })}</div>
    </section> : <p className="panel state" role="status">히트맵에 표시할 종목 시세가 없습니다.</p>
  })()
  const movers = data && (toss.data ? <section className="panel" aria-label="미국 주요 종목">
    <div className="panel-heading ui-list-heading"><h2 className="with-info">주요 종목 <small>거래대금 상위</small>{sourceInfo}</h2><DisplayCurrencyToggle /></div>
    <QuoteStatus mode={toss.failed ? 'failed' : 'observed'} observedAt={toss.data.rankedAt} />
    <ProgressiveList rows={toss.data.rows}>{visible => <div className="table-scroll" role="region" aria-label="미국 주요 종목" tabIndex={0}><table className="data-grid us-movers">
      <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">가격</th><th scope="col" className="num-col">등락률</th></tr></thead>
      <tbody>{visible.map(row => <tr key={row.symbol}>
        <th scope="row"><span className="table-name"><WatchStar item={listingOf(row.symbol)} name={row.name} />
          <a className="table-stock" href={stockHref(listingOf(row.symbol))}><b>{row.name}</b><small>{row.symbol}</small></a></span></th>
        <td className="num-col"><DisplayPrice value={row.price} currency="USD" /></td>
        <td className="num-col">{row.changePercent === null ? <span className="muted">—</span>
          : <span className="change-text" data-tone={row.changePercent > 0 ? 'up' : row.changePercent < 0 ? 'down' : 'flat'}>{financialPercent(row.changePercent, true)}</span>}</td>
      </tr>)}</tbody></table></div>}</ProgressiveList>
    {toss.failed && <p className="heatmap-meta" role="status">갱신에 실패해 이전 값을 표시합니다</p>}
  </section> : <section className="panel" aria-label="미국 주요 종목">
    <div className="panel-heading ui-list-heading"><h2 className="with-info">주요 종목{sourceInfo}</h2><DisplayCurrencyToggle /></div>
    <QuoteStatus mode={result?.refreshFailed ? 'failed' : data.live ? 'observed' : 'closeBasis'} observedAt={data.live?.observedAt} tradingDate={data.tradingDate} />
    {owner && toss.failed && <p className="heatmap-meta" role="status">토스 순위를 불러오지 못해 Yahoo 수집 목록을 표시합니다.</p>}
    {data.movers.length ? <ProgressiveList rows={data.movers}>{visible => <div className="table-scroll" role="region" aria-label="미국 주요 종목" tabIndex={0}><table className="data-grid us-movers">
      <thead><tr><th scope="col">종목</th><th scope="col" className="num-col">가격</th><th scope="col" className="num-col">등락률</th></tr></thead>
      <tbody>{visible.map(row => <tr key={row.symbol}>
        <th scope="row"><span className="table-name"><WatchStar item={listingOf(row.symbol)} name={row.name} />
          <a className="table-stock" href={stockHref(listingOf(row.symbol))}><b>{row.name}</b><small>{row.symbol}</small></a></span></th>
        <td className="num-col"><DisplayPrice value={row.price} currency="USD" />{data.live && !row.live && <small className="muted"> 일 종가</small>}{row.delayed && <small className="muted"> {row.tradingDate} · 공급 지연</small>}</td>
        <td className="num-col"><span className="change-text" data-tone={row.changePercent > 0 ? 'up' : row.changePercent < 0 ? 'down' : 'flat'}>{financialPercent(row.changePercent, true)}</span></td>
      </tr>)}</tbody></table></div>}</ProgressiveList> : <p className="state" role="status">수집된 종목 시세가 없습니다.</p>}
    {basisNote}
  </section>)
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
          <strong>{sector.name}</strong><small>{sector.etf}</small><b>{financialPercent(sector.changePercent, true)}</b><small>{sectorBasis(sector)}</small></div>
      })}</div>
        : <SectorBars label="미국 업종 ETF 등락률" rows={data.sectors.map(sector => ({ id: sector.id, name: sector.name, note: sector.etf + ' · ' + sectorBasis(sector), changePercent: sector.changePercent }))} />}
    {data.sectors.length > 0 && data.sectors.length < 11 && <p className="heatmap-meta">섹터 ETF 11종 중 {data.sectors.length}종 확보</p>}
  </section>
  return <div className="us-market-panel">
    {!result ? <LoadingSkeleton message="미국 시장 지표를 불러오는 중입니다." shape="rows" />
      : !data ? <div className="panel state insight-unconnected" role="status" data-state="unavailable">
        <p>업종별 동향·주요 종목 데이터를 아직 불러오지 못합니다.</p>
        <small>{codeReason(result.errorCode, '미국 시장 요약을 아직 제공하지 않습니다')}. 지수·종목 일봉은 종목 상세에서 확인하세요.</small>
        {sessions}</div>
      : <>
        {/* Movers first, then the map, sector ETFs and the sessions. */}
        <div className="market-grid">{movers}<LazySection title="주요 종목 히트맵" onShow={() => track('heatmap_view', { market: 'US' })}>{heatmap}</LazySection></div>
        <div className="market-grid">{sectors}{sessions}</div>
      </>}
    {vix !== null && <div className="us-market-strip" role="group" aria-label="미국 시장 상태">
      <span className="us-vix"><span>VIX</span>{vix === 'error' ? <small>데이터 없음</small> : <>
        <strong className="num">{financialNumber(vix.value)}</strong>
        {vix.change !== null && <small className={vix.change > 0 ? 'rise' : 'fall'}>{financialNumber(vix.change, 2, true)}{vix.changePercent !== null && ` (${financialPercent(vix.changePercent, true)})`}</small>}
        <small className="muted">{vixClose?.label} · {vix.source} · 기준일 {vix.tradingDate}{vixClose?.stale ? ' · 갱신 지연' : ''}</small>
      </>}</span>
    </div>}
  </div>
}
