import { useState } from 'react'
import { Pause, Play, Sparkles } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialPercent, financialRate } from '../../services/financialNumbers'

export type Mover = { name: string; href: string; percent: number }

const pct = (quote?: MarketIndex) => quote && quote.status !== 'unavailable' ? quote.changePercent : null
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

export type DomesticLine = { label: string; percent: number; basis: string }

/** Four lines at most: KOSPI/KOSDAQ (Toss intraday for the owner, else the KRX close), US close, USD/KRW and ±3% watchlist movers. */
export function OneMinuteSummary({ indices, domestic = [], usdKrw, usdKrwDate, usBasis, movers }: { indices?: MarketIndex[] | null; domestic?: DomesticLine[]; usdKrw?: number | null
  usdKrwDate?: string | null; usBasis?: string; movers: Mover[] }) {
  const spx = pct(indices?.find(quote => quote.id === 'spx'))
  const nasdaq = pct(indices?.find(quote => quote.id === 'nasdaq'))
  const lines = [
    domestic.length ? <>국내 증시 {domestic.map((line, index) => <span key={line.label}>{index > 0 && ' · '}{line.label} <b className={'num ' + tone(line.percent)}>{financialPercent(line.percent, true)}</b></span>)}
      <span className="muted"> · {[...new Set(domestic.map(line => line.basis))].join(" · ")}</span></> : null,
    spx !== null || nasdaq !== null ? <>미국 증시 {spx !== null && <>S&amp;P 500 <b className={'num ' + tone(spx)}>{financialPercent(spx, true)}</b></>}
      {spx !== null && nasdaq !== null && ' · '}{nasdaq !== null && <>NASDAQ <b className={'num ' + tone(nasdaq)}>{financialPercent(nasdaq, true)}</b></>}
      {usBasis && <span className="muted"> · {usBasis}</span>}</> : null,
    usdKrw ? <>원/달러 기준환율 <b className="num">{financialRate(usdKrw, 'KRW')}원</b>{usdKrwDate && <span className="muted"> · ECB 기준일 {usdKrwDate.slice(5)}</span>}</> : null,
  ].filter(Boolean)
  if (!lines.length && !movers.length) return null
  return <section className="one-minute" aria-label="1분 요약">
    <span className="one-minute-badge"><Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />1분 요약</span>
    {!!lines.length && <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>}
    {!!movers.length && <MoverTicker movers={movers} />}
  </section>
}

/** Watchlist ±3% movers on one scrolling line. Pauses on hover, keyboard focus or a tap; static with reduced motion. */
function MoverTicker({ movers }: { movers: Mover[] }) {
  const [paused, setPaused] = useState(false)
  const items = (copy: number) => movers.map(mover => <li key={copy + mover.href} aria-hidden={copy ? true : undefined}>
    <a href={mover.href} tabIndex={copy ? -1 : undefined}>{mover.name}</a> <b className={'num ' + tone(mover.percent)}>{financialPercent(mover.percent, true)}</b>
  </li>)
  return <div className={'mover-ticker' + (paused ? ' paused' : '') + (movers.length < 3 ? ' still' : '')} aria-label="관심종목 큰 변동 (±3% 이상)"
    onPointerUp={event => { if (event.pointerType === 'touch' && !(event.target as HTMLElement).closest('a')) setPaused(value => !value) }}>
    <span className="mover-ticker-label">관심종목 큰 변동</span>
    {movers.length >= 3 && <button type="button" className="icon-button mover-ticker-toggle" aria-pressed={paused}
      aria-label={paused ? '자막 재생' : '자막 일시정지'} title={paused ? '재생' : '일시정지'}
      onPointerUp={event => event.stopPropagation()} onClick={() => setPaused(value => !value)}>
      {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}</button>}
    <div className="mover-ticker-window">
      <ul className="mover-ticker-track" style={{ animationDuration: Math.max(12, movers.length * 5) + 's' }}>{items(0)}{movers.length >= 3 && items(1)}</ul>
    </div>
  </div>
}
