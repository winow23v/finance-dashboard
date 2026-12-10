import { segmentAnalysis } from './analysis-provider.mjs'

// Short company profiles for the owner's watchlist, built only from data already collected (OPEN DART cache).
// Reading never calls DART: symbols without a cache say "not-collected" (the owner's watchlist already queues them).
// The one-line summary is a fixed template over filed values; nothing is written from general knowledge.

const kstDay = time => new Date(time + 9 * 3_600_000).toISOString().slice(0, 10)
const industryGroup = { 'financial-insurance': '금융·보험업', 'non-financial': '비금융업' }

export function buildProfile(symbol, financials) {
  const mapping = financials?.mapping
  if (!mapping || mapping.status !== 'exact-code' || !financials.years?.length) return { symbol, status: 'not-collected' }
  const segments = segmentAnalysis(financials.segments)
  const evidence = mapping.sectorEvidence
  const industry = evidence?.code ? { code: evidence.code, group: industryGroup[mapping.sector] ?? null, source: evidence.source } : null
  const top = segments?.rows.filter(row => row.sharePercent !== null).slice(0, 3) ?? []
  const kind = segments?.basis === 'revenue-disaggregation' ? '주요 제품 매출' : '주요 사업부문'
  const summary = top.length ? `${kind}: ${top.map(row => `${row.name} ${row.sharePercent.toFixed(1)}%`).join(', ')}`
    + ` (${segments.year}년 사업보고서 ${segments.scope === 'consolidated' ? '연결' : '별도'}, 부문 합계 대비)` : null
  return {
    symbol, status: 'available', companyName: mapping.issuer?.name ?? null, corpCode: mapping.issuer?.corpCode ?? null,
    industry, summary,
    businessAreas: top.map(row => ({ name: row.name, sharePercent: row.sharePercent })),
    segmentBasis: segments?.basisLabel ?? null,
    segmentStatus: segments ? 'available' : financials.segments?.status ?? 'not-collected',
    source: segments ? { name: 'OPEN DART 사업보고서 XBRL', receiptId: segments.receiptId, filedAt: segments.filedAt } : { name: 'OPEN DART', receiptId: null, filedAt: null },
    asOf: segments?.filedAt ?? null,
  }
}

export function createCompanyProfiles({ readFinancials, clock = Date.now, ttlMs = 10 * 60_000 }) {
  const cache = new Map()
  return async symbols => {
    const today = kstDay(clock())
    const items = await Promise.all(symbols.map(async symbol => {
      const hit = cache.get(symbol)
      if (hit && clock() - hit.at < ttlMs && hit.day === today) return hit.value
      let value
      try { value = buildProfile(symbol, await readFinancials(symbol, today)) } catch { value = { symbol, status: 'unavailable' } }
      cache.set(symbol, { at: clock(), day: today, value })
      if (cache.size > 300) cache.delete(cache.keys().next().value)
      return value
    }))
    return { generatedAt: new Date(clock()).toISOString(), items }
  }
}
