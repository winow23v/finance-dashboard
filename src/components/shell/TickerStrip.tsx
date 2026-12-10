import { ArrowLeftRight } from 'lucide-react'
import type { MarketIndex } from '../../types/finance'
import { financialNumber, financialPercent } from '../../services/financialNumbers'

export type TickerItem = { id: string; label: string; href: string; quote?: MarketIndex | null }
type FxItem = { rate: number | null; observationDate: string | null } | null | undefined

function Delta({ percent }: { percent: number | null | undefined }) {
  if (percent === null || percent === undefined) return null
  const direction = percent > 0 ? 'up' : percent < 0 ? 'down' : 'flat'
  return <span className={'ticker-delta ' + direction}>{financialPercent(percent, true)}</span>
}

/** Five core prices in one line; each links to its detail. Missing values show an em dash, never a reason. */
export function TickerStrip({ items, fx, loading }: { items: TickerItem[]; fx: FxItem; loading: boolean }) {
  return <nav className="ticker-strip" aria-label="핵심 지표">
    {items.map(({ id, label, href, quote }) => {
      const value = quote && quote.status !== 'unavailable' ? quote : undefined
      return <a key={id} className="ticker-item" href={href} aria-busy={loading && !quote ? true : undefined}>
        <span className="ticker-label">{label}</span>
        <span className="ticker-price num">{value ? financialNumber(value.price) : '—'}</span>
        <Delta percent={value?.changePercent} />
      </a>
    })}
    <a className="ticker-item" href="#economy/fx/USD/KRW">
      <span className="ticker-label"><ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />USD/KRW</span>
      <span className="ticker-price num">{fx?.rate != null ? financialNumber(fx.rate) : '—'}</span>
    </a>
  </nav>
}
