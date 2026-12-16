import { TrendingDown, TrendingUp } from 'lucide-react'
import type { Quote } from '../types/finance'
import { financialNumber, financialPercent } from '../services/financialNumbers'

export const marketNames = { KR: '국내', US: '미국', FX: '외환' }

/** `won`: the change is an amount of a KRW-priced stock (whole won). Index points and USD keep two decimals. */
export function Change({ quote, market, detailed = false, won = false }: { market?: 'KR' | 'US'; quote: Pick<Quote, 'percent' | 'change'>; detailed?: boolean; won?: boolean }) {
  const rounded = Math.round(quote.change)
  const amount = won ? (rounded > 0 ? '+' : rounded < 0 ? '-' : '') + Math.abs(rounded).toLocaleString('ko-KR') + '원' : financialNumber(quote.change, 2, true)
  const Icon = quote.percent < 0 ? TrendingDown : TrendingUp
  return <span data-market={market} className={'change ' + (quote.percent > 0 ? 'up' : quote.percent < 0 ? 'down' : 'flat')}>
    {quote.percent !== 0 && <Icon size={15} strokeWidth={1.75} aria-hidden="true" />}
    {detailed ? amount + ' (' + financialPercent(quote.percent, true) + ')' : financialPercent(quote.percent, true)}
  </span>
}
