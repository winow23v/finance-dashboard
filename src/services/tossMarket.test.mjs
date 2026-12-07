import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTossIndices, parseTossRanking, rankingPath, rankingViews } from './tossMarket.ts'
import { compactShares } from './financialNumbers.ts'

test('gainer and loser rankings never request the unsupported realtime duration', () => {
  for (const view of rankingViews) assert.equal(view.type.startsWith('TOP_') && view.duration === 'realtime', false, view.type)
  assert.equal(rankingPath(rankingViews[0], 5), '/api/v1/toss/rankings?market=KR&type=TOP_GAINERS&duration=1d&count=5')
})

test('parsers keep missing names and times as null and reject empty index data', () => {
  const ranking = parseTossRanking({ rankedAt: null, rankings: [{ rank: 1, symbol: '005930', price: 70000, changePercent: 1.5 }, { rank: 2, symbol: 'bad' }] })
  assert.deepEqual(ranking.rankings.map(row => [row.symbol, row.name, row.tradingAmount]), [['005930', null, null]])
  assert.equal(parseTossIndices({ indicators: [{ symbol: 'KOSPI', value: 2500.1, observedAt: 'x' }] })[0].observedAt, null)
  assert.throws(() => parseTossIndices({ indicators: [{ symbol: 'KOSPI', value: null }] }))
})

test('share counts use Korean units', () => {
  assert.equal(compactShares(1_150_000), '115만주')
  assert.equal(compactShares(-1_150_000), '-115만주')
  assert.equal(compactShares(250_000_000), '2.5억주')
  assert.equal(compactShares(9_999), '9,999주')
})
