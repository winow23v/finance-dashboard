import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { calculateFundamentals } from './fundamental-ratios-provider.mjs'
import { createIssuerMarketReader } from './issuer-market-coverage-provider.mjs'
import { createKrxProvider } from './krx-provider.mjs'

const date = '2026-11-27'
const common = { market: 'KOSPI', symbol: '000101', isin: 'KR0000000101', shareClass: '보통주', listedShares: 140 }
const preferred = { market: 'KOSPI', symbol: '000102', isin: 'KR0000000102', shareClass: '우선주', listedShares: 60 }
const evidence = {
  corpCode: '00010000', filing: { receiptId: '20261101000001', publishedOn: '2026-11-01' },
  evidenceAsOf: '2026-09-30', validFrom: '2026-11-01', validThrough: date,
  gdrTreatment: 'included-in-domestic-shares', issues: [common, preferred],
}
const krx = change => ({
  cachedIssue: async symbol => ({ ...(symbol === common.symbol ? common : preferred), asOf: date }),
  cachedMarketObservation: async issue => {
    const trade = { ...issue, tradingDate: date, listedSharesVerified: true, marketCap: 1_000, source: 'KRX OPEN API' }
    return change ? change(trade) : trade
  },
})

test('supplies a complete date-matched issuer set from operator evidence and cached trades', async () => {
  const result = await createIssuerMarketReader(krx(), [evidence])(common.symbol, date)
  assert.equal(result.coverage.status, 'verified')
  assert.equal(result.coverage.corpCode, evidence.corpCode)
  assert.deepEqual(result.coverage.provenance.filing, evidence.filing)
  assert.deepEqual(result.issues.map(issue => issue.mappingStatus), ['verified', 'verified'])
  assert.deepEqual(result.issues.map(issue => issue.corpCode), [evidence.corpCode, evidence.corpCode])
  const financials = { mapping: { status: 'exact-code', issue: common, issueAsOf: date,
    issuer: { corpCode: evidence.corpCode } }, years: [] }
  const aggregate = calculateFundamentals({ financials, market: result, evaluationDate: date })
  assert.equal(aggregate.market.issuer.value, '2000')
  assert.deepEqual(aggregate.market.issuer.provenance.filing, evidence.filing)
})

test('leaves coverage unverified for expiry, conflicting attestations, and incomplete observations', async () => {
  for (const entries of [[], [evidence, { ...evidence, issues: [preferred] }],
    [{ ...evidence, gdrTreatment: undefined }], [{ ...evidence, issues: [common, common] }],
    [{ ...evidence, validThrough: '2026-11-26' }],
    [{ ...evidence, filing: { receiptId: '20261128000001', publishedOn: '2026-11-28' } }]]) {
    const lookUp = createIssuerMarketReader(krx(), entries)
    assert.equal((await lookUp(common.symbol, date)).coverage.status, 'unverified')
  }
  for (const change of [
    () => null,
    trade => ({ ...trade, tradingDate: '2026-11-26' }),
    trade => ({ ...trade, listedShares: 61 }),
    trade => ({ ...trade, shareClass: '다른종류' }),
    trade => ({ ...trade, listedSharesVerified: false }),
  ]) {
    const lookUp = createIssuerMarketReader(krx(trade => trade.symbol === preferred.symbol ? change(trade) : trade), [evidence])
    assert.equal((await lookUp(common.symbol, date)).coverage.status, 'unverified')
  }
})

const second = { ...common, symbol: '000201', isin: 'KR0000000201' }
const independent = { ...common, symbol: '000301', isin: 'KR0000000301' }
const other = { ...evidence, corpCode: '00020000', issues: [second, preferred] }
const third = { ...evidence, corpCode: '00030000', issues: [independent] }

function marketReader(entries, tradingDate = date, listings = [common, preferred, second, independent]) {
  const issues = new Map(listings.map(issue => [issue.symbol, issue]))
  return createIssuerMarketReader({
    cachedIssue: async symbol => ({ ...issues.get(symbol), asOf: evidence.validFrom }),
    cachedMarketObservation: async issue => ({
      ...issue, tradingDate, listedSharesVerified: true, marketCap: 1_000, source: 'KRX OPEN API',
    }),
  }, entries)
}

async function evaluate(reader, issue, corpCode) {
  const market = await reader(issue.symbol, date)
  const account = (id, value, statement, basis) => ({
    id, current: { value, status: 'reported' }, quality: 'reported', statement, basis,
    currency: 'KRW', unit: 'currency-unit',
  })
  return calculateFundamentals({
    evaluationDate: date, market,
    financials: {
      mapping: { status: 'exact-code', issue, issueAsOf: date, issuer: { corpCode } },
      years: [{
        year: '2025', status: 'available', period: 'annual', reportCode: '11011', scope: 'CFS',
        fiscalEnd: '2025-12-31', receipt: { id: '20260328000001', filedAt: '2026-03-28' },
        source: 'synthetic-dart', collectedAt: '2026-11-26T00:00Z',
        incomePeriods: { IS: { current: { start: '2025-01-01', end: '2025-12-31' } } },
        accounts: [account('parentNetIncome', '20', 'IS', 'annual'),
          account('closingParentEquity', '100', 'BS', 'point-in-time')],
      }],
    },
  })
}

const valuations = result => ['per', 'pbr'].map(id => result.metrics.find(metric => metric.id === id))

test('keeps both issuers unverified for overlapping claims regardless of entry order', async () => {
  for (const contested of [
    preferred,
    common,
    { ...preferred, symbol: 102, isin: null },
    { ...preferred, symbol: ' 102 ', isin: 'KR0000000999', market: 'KOSDAQ' },
    { ...preferred, symbol: '000999', isin: ' kr0000000102 ', shareClass: '보통주' },
  ]) {
    const conflict = { ...other, issues: [second, contested], validFrom: '2026-11-27', validThrough: '2026-12-10' }
    for (const entries of [[evidence, conflict, third], [third, conflict, evidence]]) {
      const reader = marketReader(entries)
      for (const [issue, issuer] of [[common, evidence], [second, other]]) {
        assert.equal((await reader(issue.symbol, date)).coverage.status, 'unverified')
        const result = await evaluate(reader, issue, issuer.corpCode)
        assert.equal(result.market.issuer.value, null)
        assert.deepEqual(valuations(result).map(metric => [metric.value, metric.reason]), [
          [null, 'issuer-issue-set-unverified'], [null, 'issuer-issue-set-unverified'],
        ])
      }
      const result = await evaluate(reader, independent, third.corpCode)
      assert.equal(result.market.issuer.value, '1000')
      assert.deepEqual(valuations(result).map(metric => metric.value), ['50', '10'])
    }
  }
})

test('accepts non-overlapping historical claims and verifies a common-only issuer', async () => {
  const historical = { ...other, validThrough: '2026-11-26' }
  const current = { ...evidence, validFrom: '2026-11-27' }
  const previousDate = historical.validThrough
  const previous = await marketReader([current, historical], previousDate)(preferred.symbol, previousDate)
  assert.equal(previous.coverage.status, 'verified')
  assert.equal(previous.coverage.corpCode, historical.corpCode)
  const reader = marketReader([historical, current])
  assert.equal((await reader(preferred.symbol, date)).coverage.corpCode, evidence.corpCode)
  const result = await evaluate(reader, common, evidence.corpCode)
  assert.equal(result.market.issuer.value, '2000')
  assert.deepEqual(valuations(result).map(metric => metric.value), ['100', '20'])

  const commonOnly = marketReader([{ ...evidence, issues: [common], gdrTreatment: 'none-issued' }])
  assert.equal((await commonOnly(common.symbol, date)).coverage.status, 'verified')
  assert.equal((await evaluate(commonOnly, common, evidence.corpCode)).market.issuer.value, '1000')
})

test('rejects duplicate domestic identities and separately listed depositary receipts', async () => {
  for (const issues of [
    [common, { ...preferred, symbol: common.symbol }],
    [common, { ...preferred, isin: common.isin }],
    [common, { ...preferred, shareClass: 'GDR' }],
    [common, { ...preferred, shareClass: '주식예탁증권' }],
    [common, { ...preferred, isin: 'US0000000102' }],
  ]) {
    const reader = marketReader([{ ...evidence, issues }])
    assert.equal((await reader(common.symbol, date)).coverage.status, 'unverified')
    const result = await evaluate(reader, common, evidence.corpCode)
    assert.deepEqual(valuations(result).map(metric => metric.value), [null, null])
  }
})

test('preserves unavailable PER and PBR for missing or invalid evidence', async () => {
  for (const entries of [[], [{ ...evidence, corpCode: '10000' }],
    [{ ...evidence, filing: { ...evidence.filing, receiptId: 20261101000001 } }],
    [{ ...evidence, issues: [common, { ...preferred, listedShares: 999 }] }],
  ]) {
    const result = await evaluate(marketReader(entries), common, evidence.corpCode)
    assert.equal(result.market.issuer.coverage, 'unverified')
    assert.deepEqual(valuations(result).map(metric => [metric.value, metric.reason]), [
      [null, 'issuer-issue-set-unverified'], [null, 'issuer-issue-set-unverified'],
    ])
  }
})

test('rejects overlapping same-issuer attestations with an empty or unavailable issue list', async () => {
  for (const issues of [[], undefined]) {
    const empty = { ...evidence, issues }
    for (const entries of [[evidence, empty, third], [third, empty, evidence]]) {
      const reader = marketReader(entries)
      const result = await evaluate(reader, common, evidence.corpCode)
      assert.equal(result.market.issuer.coverage, 'unverified')
      assert.deepEqual(valuations(result).map(metric => metric.value), [null, null])
      assert.equal((await evaluate(reader, independent, third.corpCode)).market.issuer.value, '1000')
    }
  }
})

test('includes domestic preferred subclasses verified by the KRX catalog', async () => {
  for (const shareClass of ['구형우선주', '신형우선주', '종류주권']) {
    const preferredSubclass = { ...preferred, shareClass }
    const reader = marketReader([{ ...evidence, issues: [common, preferredSubclass] }],
      date, [common, preferredSubclass])
    const result = await evaluate(reader, common, evidence.corpCode)
    assert.equal(result.market.issuer.value, '2000')
    assert.deepEqual(valuations(result).map(metric => metric.value), ['100', '20'])
  }
})

test('treats dated overlapping ownership claims with invalid filing metadata as conflicts', async () => {
  for (const filing of [undefined, { ...other.filing, receiptId: 20261101000001 }]) {
    const incomplete = { ...other, filing }
    for (const entries of [[evidence, incomplete, third], [third, incomplete, evidence]]) {
      const reader = marketReader(entries)
      const result = await evaluate(reader, common, evidence.corpCode)
      assert.equal(result.market.issuer.coverage, 'unverified')
      assert.deepEqual(valuations(result).map(metric => metric.value), [null, null])
      assert.equal((await evaluate(reader, independent, third.corpCode)).market.issuer.value, '1000')
    }
  }
})

test('does not report verified public coverage when the registry issuer differs from DART', async () => {
  const reader = marketReader([evidence])
  assert.equal((await reader(common.symbol, date)).coverage.status, 'verified')
  const result = await evaluate(reader, common, other.corpCode)
  assert.equal(result.market.issuer.coverage, 'unverified')
  assert.equal(result.market.issuer.value, null)
  assert.deepEqual(valuations(result).map(metric => [metric.value, metric.reason]), [
    [null, 'issuer-issue-set-unverified'], [null, 'issuer-issue-set-unverified'],
  ])
})

test('rejects malformed registry identifiers without breaking unrelated issuers', async () => {
  for (const key of ['symbol', 'isin']) {
    const malformed = { ...other, issues: [second, { ...preferred, [key]: { toString: null } }] }
    const reader = marketReader([malformed, third])
    assert.equal((await reader(second.symbol, date)).coverage.status, 'unverified')
    assert.equal((await evaluate(reader, independent, third.corpCode)).market.issuer.value, '1000')
  }
})

test('uses retained date-matched KRX snapshots when the latest cache has advanced', async t => {
  const root = await mkdtemp(join(tmpdir(), 'issuer-history-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const nextDate = '2026-11-30'
  const list = [common, preferred].map(issue => ({ ...issue, name: 'Fixture ' + issue.symbol, listedOn: '2025-01-01' }))
  const current = { date: nextDate, rows: [{ ...list[0], isin: 'KR0000000999' }] }
  const historical = { date, rows: list }
  const historicalTrades = list.map((issue, index) => ({
    ...issue, tradingDate: date, marketCap: 1_000, price: index ? null : 10, volume: index ? 0 : 5,
  }))
  const write = (file, data) => writeFile(join(root, file), JSON.stringify(data))
  await write('sto-stk_isu_base_info.json', { version: 1, history: [], data: current, previousData: historical })
  const latestTrade = { date: nextDate, rows: [{ ...historicalTrades[0], tradingDate: nextDate }] }
  await write('sto-stk_bydd_trd.json', { version: 1, history: [], data: latestTrade,
    previousData: { date, rows: historicalTrades } })
  function newProvider() {
    return createKrxProvider({ root, fetchImpl: () => assert.fail('must use only the retained cache') })
  }
  const verify = async () => {
    const krx = newProvider()
    assert.equal((await krx.cachedIssue(common.symbol)).isin, current.rows[0].isin)
    const reader = createIssuerMarketReader(krx, [evidence])
    const value = await evaluate(reader, common, evidence.corpCode)
    assert.equal(value.market.issuer.value, '2000')
    assert.deepEqual(valuations(value).map(metric => metric.value), ['100', '20'])
    const stale = await reader(common.symbol, '2026-11-28')
    assert.equal(stale.coverage.status, 'unverified')
    assert.equal(stale.issues[0].tradingDate, date)
  }
  await verify()

  const earlierCatalog = { ...historical, date: '2026-11-26' }
  for (const conflictingListing of [
    current.rows[0],
    { ...list[0], shareClass: '우선주' },
    { ...list[0], listedOn: date },
  ]) {
    await write('sto-stk_isu_base_info.json', { version: 1, history: [],
      data: { ...current, rows: [conflictingListing] }, previousData: earlierCatalog })
    const ambiguous = createIssuerMarketReader(newProvider(), [evidence])
    const rejected = await evaluate(ambiguous, common, evidence.corpCode)
    assert.equal(rejected.market.issuer.coverage, 'unverified')
    assert.deepEqual(valuations(rejected).map(metric => metric.value), [null, null])
  }

  const laterListing = { ...current, rows: [{ ...current.rows[0], listedOn: nextDate }] }
  await write('sto-stk_isu_base_info.json', { version: 1, history: [], data: laterListing, previousData: earlierCatalog })
  await verify()

  await write('sto-stk_isu_base_info.json', { version: 1, history: [], data: current, previousData: historical })
  await write('sto-stk_bydd_trd.json', { version: 1, history: [], data: latestTrade })
  await write('ohlcv-KOSPI-' + date + '.json', {
    date, rows: list.map(issue => [issue.symbol, 10, 10, 10, 10, 5]),
    tradeData: Object.fromEntries(list.map(issue => [issue.symbol, [50, 1_000, issue.listedShares]])),
  })
  const archived = createIssuerMarketReader(newProvider(), [evidence])
  assert.equal((await archived(common.symbol, date)).coverage.status, 'unverified')

  await write('sto-stk_isu_base_info.json', { version: 1, history: [], data: current })
  const noCatalog = createIssuerMarketReader(newProvider(), [evidence])
  assert.equal((await noCatalog(common.symbol, date)).coverage.status, 'unverified')
})

test('reports expired, unregistered, and conflicting registry states as distinct reasons', async () => {
  const reason = async entries => (await createIssuerMarketReader(krx(), entries)(common.symbol, date)).coverage.reason
  assert.equal(await reason([]), 'issuer-not-registered')
  assert.equal(await reason([{ ...evidence, validThrough: '2026-11-26' }]), 'issuer-validation-expired')
  assert.equal(await reason([{ ...evidence, gdrTreatment: undefined }]), 'issuer-evidence-incomplete')
  assert.equal(await reason([evidence, { ...evidence, corpCode: '00010001' }]), 'issuer-evidence-incomplete')
  const financials = { mapping: { status: 'exact-code', issue: common, issueAsOf: date, issuer: { corpCode: evidence.corpCode } }, years: [] }
  const expired = await createIssuerMarketReader(krx(), [{ ...evidence, validThrough: '2026-11-26' }])(common.symbol, date)
  const result = calculateFundamentals({ financials, market: expired, evaluationDate: date })
  assert.equal(result.market.issuer.coverageReason, 'issuer-validation-expired')
  assert.deepEqual(result.metrics.filter(metric => metric.coverageReason).map(metric => metric.id), ['per', 'pbr'])
})
