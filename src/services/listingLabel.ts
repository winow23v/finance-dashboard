import { cachedName, ownerName } from './symbolNames'
import { registeredObservation } from './watchlistMetadata'
import type { MarketSymbol } from '../types/marketSymbol'

/** "이름(코드)" for messages; the code alone when no name is known. */
export function listingLabel(listing: MarketSymbol) {
  const name = ownerName(listing) ?? registeredObservation(listing).name ?? cachedName(listing)
  return name ? `${name}(${listing.symbol})` : listing.symbol
}
