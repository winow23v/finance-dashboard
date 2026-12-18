import { DisplayCurrencyToggle, DisplayPrice } from './DisplayCurrency'
import { ProgressiveList } from './ui/ProgressiveList'
import { WatchStar } from './watch/WatchStar'
import { track } from '../services/analytics'
import { financialNumber, financialPercent, shareVolume } from '../services/financialNumbers'
import { ClientPages } from './ClientPages'
import { formatWon } from '../services/formatWon'
import { SegmentTabs } from "./SegmentTabs"
import { Dialog } from './Dialog'
import { InfoTip } from './InfoTip'
import { Maximize2 } from 'lucide-react'
import { lazy, Suspense, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { heatmapColor, heatmapTextColor, layoutHeatmap } from '../services/marketHeatmap'
import { stockHref } from '../services/marketListings'
import type { KrxMarket, KrxMarketRow, KrxOverview } from '../types/finance'
import { krxStateLabels } from './KrxStocks'
import { useLiveTrades } from '../services/liveQuotes'
import { displayedBasis, selectQuote } from '../services/priceBasis'
import { kstStamp } from '../services/tossMarket'
import { lastClosedKrDay } from '../services/marketSession'

const SectorBubbles = lazy(() => import('./SectorBubbles'))
const link = (row: KrxMarketRow) => stockHref({ market: 'KR', exchange: 'XKRX', symbol: row.symbol })
// Outside the up/flat/down scale.
// Striped, so it cannot be read as the flat grey.
const UNRATED_FILL = 'repeating-linear-gradient(45deg, #414B58 0 5px, #6b7280 5px 10px)'
const rate = (row: KrxMarketRow) => row.changePercent === null ? '등락률 미확인' : financialPercent(row.changePercent, true)
export function krxOverviewReason(reason: KrxOverview['reason']) {
  return reason === 'same-date-data-unavailable' ? '동일 거래일 자료 미확인'
    : reason ? krxStateLabels[reason] : undefined
}

const state = (data?: KrxOverview | null) => data === undefined ? 'KRX 시장 데이터를 불러오는 중입니다.'
  : data === null ? 'KRX 조회 실패' : krxOverviewReason(data.reason) ?? 'KRX 자료 미확인'
const mobileHeatmap = '(max-width: 767.98px)'
function subscribeMobileHeatmap(onChange: () => void) {
  const query = matchMedia(mobileHeatmap)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

const isMobileHeatmap = () => matchMedia(mobileHeatmap).matches
const desktopHeatmap = () => false
const movementClass = (value: number | null) => value === null || value === 0 ? 'krx-flat' : value > 0 ? 'krx-up' : 'krx-down'

function MarketBasis({ data }: { data: KrxOverview }) {
  const { reason } = data
  const status = data.usingPreviousClose ? '이전 정상 종가 사용'
    : reason === 'provider-error' || reason === 'provider-not-configured' || reason === 'not-published' ? krxStateLabels[reason] : null
  return <>{status && <p className="heatmap-meta" role="status">{status}</p>}
    {data.tradingDate && <details className="heatmap-meta"><summary>시장 데이터 기준</summary><time dateTime={data.tradingDate}>{data.tradingDate}</time> 종가 · {data.source}</details>}</>
}

const rankings = [
  { key: 'turnover', label: '거래대금 상위', format: (row: KrxMarketRow) =>
    formatWon(row.turnover) },
  { key: 'volume', label: '거래량 상위', format: (row: KrxMarketRow) => shareVolume(row.volume) },
  { key: 'advances', label: '상승률 상위', format: rate },
  { key: 'declines', label: '하락률 상위', format: rate },
] as const

export function KrxMovers({ data, message }: { data?: KrxOverview | null; message?: string }) {
  const leaders = data?.leaders
  return <section className="panel movers-panel" aria-label="주요 등락 현황">
    <div className="section-heading"><h2>주요 등락 현황 {data?.tradingDate && <small>한국거래소 통계정보 · {data.tradingDate} 종가</small>}</h2>
      {leaders && Object.values(leaders).some(rows => rows?.some(row => row.price > 0)) && <DisplayCurrencyToggle />}
    </div>
    {!data || !leaders ? <p className="state" role="status">{message ?? state(data)}</p> : <>
      <MarketBasis data={data} />
      <SegmentTabs label="시장 랭킹" items={rankings.flatMap(({ key, label, format }) => {
          const rows = leaders[key]
          if (!rows) return []
          return [{ label, content: rows.length ? <ProgressiveList rows={rows}>{visible => <ol className="stock-list ranking-list">
              {visible.map(row => <li key={row.market + ':' + row.symbol} className="has-watch">
                <WatchStar item={{ market: 'KR', exchange: 'XKRX', symbol: row.symbol }} name={row.shortName} />
                <a className="stock-detail-link" href={link(row)}>
                  <span className="mover-name" title={row.shortName}>
                    {row.shortName}
                  </span>
                  <small>{row.market} · {row.symbol}</small>
                </a>
                <span>
                  {row.price > 0 && <DisplayPrice value={row.price} currency="KRW" />}
                  <span className={key === 'advances' || key === 'declines' ? movementClass(row.changePercent) : undefined}>{format(row)}</span>
                </span>
              </li>)}
            </ol>}</ProgressiveList> : <p className="state">해당 종목 없음</p> }]
        })} />
    </>}
  </section>
}

export function KrxHeatmap({ data, message, sectorBubbles }: { data?: KrxOverview | null; message?: string; sectorBubbles?: boolean }) {
  const [filter, setFilter] = useState<KrxMarket | ''>('')
  const [order, setOrder] = useState<'cap' | 'price' | 'change'>('cap')
  const [active, setActive] = useState<{ key: string; pinned: boolean }>()
  const [expanded, setExpanded] = useState(false)
  const touch = useRef(false)
  const tooltip = useId()
  const mobile = useSyncExternalStore(subscribeMobileHeatmap, isMobileHeatmap, desktopHeatmap)
  // Every screen starts with the map and offers the same three views; a phone only draws fewer tiles.
  const [chosen, setChosen] = useState<'map' | 'bubbles' | 'list'>()
  const view = chosen === 'bubbles' && !sectorBubbles ? 'map' : chosen ?? 'map'
  const showMap = view === 'map'
  const showList = view === 'list'
  // Owner-only Toss trades replace price and rate of the shown rows; tile areas stay on the confirmed market cap.
  const shownRows = ((filter ? data?.marketTiles[filter] : data?.tiles) ?? []).slice(0, 60)
  // The bubble view shows none of these rows, so it subscribes to nothing.
  const trades = useLiveTrades(view === 'bubbles' ? [] : shownRows.map(row => row.symbol))
  const priced = useMemo(() => {
    let count = 0
    const apply = (rows: KrxMarketRow[]) => rows.map((row): KrxMarketRow & { unrated?: boolean; liveDate?: string } => {
      const quote = data?.tradingDate && row.price !== null ? selectQuote('KR', { price: row.price, changePercent: row.changePercent, tradingDate: data.tradingDate },
        trades.trades.get(row.symbol), trades.krPrevious) : undefined
      if (!quote?.live) return row
      count++
      // Without a verified reference the price still matches the other screens; the rate is unknown, not 0%.
      return { ...row, price: quote.price, changePercent: quote.changePercent, unrated: quote.changePercent === null, liveDate: quote.tradingDate }
    })
    const rows = apply((filter ? data?.marketTiles[filter] : data?.tiles) ?? [])
    return { rows, live: count }
  }, [data, filter, trades])
  const listRows = useMemo(() => {
    const rows = priced.rows
    if (order === 'cap') return rows
    const value = (row: KrxMarketRow) => (order === 'price' ? row.price : row.changePercent) ?? -Infinity
    return [...rows].sort((a, b) => value(b) - value(a) || a.symbol.localeCompare(b.symbol))
  }, [priced, order])
  const selected = useMemo(() => priced.rows.slice(0, mobile ? 20 : 60), [priced, mobile])
  // The notice describes the rows on screen: the map draws fewer of them on a phone, the list pages through all.
  const displayed = showList ? listRows : selected
  const basis = data?.tradingDate && displayed.length ? displayedBasis(displayed.map(row => row.liveDate ?? null), data.tradingDate, lastClosedKrDay()) : null
  const key = (row: KrxMarketRow) => row.market + ':' + row.symbol
  const focused = selected?.find(row => key(row) === active?.key)
  const groups = useMemo(() => layoutHeatmap(['KOSPI', 'KOSDAQ'].flatMap(market => {
    const rows = selected?.filter(row => row.market === market && row.marketCap !== null && row.marketCap > 0 && (row.changePercent !== null || row.unrated)) ?? []
    return rows.length ? [{ market, rows, cap: rows.reduce((sum, row) => sum + (row.marketCap ?? 0), 0) }] : []
  }), group => group.cap).map(group => ({
    ...group, tiles: layoutHeatmap(group.row.rows, row => row.marketCap ?? 0, group.rect),
  })), [selected])
  // The same tiles are drawn in the page and, enlarged, in the dialog.
  const treemap = <div className="heatmap-map">
          {groups.map(({ row, tiles }) => <div key={row.market} role="group" aria-label={row.market}>
            {tiles.map(({ row: item, rect }) => {
              if (item.changePercent === null && !item.unrated) return null
              // A neutral grey outside the colour scale marks "rate unknown", so it is not read as flat.
              const background = item.changePercent === null ? UNRATED_FILL : heatmapColor('KR', item.changePercent)
              const itemKey = key(item)
              const label = item.shortName + ' ' + rate(item) + ' (' + item.symbol + ')'
              return <a key={itemKey} href={link(item)} className="heatmap-tile" aria-label={label}
                aria-describedby={active?.key === itemKey ? tooltip : undefined}
                onPointerEnter={event => { if (event.pointerType === 'mouse') setActive({ key: itemKey, pinned: false }) }}
                onPointerLeave={() => { if (!active?.pinned) setActive(undefined) }}
                onPointerDown={event => { touch.current = event.pointerType === 'touch' }}
                onClick={event => {
                  if (touch.current && event.detail !== 0) {
                    event.preventDefault()
                    setActive({ key: itemKey, pinned: true })
                  }
                  touch.current = false
                }}
                onFocus={() => setActive({ key: itemKey, pinned: false })}
                onBlur={() => { if (!active?.pinned) setActive(undefined) }}
                onKeyDown={event => { if (event.key === 'Escape') setActive(undefined) }}
                style={{ left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%',
                  background, color: item.changePercent === null ? '#fff' : heatmapTextColor(background) }}>
                <span className="heatmap-ticker">{item.shortName}</span><span className="heatmap-rate">{rate(item)}</span>
              </a>
            })}
          </div>)}
        </div>
  return <>
  <div className="segmented krx-view-switch" role="group" aria-label="표시 방식">
    {([['map', '히트맵'], ['bubbles', '원형 버블'], ['list', '목록·표']] as const).filter(([id]) => id !== 'bubbles' || sectorBubbles).map(([id, label]) =>
      <button type="button" key={id} aria-pressed={view === id} onClick={() => { setActive(undefined); setChosen(id) }}>{label}</button>)}
  </div>
  {view === 'bubbles' ? <Suspense fallback={<p className="state" role="status">업종 자료를 불러오는 중입니다.</p>}><SectorBubbles /></Suspense> : <section className="panel market-heatmap" aria-label="국내 시장 히트맵">
    <div className="section-heading"><h2>{showMap ? '국내 시장 히트맵' : '시가총액 상위 종목'}{data?.tradingDate && <InfoTip label="자료 기준">
      <p><strong>표시 기준</strong> {basis?.label}</p>
      <p><strong>대상</strong> {filter || 'KOSPI·KOSDAQ'} 시가총액 상위 {displayed.length}종목</p>
      <p><strong>공급자</strong> {data.source}{basis && (basis.kind === 'live' || basis.kind === 'mixed') && ' · 체결가: 토스증권 Open API (관리자 계정 전용)'}</p>
      <p><strong>면적(시가총액) 기준일</strong> <time dateTime={data.tradingDate}>{data.tradingDate}</time> KRX 종가</p>
      {data.collectedAt && <p><strong>수집 완료</strong> {kstStamp(data.collectedAt)}</p>}
    </InfoTip>}</h2>
      {showMap && groups.length > 0 && <button type="button" className="button button-sm" onClick={() => { setActive(undefined); setExpanded(true); track('heatmap_view', { market: 'KR' }) }}><Maximize2 size={14} aria-hidden="true" /> 크게 보기</button>}
    </div>
    {data?.tradingDate ? <>
      <div className="heatmap-controls terminal-filters">
        <label>시장 <select value={filter} onChange={event => {
          setFilter(event.target.value as KrxMarket | '')
          track('filter_change', { feature_name: 'market_view' })
          setActive(undefined)
        }}><option value="">전체</option><option>KOSPI</option><option>KOSDAQ</option></select></label>
        {showMap && <div className="heatmap-legend" aria-label="등락률 색상 범례">
          {([[-3, '하락'], [0, '보합'], [3, '상승']] as const).map(([value, label]) => <span key={value}>
            <i aria-hidden="true" style={{ background: heatmapColor('KR', value) }} />{label} {financialPercent(value, true)}
          </span>)}
          {selected.some(row => row.changePercent === null) && <span><i aria-hidden="true" style={{ background: UNRATED_FILL }} />등락률 미확인</span>}
        </div>}
      </div>
      {basis && <p className="heatmap-meta heatmap-basis" role="status">{basis.label}{(data.reason === 'provider-error' || data.reason === 'provider-not-configured' || data.reason === 'not-published') && ' · ' + krxStateLabels[data.reason]}</p>}
      {groups.length ? <div className="krx-heatmap-layout">
        {showMap && treemap}
        {showList && <details className="krx-heatmap-list" open><summary>종가·등락률을 종목 목록으로 보기</summary>
          <label className="market-list-order">정렬 <select value={order}
            onChange={event => setOrder(event.target.value as typeof order)}>
            <option value="cap">시가총액</option><option value="price">종가</option><option value="change">등락률</option>
          </select></label>
          <ClientPages key={filter + ':' + order} items={listRows}
            label="종가·등락률 목록 페이지">{visible => <ul className="stock-list">
            {visible.map(row => <li key={key(row)} className="has-watch">
              <WatchStar item={{ market: 'KR', exchange: 'XKRX', symbol: row.symbol }} name={row.shortName} />
              <a className="stock-detail-link" href={link(row)} title={row.shortName}><span className="krx-stock-name">{row.shortName}</span><small>{row.market} · {row.symbol}</small></a>
              <span><strong className="heatmap-list-price">{financialNumber(row.price, 0)}원</strong><span className={movementClass(row.changePercent)}>{rate(row)}</span></span>
            </li>)}
          </ul>}</ClientPages>
        </details>}
        {showMap && <aside className="panel krx-heatmap-detail" aria-label="히트맵 종목 정보">
          {focused ? <>
            <div id={tooltip} role={active?.pinned ? undefined : 'tooltip'}><KrxTileInfo row={focused} /></div>
            {active?.pinned && <div className="krx-tile-selection">
              <a className="button" href={link(focused)}>종목 상세 보기</a>
              <button className="button" onClick={() => setActive(undefined)}>닫기</button>
            </div>}
          </> : <p className="heatmap-meta">타일을 가리키거나 선택하면 종목 정보를 볼 수 있습니다.</p>}
        </aside>}
      </div> : <p className="state" role="status">이 시장에 표시할 히트맵 자료가 없습니다.</p>}
    </> : <p className="state" role="status">{message ?? state(data)}</p>}
    {expanded && <Dialog title="국내 시장 히트맵" variant="wide" onClose={() => { setExpanded(false); setActive(undefined) }}>
      {treemap}
      <p className="heatmap-meta" aria-live="polite">{focused ? `${focused.shortName} · ${rate(focused)} · 시가총액 ${formatWon(focused.marketCap)}` : `시가총액 상위 ${selected?.length}종목 · 면적 시가총액, 색 등락률 · Esc로 닫기`}</p>
      {/* A touch only selects a tile, and the page behind the dialog is inert, so the way to the stock is here. */}
      {focused && active?.pinned && <a className="button" href={link(focused)}>종목 상세 보기</a>}
    </Dialog>}
  </section>}
  </>
}

function KrxTileInfo({ row }: { row: KrxMarketRow }) {
  return <>
    <strong>{row.shortName} · {row.symbol}</strong>
    <small>{row.market} · 종가 {financialNumber(row.price, 0)}원 · {rate(row)}</small>
    <small>시가총액 {formatWon(row.marketCap)}</small>
  </>
}

// Advance/decline counts and turnover totals of the same closing day as the movers and heatmap. Hidden (not guessed) when the
// server did not send breadth, e.g. before the API that computes it is deployed.
