import { useRef } from 'react'
import { sameListing } from '../../services/tradeEntry'

type Listing = { market: string; exchange: string; symbol: string }

/**
 * The listed position a selection stands for. A match found under another exchange code is kept for that selection:
 * once that position is gone the selection means nothing, it does not move on to another position of the ticker.
 */
export function useListedStock(list: readonly Listing[], picked: Listing | null, known: readonly Listing[]): Listing | undefined {
  const pin = useRef<{ from: Listing; to: Listing }>(undefined)
  if (!picked) return undefined
  if (pin.current?.from === picked) {
    const { to } = pin.current
    return list.find(item => item.market === to.market && item.exchange === to.exchange && item.symbol === to.symbol)
  }
  const found = sameListing(list, picked, known)
  if (found) pin.current = { from: picked, to: found }
  return found
}
