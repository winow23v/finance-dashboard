import assert from 'node:assert/strict'
import { test } from 'node:test'
import { combinable, createSupplementaryProvider, normalizeGroupRanking, normalizeInvestorFlows } from './supplementary-market-provider.mjs'
import { accessSnapshot } from './data-access-provider.mjs'

// Fixtures are written in this project's own schema (not copied from any provider response).
const meta = { provider: 'fixture', source: 'test fixture', observationDate: '2026-12-09', collectedAt: '2026-12-09T08:00:00Z', market: 'KOSPI',
  venue: 'KRX', session: 'close-confirmed', unit: 'KRW', dataAccessScope: 'test', redistributionAllowed: 'unverified', stale: false }

test('investor flows require full metadata and keep missing amounts as null', () => {
  const flows = normalizeInvestorFlows(meta, { foreign: 1_000_000, institution: null })
  assert.deepEqual([flows.foreign, flows.institution, flows.individual, flows.session], [1_000_000, null, null, 'close-confirmed'])
  assert.throws(() => normalizeInvestorFlows({ ...meta, session: 'live' }, {}), /INVALID_META:session/)
  assert.throws(() => normalizeInvestorFlows({ ...meta, venue: undefined }, {}), /venue/)
  assert.throws(() => normalizeInvestorFlows({ ...meta, unit: 'shares' }, {}), /INVALID_UNIT/)
  assert.throws(() => normalizeInvestorFlows(meta, { foreign: '10' }), /INVALID_VALUE/)
})

test('sector/theme rows are validated and different markets, venues, sessions or dates are never combinable', () => {
  const ranking = normalizeGroupRanking({ ...meta, unit: 'percent' }, 'theme', [{ name: ' 반도체 ', changePercent: 2.1, members: 30 }, { name: '', changePercent: 1 }, { name: 'x', changePercent: NaN }])
  assert.deepEqual(ranking.rows, [{ name: '반도체', changePercent: 2.1, risers: null, fallers: null, members: 30 }])
  assert.equal(combinable(meta, { ...meta }), true)
  for (const change of [{ market: 'KOSDAQ' }, { venue: 'NXT' }, { session: 'intraday-provisional' }, { observationDate: '2026-12-08' }])
    assert.equal(combinable(meta, { ...meta, ...change }), false)
})

test('unapproved or non-redistributable providers never load and never reach members', async () => {
  let calls = 0
  const load = async () => { calls++; return [] }
  assert.deepEqual(await createSupplementaryProvider({ provider: 'naver-stock', load }).read(), { available: false, reason: 'PROVIDER_NOT_APPROVED' })
  assert.deepEqual(await createSupplementaryProvider({ provider: 'unknown', load }).read(), { available: false, reason: 'PROVIDER_NOT_APPROVED' })
  assert.deepEqual(await createSupplementaryProvider({ provider: 'krx', load }).read(), { available: false, reason: 'REDISTRIBUTION_NOT_ALLOWED' })
  assert.equal(calls, 0)
  const ok = await createSupplementaryProvider({ provider: 'sec', load }).read()
  assert.equal(ok.available, true); assert.equal(calls, 1)
  assert.equal((await createSupplementaryProvider({ provider: 'krx', load }).read({ audience: 'owner' })).available, true)
})

test('registry: every candidate is unused in production and every active member-facing source without clear permission is flagged', () => {
  const { providers, flagged } = accessSnapshot()
  assert.ok(providers.filter(row => row.status !== 'active').every(row => row.exposure === 'none'))
  assert.deepEqual(flagged.sort(), providers.filter(row => row.exposure === 'members' && row.redistributionAllowed !== true).map(row => row.provider).sort())
})
