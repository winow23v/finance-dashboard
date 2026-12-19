import { FinanceApiError, getJson, getTossUsAnalysis, getUsAnalysis } from './apiFinanceService'
import { useEffect } from 'react'
import { forgetOwnerNames, rememberOwnerNames } from './symbolNames'

// Owner-only US data (Toss). The flag only decides which request the browser tries first; the server checks the role
// on every one of these routes. Other accounts never call them.
let owner = false
export function setUsOwner(value: boolean) {
  // Called while the app renders: only a real owner -> not-owner change clears names, so no listener is notified on every render.
  const wasOwner = owner
  owner = value
  if (!value && wasOwner) { forgetOwnerNames(); askedNames.clear() }
}
export const usOwner = () => owner

// Symbols whose Toss name was already asked for in this owner session, answered or not.
const askedNames = new Set<string>()
const usTicker = /^[A-Z][A-Z0-9-]{0,15}$/
export async function loadOwnerUsNames(symbols: readonly string[],
  read = (query: string) => getJson('/api/v1/toss/us/names?symbols=' + encodeURIComponent(query), false, undefined, 10_000)) {
  if (!owner || import.meta.env?.VITE_DATA_MODE === 'sample') return
  const wanted = [...new Set(symbols)].filter(symbol => usTicker.test(symbol) && !askedNames.has(symbol))
  for (let start = 0; start < wanted.length; start += 100) {
    const batch = wanted.slice(start, start + 100)
    batch.forEach(symbol => askedNames.add(symbol))
    let body
    try { body = await read(batch.join(',')) as { names?: Record<string, unknown> } } catch {
      // Not answered: the next screen that shows these asks again.
      batch.forEach(symbol => askedNames.delete(symbol))
      return
    }
    if (!owner) return
    rememberOwnerNames(Object.entries(body.names ?? {}).flatMap(([symbol, name]) => typeof name === 'string' ? [[{ market: 'US' as const, symbol }, name] as const] : []))
  }
}

/** Has the owner's session learn the Toss names of the US listings a screen shows. Does nothing for other accounts. */
export function useOwnerUsNames(listings: readonly { market: string; symbol: string }[]) {
  const key = [...new Set(listings.filter(item => item.market === 'US').map(item => item.symbol))].sort().join(',')
  const active = owner
  useEffect(() => { if (active && key) void loadOwnerUsNames(key.split(',')) }, [active, key])
}

type Analysis = Awaited<ReturnType<typeof getUsAnalysis>>
/**
 * Daily history of one US symbol. The owner reads Toss first; if Toss fails or has no bars the yfinance history is used
 * as a whole. Bars of the two providers are never combined.
 */
export async function loadUsAnalysis(symbol: string, signal: AbortSignal,
  sources = { toss: getTossUsAnalysis, yahoo: (code: string, abort: AbortSignal) => getUsAnalysis(code, abort) }): Promise<Analysis> {
  if (!owner || import.meta.env?.VITE_DATA_MODE === 'sample') return sources.yahoo(symbol, signal)
  let toss: Analysis | null = null
  try { toss = await sources.toss(symbol, signal) } catch (error) {
    signal.throwIfAborted()
    if (error instanceof FinanceApiError && error.status === 429) throw error
  }
  if (toss && toss.status !== 'unavailable') return toss
  return sources.yahoo(symbol, signal)
}

export type UsListing = { symbol: string; name: string; englishName: string | null; exchange: string; type: string }
export type UsSearchResult = { status: 'ready' | 'building' | 'unavailable'; total: number; items: UsListing[] }
const exchangeLabels: Record<string, string> = { NASDAQ: 'NASDAQ', NYSE: 'NYSE', AMEX: 'AMEX', US_ETC: '기타 미국시장' }
const typeLabels: Record<string, string> = { STOCK: '주식', ETF: 'ETF', ETN: 'ETN', REIT: '리츠', ADR: 'ADR', OTHER: '기타' }
export const usListingDetail = (item: UsListing) =>
  [item.symbol, exchangeLabels[item.exchange] ?? item.exchange, typeLabels[item.type] ?? item.type].join(' · ')

export function parseUsSearch(value: unknown): UsSearchResult {
  const body = value as { status?: unknown; total?: unknown; items?: unknown }
  if (!body || !['ready', 'building', 'unavailable'].includes(String(body.status)) || !Array.isArray(body.items)) throw new Error('Invalid US search response')
  const items = body.items.filter((item): item is UsListing => !!item && typeof item.symbol === 'string' && /^[A-Z][A-Z0-9-]{0,15}$/.test(item.symbol)
    && typeof item.name === 'string' && !!item.name && typeof item.exchange === 'string' && typeof item.type === 'string')
    .map(item => ({ symbol: item.symbol, name: item.name, englishName: typeof item.englishName === 'string' ? item.englishName : null, exchange: item.exchange, type: item.type }))
  return { status: body.status as UsSearchResult['status'], total: typeof body.total === 'number' ? body.total : items.length, items }
}

/** Searches the owner's US master by ticker, Korean or English name. Resolves to null for every other account. */
export async function searchUsListings(query: string, signal: AbortSignal, type?: 'STOCK' | 'ETP'): Promise<UsSearchResult | null> {
  const text = query.trim().slice(0, 64)
  if (!owner || !text || import.meta.env?.VITE_DATA_MODE === 'sample') return null
  const result = parseUsSearch(await getJson('/api/v1/toss/us/search?q=' + encodeURIComponent(text) + (type ? '&type=' + type : ''), false, signal, 10_000))
  // The account may have changed while the request was out.
  if (!owner) return null
  rememberOwnerNames(result.items.map(item => [{ market: 'US', symbol: item.symbol }, item.name] as const))
  return result
}
export const usSearchNote = (result: UsSearchResult | null) => result?.status === 'building'
  ? '미국 종목 목록을 처음 준비하는 중입니다. 잠시 후 다시 검색해 주세요.'
  : result?.status === 'unavailable' ? '미국 종목 목록을 불러오지 못했습니다. 티커로는 열 수 있습니다.' : null
