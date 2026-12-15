import { useState, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { href } from '../../services/routes'
import type { KrxMarket, KrxOverview } from '../../types/finance'
import { financialPercent } from '../../services/financialNumbers'
import { formatWon } from '../../services/formatWon'
import { useKrSectors } from '../MarketExtras'

export type Mover = { name: string; href: string; percent: number }
type Line = { key: string; label: string; body: ReactNode; basis?: string }

const markets: readonly KrxMarket[] = ['KOSPI', 'KOSDAQ']
const visible = 3
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

/** Short fixed list built from data the home screen already holds. Index and FX figures stay in the top strip. */
export function MarketBriefing({ krx, movers, notes, sectors }: {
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
  if (breadth) lines.push({ key: 'breadth', label: '등락 분포', basis, body: markets.map(market => <span key={market} className="briefing-part">
    {market} <b className="num up">상승 {breadth[market].advances.toLocaleString('ko-KR')}</b> · <b className="num down">하락 {breadth[market].declines.toLocaleString('ko-KR')}</b>
  </span>) })
  if (movers.length) lines.push({ key: 'movers', label: '관심종목', basis: '±3% 이상', body: <>
    {movers.slice(0, 3).map(mover => <span key={mover.href} className="briefing-part"><a href={mover.href}>{mover.name}</a> <b className={'num ' + tone(mover.percent)}>{financialPercent(mover.percent, true)}</b></span>)}
    {movers.length > 3 && <span className="briefing-part muted">외 {movers.length - 3}종목</span>}
  </> })
  if (breadth && markets.some(market => breadth[market].turnover !== null)) lines.push({ key: 'turnover', label: '거래대금', basis,
    body: markets.map(market => <span key={market} className="briefing-part">{market} <b className="num">{formatWon(breadth[market].turnover)}</b></span>) })
  const rest = lines.slice(visible)
  // All states share one line after the summaries: they are always seen and never push a summary out of view.
  const shown = notes.length ? [...lines.slice(0, visible), { key: 'status', label: '데이터 상태', body: notes.join(' · ') }] : lines.slice(0, visible)
  return <section className="panel market-briefing" aria-labelledby="market-briefing-title">
    <header className="side-card-head"><h2 id="market-briefing-title">시장 브리핑</h2>
      <a className="text-link" href={href('market')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a></header>
    {shown.length ? <BriefingList lines={shown} />
      : <p className="side-empty" role="status">{krx === undefined ? '시장 데이터를 불러오는 중입니다.' : '요약할 시장 자료가 없습니다.'}</p>}
    {(rest.length > 0 || sectors) && <details className="briefing-more" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
      <summary>{sectors ? '업종 강약 펼치기' : '지표 더 펼치기'}</summary>
      {rest.length > 0 && <BriefingList lines={rest} />}
      {sectors && opened && <SectorLines />}
    </details>}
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
