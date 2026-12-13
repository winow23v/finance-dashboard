import { isRecord } from './apiFinanceService'
import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'
import type { MarketSymbol } from '../types/marketSymbol'

// Official industry codes (KSIC / SIC) for the watched names; available to every approved member.
export type Industry = { system: 'KSIC' | 'SIC'; code: string; name?: string }

function parse(value: unknown): Map<string, Industry> {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Invalid industries')
  const out = new Map<string, Industry>()
  for (const item of value.items) {
    if (isRecord(item) && (item.market === 'KR' || item.market === 'US') && typeof item.symbol === 'string'
      && (item.system === 'KSIC' || item.system === 'SIC') && typeof item.code === 'string') {
      out.set(item.market + ':' + item.symbol, { system: item.system, code: item.code, ...(typeof item.name === 'string' && { name: item.name }) })
    }
  }
  return out
}

const cache = createRequestCache<Map<string, Industry>>(8, 10 * 60_000)
export function loadIndustries(listings: MarketSymbol[]) {
  const items = [...listings].sort((a, b) => (a.market + a.symbol).localeCompare(b.market + b.symbol)).slice(0, 100)
    .map(({ market, exchange, symbol }) => ({ market, exchange, symbol }))
  if (!items.length) return Promise.resolve(new Map<string, Industry>())
  return cache.load(JSON.stringify([memberDataEpoch(), items]), async () => {
    const response = await fetchMemberApi('/api/v1/market/watchlist/industries', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('industries ' + response.status)
    return parse(await response.json())
  })
}
