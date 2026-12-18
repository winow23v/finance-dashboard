import { ArrowLeftRight } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialNumber, financialRate, financialPercent } from '../../services/financialNumbers'
import { href } from '../../services/routes'
import { FlashValue } from '../ui/FlashValue'

// `live` (owner Toss value) replaces the KRX close when it is at least as recent; `note` marks the basis (장중, 전일, MM-DD).
export type TickerItem = { id: string; label: string; href: string; quote?: MarketIndex | null
  live?: { price: number; changePercent: number | null }; note?: string; short?: string; basis?: string }
type FxItem = { rate: number | null; observationDate: string | null } | null | undefined

function Delta({ percent }: { percent: number | null | undefined }) {
  if (percent === null || percent === undefined) return <span className="ticker-delta flat" title="등락률 미확인">—</span>
  const direction = percent > 0 ? 'up' : percent < 0 ? 'down' : 'flat'
  return <span className={'ticker-delta ' + direction}>{financialPercent(percent, true)}</span>
}

/** Five core prices in one line; each links to its detail. Missing values show an em dash, never a reason. */
export function TickerStrip({ items, fx, loading }: { items: TickerItem[]; fx: FxItem; loading: boolean }) {
  // The same row on every screen, so switching tabs never changes the header height.
  return <nav className="ticker-strip slim" aria-label="핵심 지표">
    {items.map(({ id, label, href, quote, live, note, short, basis }) => {
      const value = live ?? (quote && quote.status !== 'unavailable' ? quote : undefined)
      return <a key={id} className="ticker-item" href={href} title={basis} aria-busy={loading && !quote && !live ? true : undefined}>
        <span className="ticker-label">{label}{note && <small className="ticker-note">{short ?? note}</small>}</span>
        <FlashValue className="ticker-price num" value={value?.price} scope={id}>{value ? financialNumber(value.price) : '—'}</FlashValue>
        <Delta percent={value?.changePercent} />
      </a>
    })}
    <a className="ticker-item ticker-fx" href={href('economy/fx/USD/KRW')}>
      <span className="ticker-label"><ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />USD/KRW{fx?.observationDate && <small className="ticker-note" title="ECB 기준일">{fx.observationDate.slice(5)}</small>}</span>
      <span className="ticker-price num">{fx?.rate != null ? financialRate(fx.rate, 'KRW') : '—'}</span>
    </a>
  </nav>
}
