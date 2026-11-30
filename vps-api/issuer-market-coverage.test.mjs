import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateFundamentals } from './fundamental-ratios-provider.mjs'
import { createIssuerMarketReader } from './issuer-market-coverage.mjs'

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
