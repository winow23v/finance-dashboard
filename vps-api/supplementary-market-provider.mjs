import { providerAccess } from './data-access-provider.mjs'

// Provider-neutral contract for supplementary market data (investor flows, sector and theme strength) that Toss/KRX
// cannot supply to members. No transport lives here: a source is attached only after its terms are confirmed in the
// data-access registry. Every dataset carries the metadata below; values from different markets, sessions or
// observation dates are never merged.

const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const finiteOrNull = value => value === null || (typeof value === 'number' && Number.isFinite(value))
export const sessions = ['intraday-provisional', 'close-confirmed']
export const venues = ['KRX', 'NXT', 'KRX+NXT']

/**
 * @typedef {{ provider: string, source: string, observationDate: string, collectedAt: string, market: 'KOSPI'|'KOSDAQ',
 *   venue: 'KRX'|'NXT'|'KRX+NXT', session: 'intraday-provisional'|'close-confirmed', unit: 'KRW'|'shares'|'percent',
 *   dataAccessScope: string, redistributionAllowed: boolean|'unverified'|'non-commercial', stale: boolean }} DatasetMeta
 */
export function checkMeta(meta) {
  const problems = []
  if (!meta || typeof meta !== 'object') return ['meta-missing']
  for (const key of ['provider', 'source', 'dataAccessScope']) if (typeof meta[key] !== 'string' || !meta[key]) problems.push(key)
  if (!isDay(meta.observationDate)) problems.push('observationDate')
  if (!isTime(meta.collectedAt)) problems.push('collectedAt')
  if (!['KOSPI', 'KOSDAQ'].includes(meta.market)) problems.push('market')
  if (!venues.includes(meta.venue)) problems.push('venue')
  if (!sessions.includes(meta.session)) problems.push('session')
  if (!['KRW', 'shares', 'percent'].includes(meta.unit)) problems.push('unit')
  if (![true, false, 'unverified', 'non-commercial'].includes(meta.redistributionAllowed)) problems.push('redistributionAllowed')
  if (typeof meta.stale !== 'boolean') problems.push('stale')
  return problems
}

// Net buy amounts by investor type for one market, one venue, one observation date.
export function normalizeInvestorFlows(meta, row) {
  const problems = checkMeta(meta)
  if (problems.length) throw new Error('INVALID_META:' + problems.join(','))
  if (meta.unit !== 'KRW') throw new Error('INVALID_UNIT')
  const values = { foreign: row?.foreign ?? null, institution: row?.institution ?? null, individual: row?.individual ?? null }
  if (!Object.values(values).every(finiteOrNull)) throw new Error('INVALID_VALUE')
  return { ...meta, ...values }
}

// Sector or theme strength. Each row keeps its own constituent count when the source gives one; no recomputation.
export function normalizeGroupRanking(meta, kind, rows) {
  const problems = checkMeta(meta)
  if (problems.length) throw new Error('INVALID_META:' + problems.join(','))
  if (!['sector', 'theme'].includes(kind) || meta.unit !== 'percent' || !Array.isArray(rows)) throw new Error('INVALID_REQUEST')
  return { ...meta, kind, rows: rows.flatMap(row => typeof row?.name === 'string' && row.name.trim() && typeof row.changePercent === 'number' && Number.isFinite(row.changePercent)
    ? [{ name: row.name.trim(), changePercent: row.changePercent, risers: Number.isInteger(row.risers) ? row.risers : null,
      fallers: Number.isInteger(row.fallers) ? row.fallers : null, members: Number.isInteger(row.members) ? row.members : null }] : []) }
}

// Two datasets may be combined only when they describe the same market, venue, session and observation date.
export function combinable(a, b) {
  return ['market', 'venue', 'session', 'observationDate', 'unit'].every(key => a?.[key] === b?.[key])
}

/**
 * Wraps a future source. `load` is never called unless the registry marks the provider active; data is offered to
 * ordinary members only when the registry says redistribution is allowed. Otherwise the caller gets an explicit reason.
 */
export function createSupplementaryProvider({ provider, load, registry = providerAccess }) {
  const entry = registry.find(row => row.provider === provider)
  return {
    provider,
    async read({ audience = 'members' } = {}) {
      if (!entry || entry.status !== 'active') return { available: false, reason: 'PROVIDER_NOT_APPROVED' }
      if (audience === 'members' && entry.redistributionAllowed !== true) return { available: false, reason: 'REDISTRIBUTION_NOT_ALLOWED' }
      if (typeof load !== 'function') return { available: false, reason: 'PROVIDER_NOT_CONFIGURED' }
      return { available: true, data: await load() }
    },
  }
}
