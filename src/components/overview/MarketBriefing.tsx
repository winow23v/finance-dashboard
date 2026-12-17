import { useState, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { href } from '../../services/routes'
import type { KrxMarket, KrxOverview } from '../../types/finance'
import { financialNumber, financialPercent } from '../../services/financialNumbers'
import { formatWon } from '../../services/formatWon'
import { useKrSectors } from '../MarketExtras'
import { DataSourceInfo } from '../InfoTip'
import { MarketJudgement } from './MarketJudgement'
import { focusMarket, type Focus, type MarketClock } from '../../services/marketSession'

export type Mover = { name: string; href: string; percent: number }
type Line = { key: string; label: string; body: ReactNode; basis?: string }
/** One index reading with its own basis: a confirmed close names its day, a Toss reading says so. */
export type IndexFigure = { id: string; market: 'KR' | 'US'; label: string; percent: number | null; price: number; basis: string; source?: string }

// Which summaries lead in each session; the rest stay behind the expander.
const order: Record<Focus, readonly string[]> = {
  'kr-before': ['us-index', 'movers', 'breadth'], 'kr-pre': ['us-index', 'movers', 'breadth'],
  'kr-regular': ['kr-index', 'turnover', 'breadth'], 'kr-close': ['kr-index', 'breadth', 'turnover'],
  'kr-after': ['kr-index', 'movers', 'breadth'], 'us-before': ['kr-index', 'us-index', 'movers'],
  'us-regular': ['us-index', 'movers', 'kr-index'], 'us-close': ['us-index', 'movers', 'kr-index'],
  holiday: ['kr-index', 'us-index', 'breadth'],
}
// What these sessions do not have here, said once rather than shown as if it were live.
const unprovided: Partial<Record<Focus, string>> = {
  'kr-pre': '시장 전체 프리마켓 요약은 미제공 · 아래는 표시된 기준일의 값',
  'kr-after': '시장 전체 애프터마켓 요약은 미제공 · 지수는 정규장 값',
}

const markets: readonly KrxMarket[] = ['KOSPI', 'KOSDAQ']
const visible = 3
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

/** Short fixed list built from data the home screen already holds. Index and FX figures stay in the top strip. */
export function MarketBriefing({ krx, movers, notes, sectors, clock, indices, revision }: {
  revision: number
  clock: MarketClock
  indices: IndexFigure[]
  /** undefined while loading, null when nothing usable arrived, absent entirely without a data connection. */
  krx?: KrxOverview | null; movers: Mover[]
  /** Delays, provider failures and closed days, already worded. */
  notes: string[]
  /** Owner only: sector strength is read when the viewer opens the extra part. */
  sectors: boolean
}) {
  const [opened, setOpened] = useState(false)
  const basis = krx?.tradingDate ? krx.tradingDate.slice(5) + ' KRX 종가' : undefined
  const breadth = krx?.breadth
  const lines: Line[] = []
  for (const market of ['KR', 'US'] as const) {
    const figures = indices.filter(item => item.market === market)
    if (figures.length) lines.push({ key: market === 'KR' ? 'kr-index' : 'us-index', label: market === 'KR' ? '국내 지수' : '미국 지수',
      body: figures.map(item => <span key={item.id} className="briefing-part">{item.label} <b className="num">{financialNumber(item.price)}</b>
        {item.percent !== null && <b className={'num ' + tone(item.percent)}> {financialPercent(item.percent, true)}</b>} <span className="muted">{item.basis}</span></span>) })
  }
  if (breadth) lines.push({ key: 'breadth', label: '등락 분포', basis, body: markets.map(market => <span key={market} className="briefing-part">
    {market} <b className="num up">상승 {breadth[market].advances.toLocaleString('ko-KR')}</b> · <b className="num down">하락 {breadth[market].declines.toLocaleString('ko-KR')}</b>
  </span>) })
  if (movers.length) lines.push({ key: 'movers', label: '관심종목', basis: '±3% 이상', body: <>
    {movers.slice(0, 3).map(mover => <span key={mover.href} className="briefing-part"><a href={mover.href}>{mover.name}</a> <b className={'num ' + tone(mover.percent)}>{financialPercent(mover.percent, true)}</b></span>)}
    {movers.length > 3 && <span className="briefing-part muted">외 {movers.length - 3}종목</span>}
  </> })
  if (breadth && markets.some(market => breadth[market].turnover !== null)) lines.push({ key: 'turnover', label: '거래대금', basis,
    body: markets.map(market => <span key={market} className="briefing-part">{market} <b className="num">{formatWon(breadth[market].turnover)}</b></span>) })
  const rank = (line: Line) => { const at = order[clock.focus].indexOf(line.key); return at < 0 ? visible : at }
  lines.sort((a, b) => rank(a) - rank(b))
  const rest = lines.slice(visible)
  // All states share one line after the summaries: they are always seen and never push a summary out of view.
  const shown = notes.length ? [...lines.slice(0, visible), { key: 'status', label: '데이터 상태', body: notes.join(' · ') }] : lines.slice(0, visible)
  return <section className="panel market-briefing" aria-labelledby="market-briefing-title">
    <header className="side-card-head"><h2 id="market-briefing-title">시장 브리핑{(indices.length > 0 || krx?.tradingDate) && <DataSourceInfo label="시장 브리핑 데이터 출처">
      {indices.map(item => item.source && <p key={item.id}><strong>{item.label}</strong> {item.source}</p>)}
      {krx?.tradingDate && <p><strong>등락 분포·거래대금</strong> {krx.source} · {krx.tradingDate} 종가</p>}
    </DataSourceInfo>}</h2>
      <a className="text-link" href={href(focusMarket(clock.focus) === 'US' ? 'global' : 'domestic')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a></header>
    <p className="heatmap-meta briefing-session">국내 {clock.kr.label} · 미국 {clock.us.label}
      {clock.kr.venues && ' · ' + clock.kr.venues}{unprovided[clock.focus] && ' · ' + unprovided[clock.focus]}</p>
    {shown.length ? <BriefingList lines={shown} />
      : <p className="side-empty" role="status">{krx === undefined ? '시장 데이터를 불러오는 중입니다.' : '요약할 시장 자료가 없습니다.'}</p>}
    {(rest.length > 0 || sectors) && <details className="briefing-more" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
      <summary>{sectors ? '업종 강약 펼치기' : '지표 더 펼치기'}</summary>
      {rest.length > 0 && <BriefingList lines={rest} />}
      {sectors && opened && <SectorLines />}
    </details>}
    {/* Only with a data connection (krx is absent without one). */}
    {krx !== undefined && <MarketJudgement revision={revision} />}
  </section>
}

function BriefingList({ lines }: { lines: Line[] }) {
  return <ul className="briefing-list">{lines.map(line => <li key={line.key}>
    <strong>{line.label}</strong>
    <span>{line.body}{line.basis && <small>{line.basis}</small>}</span>
  </li>)}</ul>
}

function SectorLines() {
  const result = useKrSectors()
  const data = result?.data
  if (!result) return <p className="side-empty" role="status">업종 자료를 불러오는 중입니다.</p>
  if (!data?.sectors.length) return <p className="side-empty" role="status">업종 강약 미확인</p>
  const ranked = [...data.sectors].sort((a, b) => b.changePercent - a.changePercent)
  const groups = [['강세 업종', ranked.filter(row => row.changePercent > 0).slice(0, 3)],
    ['약세 업종', ranked.filter(row => row.changePercent < 0).slice(-3).reverse()]] as const
  const toss = data.sectorBasis === 'toss-top-trading-amount-1d'
  return <BriefingList lines={groups.map(([label, rows]) => ({ key: label, label,
    basis: (data.tradingDate?.slice(5) ?? '기준일 미제공') + (toss ? ' · 토스 거래대금 상위 업종' : ' · 공식 업종지수 아님'),
    body: rows.length ? rows.map(row => <span key={row.market + row.name} className="briefing-part">{row.name} <b className={'num ' + tone(row.changePercent)}>{financialPercent(row.changePercent, true)}</b></span>) : '없음' }))} />
}
