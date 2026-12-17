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

test('index labels: KRX confirmed or previous close; Toss is a close reference only after that session ended', async () => {
  const { krxIndexNote, tossIndexNote } = await import('./tossMarket.ts')
  assert.equal(krxIndexNote('2026-12-15', '2026-12-15'), 'KRX 12-15 확정')
  assert.equal(krxIndexNote('2026-12-14', '2026-12-15'), 'KRX 12-14 이전 종가')
  const session = { phase: 'closed', date: '2026-12-15', regularStart: '2026-12-15T00:00:00.000Z', regularEnd: '2026-12-15T06:30:00.000Z', nextBusinessDay: null }
  const reading = { tradingDate: '2026-12-15', observedAt: '2026-12-15T06:31:00.000Z' }
  assert.equal(tossIndexNote(reading, session), '토스 12-15 마감 참고')
  assert.equal(tossIndexNote(reading, { ...session, phase: 'after' }), '토스 12-15 마감 참고')
  assert.equal(tossIndexNote({ ...reading, observedAt: '2026-12-15T05:10:00.000Z' }, session), '토스 최근 시세 · 12-15 14:10')
  const soon = Date.parse(reading.observedAt) + 30_000, late = soon + 3_600_000
  assert.equal(tossIndexNote(reading, { ...session, phase: 'regular' }, undefined, soon), '토스 장중 · 15:31')
  assert.equal(tossIndexNote(reading, { ...session, phase: 'regular' }, { today: '2026-12-15' }, soon), '토스 장중 15:31')
  assert.equal(tossIndexNote(reading, { ...session, phase: 'regular' }, undefined, late), '토스 최근 시세 · 12-15 15:31')
  assert.equal(tossIndexNote(reading, { ...session, date: '2026-12-16' }), '토스 최근 시세 · 12-15 15:31')
  assert.equal(tossIndexNote(reading, { ...session, phase: 'regular' }, { today: '2026-12-15' }, late), '토스 최근 15:31')
  assert.equal(tossIndexNote(reading, null, { today: '2026-12-16' }), '토스 최근 12-15')
  assert.equal(tossIndexNote(reading, null), '토스 최근 시세 · 12-15 15:31')
  assert.equal(tossIndexNote({ tradingDate: '2026-12-15', observedAt: null }, session), '토스 최근 시세 · 12-15 (관측 시각 미제공)')
})

test('during a running session the earlier KRX close is the previous close, and a missing live reading says why', async () => {
  const { krxIndexNote, tossIndexGap } = await import('./tossMarket.ts')
  assert.equal(krxIndexNote('2026-12-15', '2026-12-15', '2026-12-16'), 'KRX 12-15 이전 종가')
  assert.equal(krxIndexNote('2026-12-16', '2026-12-16', null), 'KRX 12-16 확정')
  const row = { symbol: 'KOSPI', value: 5000, tradingDate: null }
  assert.equal(tossIndexGap(undefined, 'kospi'), null)
  assert.equal(tossIndexGap({ data: null, failed: true }, 'kospi'), '실시간 조회 실패')
  assert.equal(tossIndexGap({ data: { indices: [row] }, failed: false }, 'kospi'), '실시간 관측 시각 미제공')
  assert.equal(tossIndexGap({ data: { indices: [row] }, failed: false }, 'kosdaq'), '실시간 지수 미제공')
})

test('ticker tiles get a state short enough not to be cut off', async () => {
  const { tossIndexShort } = await import('./tossMarket.ts')
  const reading = { tradingDate: '2026-12-17', observedAt: '2026-12-17T06:31:00.000Z' }
  const session = { date: '2026-12-17', phase: 'closed', regularEnd: '2026-12-17T06:30:00.000Z' }
  const soon = Date.parse('2026-12-17T06:33:00.000Z')
  assert.equal(tossIndexShort(reading, session, '2026-12-17', soon), '12-17 마감')
  assert.equal(tossIndexShort(reading, { ...session, phase: 'regular' }, '2026-12-17', soon), '장중')
  assert.equal(tossIndexShort(reading, null, '2026-12-17', soon), '15:31')
  assert.equal(tossIndexShort(reading, null, '2026-12-18', soon), '12-17 최근')
  assert.equal(tossIndexShort({ ...reading, observedAt: null }, null, '2026-12-17', soon), '12-17 최근')
})
