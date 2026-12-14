import { ArrowLeftRight } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialNumber, financialRate, financialPercent } from '../../services/financialNumbers'
import { href } from '../../services/routes'

// `live` (owner Toss value) replaces the KRX close when it is at least as recent; `note` marks the basis (장중, 전일, MM-DD).
export type TickerItem = { id: string; label: string; href: string; quote?: MarketIndex | null
  live?: { price: number; changePercent: number | null }; note?: string; basis?: string }
type FxItem = { rate: number | null; observationDate: string | null } | null | undefined

function Delta({ percent }: { percent: number | null | undefined }) {
  if (percent === null || percent === undefined) return null
  const direction = percent > 0 ? 'up' : percent < 0 ? 'down' : 'flat'
  return <span className={'ticker-delta ' + direction}>{financialPercent(percent, true)}</span>
}

/** Five core prices in one line; each links to its detail. Missing values show an em dash, never a reason. */
export function TickerStrip({ items, fx, loading, slim = false, onPick }: { items: TickerItem[]; fx: FxItem; loading: boolean
  /** Pages other than the overview: the four indices only, in one low row. */
  slim?: boolean
  /** Returns true when the current page can show this index itself, so the link is not followed. */
  onPick?: (id: string) => boolean }) {
  return <nav className={slim ? 'ticker-strip slim' : 'ticker-strip'} aria-label="핵심 지표">
    {items.map(({ id, label, href, quote, live, note, basis }) => {
      const value = live ?? (quote && quote.status !== 'unavailable' ? quote : undefined)
      return <a key={id} className="ticker-item" href={href} title={basis} aria-busy={loading && !quote && !live ? true : undefined}
        onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && onPick?.(id)) event.preventDefault() }}>
        <span className="ticker-label">{label}{note && <small className="ticker-note">{note}</small>}</span>
        <span className="ticker-price num">{value ? financialNumber(value.price) : '—'}</span>
        <Delta percent={value?.changePercent} />
      </a>
    })}
    {!slim && <a className="ticker-item" href={href('economy/fx/USD/KRW')}>
      <span className="ticker-label"><ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />USD/KRW{fx?.observationDate && <small className="ticker-note" title="ECB 기준일">{fx.observationDate.slice(5)}</small>}</span>
      <span className="ticker-price num">{fx?.rate != null ? financialRate(fx.rate, 'KRW') : '—'}</span>
    </a>}
  </nav>
}
