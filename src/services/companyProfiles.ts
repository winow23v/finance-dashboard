import { rememberNames } from './symbolNames'
import { isRecord } from './apiFinanceService'
import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'

// Owner-only company profiles from cached OPEN DART data (business areas, industry code, one-line summary).
export type CompanyProfile = {
  symbol: string; status: 'available' | 'not-collected' | 'unavailable'
  companyName?: string | null; summary?: string | null; segmentBasis?: string | null; segmentStatus?: string
  industry?: { code: string; group: string | null; source: string } | null
  businessAreas?: { name: string; sharePercent: number | null }[]
  source?: { name: string; receiptId: string | null; filedAt: string | null }; asOf?: string | null
}

function parse(value: unknown): Map<string, CompanyProfile> {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Invalid profiles')
  const out = new Map<string, CompanyProfile>()
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.symbol !== 'string' || !['available', 'not-collected', 'unavailable'].includes(item.status as string)) continue
    if (item.summary !== undefined && item.summary !== null && typeof item.summary !== 'string') continue
    out.set(item.symbol, item as unknown as CompanyProfile)
  }
  return out
}

const cache = createRequestCache<Map<string, CompanyProfile>>(16, 10 * 60_000)
export function loadCompanyProfiles(symbols: string[]) {
  const list = [...new Set(symbols)].filter(symbol => /^[0-9A-Z]{6}$/.test(symbol)).sort().slice(0, 50)
  if (!list.length) return Promise.resolve(new Map<string, CompanyProfile>())
  return cache.load(JSON.stringify([memberDataEpoch(), list]), async () => {
    const response = await fetchMemberApi('/api/v1/companies/kr/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbols: list }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('profiles ' + response.status)
    const profiles = parse(await response.json())
    rememberNames([...profiles].map(([symbol, profile]) => [{ market: 'KR', symbol }, profile.companyName]))
    return profiles
  })
}
