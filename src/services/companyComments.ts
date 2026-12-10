import { isRecord } from './apiFinanceService'
import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'
import type { MarketSymbol } from '../types/marketSymbol'

// Owner-only stored AI company comments (written in batches by Claude Code; never generated when the screen opens).
export type CommentBasis = 'revenue' | 'plan' | 'theme' | 'unverified'
export type CommentPoint = { text: string; basis: CommentBasis }
export type CompanyComment = {
  key: string; market: 'KR' | 'US'; symbol: string; status: 'available'
  name?: string; kind: 'company' | 'etf'; sector: string; themes: string[]; businessSummary: string; aiComment: string
  keyDrivers: CommentPoint[]; watchPoints: CommentPoint[]
  etf?: { index: string; holdings: string; features: string }
  verification: 'dart-segments' | 'web-sources' | 'model-knowledge'; verificationLabel?: string; knowledgeBasis?: string
  sourceReferences: { name: string; url: string; accessedAt: string; kind: string }[]
  sourceDate: string | null; generatedAt: string; updatedAt: string; author?: string
}
export const basisLabel: Record<CommentBasis, string> = { revenue: '매출 발생', plan: '계획·추진', theme: '테마(실적 아님)', unverified: '미확인' }

const points = (value: unknown) => Array.isArray(value) && value.every(item => isRecord(item) && typeof item.text === 'string' && typeof item.basis === 'string' && item.basis in basisLabel)
function valid(item: Record<string, unknown>) {
  return item.status === 'available' && typeof item.key === 'string' && typeof item.aiComment === 'string' && typeof item.businessSummary === 'string'
    && typeof item.sector === 'string' && points(item.keyDrivers) && points(item.watchPoints) && Array.isArray(item.sourceReferences)
    && (item.sourceReferences as unknown[]).every(ref => isRecord(ref) && typeof ref.url === 'string' && /^https?:\/\//.test(ref.url) && typeof ref.name === 'string')
}

function parse(value: unknown): Map<string, CompanyComment> {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Invalid comments')
  const out = new Map<string, CompanyComment>()
  for (const item of value.items) if (isRecord(item) && valid(item)) out.set(item.key as string, { themes: [], ...item } as unknown as CompanyComment)
  return out
}

const cache = createRequestCache<Map<string, CompanyComment>>(16, 10 * 60_000)
export function loadCompanyComments(listings: MarketSymbol[]) {
  const list = [...new Map(listings.map(item => [item.market + ':' + item.symbol, { market: item.market, symbol: item.symbol }])).entries()]
    .sort(([a], [b]) => a.localeCompare(b)).map(([, item]) => item).slice(0, 100)
  if (!list.length) return Promise.resolve(new Map<string, CompanyComment>())
  return cache.load(JSON.stringify([memberDataEpoch(), list]), async () => {
    const response = await fetchMemberApi('/api/v1/companies/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listings: list }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('comments ' + response.status)
    return parse(await response.json())
  })
}

// A comment needs a rewrite when a newer annual report was filed after its sources (date from the cached DART profile).
export const staleComment = (comment: CompanyComment | undefined, latestFiling: string | null | undefined) =>
  !!comment?.sourceDate && !!latestFiling && latestFiling > comment.sourceDate

// Refresh requests are a local per-user list handed to the next writing batch.
const requestKey = (userId?: string) => 'finance.commentRequests.' + (userId ?? 'guest')
export function readCommentRequests(userId?: string): Record<string, string> {
  try { const value = JSON.parse(localStorage.getItem(requestKey(userId)) ?? '{}'); return isRecord(value) ? value as Record<string, string> : {} } catch { return {} }
}
export function writeCommentRequests(userId: string | undefined, value: Record<string, string>) {
  try { localStorage.setItem(requestKey(userId), JSON.stringify(value)); return true } catch { return false }
}
