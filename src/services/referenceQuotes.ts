import { createRequestCache } from './requestCache'
import { usePublicData } from './usePublicData'
import { parseReferenceQuotes, type ReferenceGroup } from './referenceQuotesParse'

export { formatReferencePrice, type ReferenceGroup, type ReferenceRow } from './referenceQuotesParse'

export const referenceCache = createRequestCache<ReferenceGroup[]>(2, 30_000)
export function useReferenceQuotes(revision: number, enabled = true) {
  return usePublicData(enabled ? '/api/v1/market/reference-quotes' : undefined, revision, parseReferenceQuotes, undefined, true, referenceCache)
}
