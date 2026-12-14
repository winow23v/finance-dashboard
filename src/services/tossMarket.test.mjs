import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTossIndices, parseTossIntraday, parseTossRanking, rankingPath, rankingViews } from './tossMarket.ts'
import { compactShares } from './financialNumbers.ts'

test('gainer and loser rankings never request the unsupported realtime duration', () => {
  for (const view of rankingViews) assert.equal(view.type.startsWith('TOP_') && view.duration === 'realtime', false, view.type)
  assert.equal(rankingPath(rankingViews.find(view => view.key === 'gainers'), 5), '/api/v1/toss/rankings?market=KR&type=TOP_GAINERS&duration=1d&count=5')
})

test('parsers keep missing names and times as null and reject empty index data', () => {
  const ranking = parseTossRanking({ rankedAt: null, rankings: [{ rank: 1, symbol: '005930', price: 70000, changePercent: 1.5 }, { rank: 2, symbol: 'bad' }] })
  assert.deepEqual(ranking.rankings.map(row => [row.symbol, row.name, row.tradingAmount]), [['005930', null, null]])
  assert.equal(parseTossIndices({ indicators: [{ symbol: 'KOSPI', value: 2500.1, observedAt: 'x' }] }).indices[0].observedAt, null)
  assert.throws(() => parseTossIndices({ indicators: [{ symbol: 'KOSPI', value: null }] }))
})

test('share counts use Korean units', () => {
  assert.equal(compactShares(1_150_000), '115만주')
  assert.equal(compactShares(-1_150_000), '-115만주')
  assert.equal(compactShares(250_000_000), '2.5억주')
  assert.equal(compactShares(9_999), '9,999주')
})

test('index parser keeps a missing previous close as null, marks yields, and accepts only known session phases', () => {
  const { indices, session } = parseTossIndices({ session: { phase: 'regular', date: '2026-12-10' }, indicators: [
    { symbol: 'KOSPI', value: 5300, change: 39.12, changePercent: 0.74, previousClose: 5260.88, previousTradingDate: '2026-12-09', tradingDate: '2026-12-10' },
    { symbol: 'KOSDAQ', value: 730, change: null, changePercent: null },
    { symbol: 'KR_BOND_3Y', value: 2.83, change: -0.02, changePercent: null }, { symbol: 'XYZ', value: 1 }] })
  assert.deepEqual(indices.map(row => [row.symbol, row.change, row.unit]), [['KOSPI', 39.12, 'point'], ['KOSDAQ', null, 'point'], ['KR_BOND_3Y', -0.02, 'percent']])
  assert.equal(session.phase, 'regular')
  assert.equal(parseTossIndices({ session: { phase: 'lunch' }, indicators: [{ symbol: 'KOSPI', value: 1 }] }).session, null)
  assert.throws(() => parseTossIndices({ indicators: [{ symbol: 'KR_BOND_3Y', value: 2.8 }] }))  // bonds alone are not an index board
})

test('intraday parser drops malformed bars', () => {
  const day = parseTossIntraday({ symbol: 'KOSPI', tradingDate: '2026-12-10', bars: [{ time: '2026-12-10T00:00:00.000Z', close: 1 }, { time: 'x', close: 2 }, { time: '2026-12-10T00:01:00.000Z', close: null }] })
  assert.equal(day.bars.length, 1)
  assert.throws(() => parseTossIntraday({ symbol: 'KR_BOND_3Y', bars: [] }))
})

test('a confirmed KRX close of the same day wins over the Toss value; only a newer session replaces it', async () => {
  const { tossIndexFor } = await import('./tossMarket.ts')
  const data = { session: { phase: 'closed' }, indices: [{ symbol: 'KOSPI', value: 5064.9, changePercent: -5.35, tradingDate: '2026-12-11' }] }
  assert.equal(tossIndexFor(data, 'kospi', '2026-12-11'), null)
  assert.equal(tossIndexFor(data, 'kospi', '2026-12-10').price, 5064.9)
  assert.equal(tossIndexFor(data, 'kosdaq', '2026-12-10'), null)
})
