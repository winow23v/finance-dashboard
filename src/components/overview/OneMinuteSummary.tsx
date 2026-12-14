import { Sparkles } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialPercent, financialRate } from '../../services/financialNumbers'
import { SummaryCaptions, type Caption } from './SummaryCaptions'

export type Mover = { name: string; href: string; percent: number }

const pct = (quote?: MarketIndex) => quote && quote.status !== 'unavailable' ? quote.changePercent : null
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'

export type DomesticLine = { label: string; percent: number; basis: string }

/** Captions: KOSPI/KOSDAQ (Toss intraday for the owner, else the KRX close), US close, USD/KRW and ±3% watchlist movers, two to a caption. */
export function OneMinuteSummary({ indices, domestic = [], usdKrw, usdKrwDate, usBasis, movers }: { indices?: MarketIndex[] | null; domestic?: DomesticLine[]; usdKrw?: number | null
  usdKrwDate?: string | null; usBasis?: string; movers: Mover[] }) {
  const spx = pct(indices?.find(quote => quote.id === 'spx'))
  const nasdaq = pct(indices?.find(quote => quote.id === 'nasdaq'))
  const captions: Caption[] = []
  const add = (key: string, node: Caption["node"]) => captions.push({ key, node })
  if (domestic.length) add("kr", <>국내 증시 {domestic.map((line, index) => <span key={line.label}>{index > 0 && ' · '}{line.label} <b className={'num ' + tone(line.percent)}>{financialPercent(line.percent, true)}</b></span>)}
      <span className="muted"> · {[...new Set(domestic.map(line => line.basis))].join(" · ")}</span></>)
  if (spx !== null || nasdaq !== null) add("us", <>미국 증시 {spx !== null && <>S&amp;P 500 <b className={'num ' + tone(spx)}>{financialPercent(spx, true)}</b></>}
      {spx !== null && nasdaq !== null && ' · '}{nasdaq !== null && <>NASDAQ <b className={'num ' + tone(nasdaq)}>{financialPercent(nasdaq, true)}</b></>}
      {usBasis && <span className="muted"> · {usBasis}</span>}</>)
  if (usdKrw) add("fx", <>원/달러 기준환율 <b className="num">{financialRate(usdKrw, 'KRW')}원</b>{usdKrwDate && <span className="muted"> · ECB 기준일 {usdKrwDate.slice(5)}</span>}</>)
  for (let start = 0; start < movers.length; start += 2) add('movers-' + movers[start].href, <><span className="muted">관심종목 큰 변동 </span>
    {movers.slice(start, start + 2).map((mover, index) => <span key={mover.href}>{index > 0 && ' · '}<a href={mover.href}>{mover.name}</a> <b className={'num ' + tone(mover.percent)}>{financialPercent(mover.percent, true)}</b></span>)}</>)
  if (!captions.length) return null
  return <section className="one-minute" aria-label="1분 요약">
    <span className="one-minute-badge"><Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />1분 요약</span>
    <SummaryCaptions captions={captions} />
  </section>
}
