import { Sparkles } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialNumber, financialPercent } from '../../services/financialNumbers'

export type Mover = { name: string; href: string; percent: number }

const pct = (quote?: MarketIndex) => quote && quote.status !== 'unavailable' ? quote.changePercent : null
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

/** Three lines at most: US close, the USD/KRW reference rate, and watchlist names that moved ±3% or more. */
export function OneMinuteSummary({ indices, usdKrw, movers }: { indices?: MarketIndex[] | null; usdKrw?: number | null; movers: Mover[] }) {
  const spx = pct(indices?.find(quote => quote.id === 'spx'))
  const nasdaq = pct(indices?.find(quote => quote.id === 'nasdaq'))
  const lines = [
    spx !== null || nasdaq !== null ? <>미국 증시 마감 {spx !== null && <>S&amp;P 500 <b className={'num ' + tone(spx)}>{financialPercent(spx, true)}</b></>}
      {spx !== null && nasdaq !== null && ' · '}{nasdaq !== null && <>NASDAQ <b className={'num ' + tone(nasdaq)}>{financialPercent(nasdaq, true)}</b></>}</> : null,
    usdKrw ? <>원/달러 기준환율 <b className="num">{financialNumber(usdKrw)}원</b></> : null,
    movers.length ? <>관심종목 큰 변동 {movers.slice(0, 4).map((mover, index) => <span key={mover.href}>{index > 0 && ' · '}
      <a href={mover.href}>{mover.name}</a> <b className={'num ' + tone(mover.percent)}>{financialPercent(mover.percent, true)}</b></span>)}</>
      : null,
  ].filter(Boolean)
  if (!lines.length) return null
  return <section className="one-minute" aria-label="1분 요약">
    <span className="one-minute-badge"><Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />1분 요약</span>
    <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
  </section>
}
