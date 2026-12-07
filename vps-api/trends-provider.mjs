// Search-interest trends from the Naver DataLab Search Trend API (official, key-based, relative 0-100 ratios).
// Disabled unless the operator configures NAVER_DATALAB_CLIENT_ID / NAVER_DATALAB_CLIENT_SECRET.
import { ProviderError } from './public-provider.mjs'

export const trendPeriods = { '1W': { days: 7, unit: 'date' }, '1M': { days: 30, unit: 'date' }, '3M': { days: 90, unit: 'date' }, '1Y': { days: 365, unit: 'week' } }
export const trendKeywordPattern = '^[0-9A-Za-z가-힣 ]{1,30}$'

export function configureTrends({ id = process.env.NAVER_DATALAB_CLIENT_ID, secret = process.env.NAVER_DATALAB_CLIENT_SECRET } = {}) {
  return id?.trim() && secret?.trim() ? createTrendsProvider({ id: id.trim(), secret: secret.trim() }) : undefined
}

export function createTrendsProvider({ id, secret, fetchImpl = fetch, clock = Date.now }) {
  const cache = new Map()
  const kst = ms => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10)
  return async (keyword, period) => {
    const spec = trendPeriods[period]
    if (!spec) throw new ProviderError(400, 'UNSUPPORTED_TREND_PERIOD')
    const day = kst(clock())
    const key = `${keyword}|${period}|${day}`
    const hit = cache.get(key)
    if (hit && hit.expires > clock()) return hit.value
    const body = JSON.stringify({ startDate: kst(clock() - spec.days * 86_400_000), endDate: day, timeUnit: spec.unit,
      keywordGroups: [{ groupName: keyword, keywords: [keyword] }] })
    const response = await fetchImpl('https://openapi.naver.com/v1/datalab/search', { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret, 'Content-Type': 'application/json' } })
      .catch(() => { throw new ProviderError(503, 'TRENDS_CONNECTION_ERROR') })
    if (response.status === 429) throw new ProviderError(503, 'TRENDS_RATE_LIMITED')
    if (!response.ok) throw new ProviderError(503, response.status === 401 || response.status === 403 ? 'TRENDS_AUTH_REJECTED' : 'TRENDS_UNAVAILABLE')
    const payload = await response.json().catch(() => null)
    const rows = payload?.results?.[0]?.data
    if (!Array.isArray(rows) || rows.length > 400 || !rows.every(row => /^\d{4}-\d{2}-\d{2}$/.test(row?.period ?? '') && Number.isFinite(row?.ratio) && row.ratio >= 0 && row.ratio <= 100))
      throw new ProviderError(503, 'TRENDS_INVALID_RESPONSE')
    const value = { source: 'Naver DataLab', keyword, period, collectedAt: new Date(clock()).toISOString(), points: rows.map(row => ({ at: row.period + 'T00:00:00+09:00', value: row.ratio })) }
    if (cache.size >= 200) cache.delete(cache.keys().next().value)
    cache.set(key, { value, expires: clock() + 3_600_000 })
    return value
  }
}
