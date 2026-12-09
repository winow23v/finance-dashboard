import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildIssuerCandidates, parseCorpCodeXml } from './issuer-candidates.mjs'

const xml = '<result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list>' +
  '<list><corp_code>00000001</corp_code><corp_name>비상장</corp_name><stock_code> </stock_code></list>' +
  '<list><corp_code>00000002</corp_code><corp_name>중복</corp_name><stock_code>111111</stock_code></list>' +
  '<list><corp_code>00000003</corp_code><corp_name>중복2</corp_name><stock_code>111111</stock_code></list></result>'
const krxIssues = [
  { market: 'KOSPI', symbol: '005930', isin: 'KR7005930003', shareClass: '보통주', listedShares: 5919637922, name: '삼성전자' },
  { market: 'KOSPI', symbol: '005935', isin: 'KR7005935001', shareClass: '우선주', listedShares: 822886700, name: '삼성전자우' },
  { market: 'KOSPI', symbol: '111111', isin: 'KR7111111001', shareClass: '보통주', listedShares: 10, name: '중복' },
  { market: 'KOSDAQ', symbol: '222222', isin: 'KR7222222001', shareClass: '보통주', listedShares: 10, name: '미등록' },
  { market: 'KOSDAQ', symbol: '333333', isin: 'KR7999999001', shareClass: '보통주', listedShares: 10, name: '불일치' },
  { market: 'KOSPI', symbol: '444444', isin: 'KR7444444001', shareClass: '우선주', listedShares: 10, name: '고아우' },
]

test('parses only listed companies from corpCode.xml', () => {
  assert.deepEqual(parseCorpCodeXml(xml).map(company => company.ticker), ['005930', '111111', '111111'])
})

test('links exact stock codes, keeps preferred shares as manual candidates, and records conflicts', () => {
  const result = buildIssuerCandidates({ krxIssues, dartCompanies: parseCorpCodeXml(xml), generatedAt: '2026-12-07T00:00:00Z' })
  assert.equal(result.schemaVersion, 'candidate-1')
  assert.equal(result.issuers.length, 1)
  const [samsung] = result.issuers
  assert.equal(samsung.corpCode, '00126380')
  assert.deepEqual(samsung.preferredCandidates.map(issue => issue.symbol), ['005935'])
  assert.ok(samsung.needsManual.some(item => item.startsWith('filing')) && samsung.needsManual.includes('preferred-link-by-name 확인'))
  assert.deepEqual(result.unmapped.map(item => item.symbol), ['222222'])
  assert.deepEqual(result.conflicts.map(item => [item.symbol, item.reason[0]]), [['333333', 'isin-symbol-mismatch'], ['111111', 'ambiguous-corp-code']])
  assert.deepEqual(result.manualOnly.map(item => item.symbol), ['444444'])
})
