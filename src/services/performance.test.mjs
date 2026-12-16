import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, perf
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  perf = await server.ssrLoadModule('/src/services/performance.ts')
})
after(() => server.close())

let n = 0
const tx = (side, date, quantity, price, extra = {}) => ({ id: 't' + ++n, market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side, date, quantity, price, fee: 0, currency: 'KRW', ...extra })
const us = (side, date, quantity, price, fxRate, extra = {}) => ({ id: 't' + ++n, market: 'US', exchange: 'XNAS', symbol: 'AAPL', name: 'Apple', side, date, quantity, price, fee: 0, currency: 'USD', ...(fxRate && { fxRate, fxDate: date, fxSource: 'x' }), ...extra })

test('realized results use the average cost with fees and tax, and the statistics follow from them', () => {
  const { closed, open } = perf.replayLedger([tx('buy', '2026-12-01', 10, 1000, { fee: 10 }), tx('sell', '2026-12-02', 4, 1200, { tax: 5 }), tx('sell', '2026-12-03', 6, 900)])
  assert.deepEqual(closed.map(trade => trade.pnl), [791, -606])
  assert.equal(open.length, 0)
  const stats = perf.tradeStats(closed, trade => trade.pnlKrw)
  assert.deepEqual([stats.count, stats.wins, stats.losses, stats.winRate, stats.averageWin, stats.averageLoss, stats.realized], [2, 1, 1, 50, 791, -606, 185])
  assert.equal(stats.payoffRatio, Math.round(791 / 606 * 1e8) / 1e8)
  assert.equal(stats.profitFactor, Math.round(791 / 606 * 1e8) / 1e8)
  assert.deepEqual([stats.best.pnl, stats.worst.pnl], [791, -606])
})

test('no losses (or no wins) leaves the ratios empty instead of infinite', () => {
  const { closed } = perf.replayLedger([tx('buy', '2026-12-01', 1, 100), tx('sell', '2026-12-02', 1, 150)])
  const stats = perf.tradeStats(closed, trade => trade.pnl)
  assert.deepEqual([stats.winRate, stats.profitFactor, stats.payoffRatio, stats.worst], [100, null, null, null])
  assert.equal(perf.tradeStats([], trade => trade.pnl).winRate, null)
})

test('stock and currency results add up exactly to the KRW result, realized and open together', () => {
  const ledger = [us('buy', '2026-12-01', 10, 100, 1300), us('sell', '2026-12-02', 5, 120, 1400)]
  const { closed, open } = perf.replayLedger(ledger)
  assert.deepEqual([closed[0].pnl, closed[0].pnlKrw, closed[0].stockKrw, closed[0].fxKrw], [100, 190_000, 130_000, 60_000])
  const split = perf.fxSplit(closed, open, { 'US:XNAS:AAPL': 130 }, 1500)
  assert.deepEqual([split.stockKrw, split.fxKrw, split.totalKrw, split.unknown], [325_000, 190_000, 515_000, 0])
  // the KRW result computed directly: realized 190,000 + open (130*5*1500 - 650,000)
  assert.equal(split.totalKrw, 190_000 + (130 * 5 * 1500 - 650_000))
})

test('a rate that was never recorded is never replaced by the current one', () => {
  const { closed, open } = perf.replayLedger([us('buy', '2026-12-01', 10, 100, null), us('sell', '2026-12-02', 5, 120, 1400)])
  assert.deepEqual([closed[0].pnl, closed[0].pnlKrw, closed[0].fxKrw], [100, null, null])
  const split = perf.fxSplit(closed, open, { 'US:XNAS:AAPL': 130 }, 1500)
  assert.deepEqual([split.positions, split.unknown, split.totalKrw], [0, 2, 0])
  const stats = perf.tradeStats(closed, trade => trade.pnlKrw)
  assert.deepEqual([stats.count, stats.excluded], [0, 1])
})

test('oversell, duplicates and invalid rows are refused and counted, never applied', () => {
  const first = tx('buy', '2026-12-01', 1, 100)
  const result = perf.replayLedger([first, first, tx('sell', '2026-12-02', 5, 100), tx('buy', 'bad', 1, 1)])
  assert.deepEqual([result.applied, result.refused.length, result.closed.length], [1, 3, 0])
})

test('a sell and a buy on the same day: the buy comes first, but the challenge order is kept as given', () => {
  const buy = tx('buy', '2026-12-02', 1, 100), sell = tx('sell', '2026-12-02', 1, 110)
  assert.equal(perf.replayLedger([sell, buy]).closed.length, 1)
  assert.equal(perf.replayLedger([sell, buy], true).closed.length, 0)
})

test('account result: realized + unrealized in KRW, the currency split agrees, top-ups are not profit', () => {
  const ledger = perf.replayLedger([tx('buy', '2026-12-01', 10, 1000), tx('sell', '2026-12-02', 4, 1200), us('buy', '2026-12-01', 10, 100, 1300), us('sell', '2026-12-02', 5, 120, 1400)])
  const prices = { 'KR:XKRX:005930': 1100, 'US:XNAS:AAPL': 130 }
  const result = perf.accountResult(ledger, prices, 1500, { kind: 'principal', amount: 10_000_000 })
  // KR: realized 800, open 6 shares cost 6000 value 6600 -> +600. US: realized 190,000, open +325,000.
  assert.deepEqual([result.realizedKrw, result.unrealizedKrw, result.totalKrw, result.gaps], [190_800, 325_600, 516_400, []])
  assert.equal(result.returnPercent, 5.164)
  const split = perf.fxSplit(ledger.closed, ledger.open, prices, 1500)
  assert.equal(split.totalKrw, 515_000)
  assert.equal(result.totalKrw, 515_000 + 800 + 600, 'stock + currency (USD) plus the KR result is the whole account result')
  const bought = perf.accountResult(ledger, prices, 1500, { kind: 'bought' })
  assert.equal(bought.baseKrw, 10 * 1000 + 1000 * 1300)
})

test('missing price, rate or history leaves the result empty with the reason, never a guess', () => {
  const ledger = perf.replayLedger([us('buy', '2026-12-01', 10, 100, 1300)])
  assert.equal(perf.accountResult(ledger, {}, 1500, { kind: 'bought' }).totalKrw, null)
  const noRate = perf.accountResult(ledger, { 'US:XNAS:AAPL': 100 }, null, { kind: 'bought' })
  assert.deepEqual([noRate.totalKrw, noRate.gaps.length], [null, 1])
  const unrecorded = perf.accountResult(perf.replayLedger([us('buy', '2026-12-01', 1, 100, null)]), { 'US:XNAS:AAPL': 100 }, 1500, { kind: 'bought' })
  assert.deepEqual([unrecorded.totalKrw, unrecorded.baseKrw], [null, null])
})

test('index return uses the last close on or before each date and says when the history does not cover the period', () => {
  const points = [['2026-11-30', 100], ['2026-12-01', 102], ['2026-12-04', 110], ['2026-12-10', 121]].map(([at, value]) => ({ at: at + 'T00:00:00Z', value }))
  assert.equal(perf.indexReturn(points, '2026-12-02', '2026-12-10').percent, 18.62745098)
  assert.equal(perf.indexReturn(points, '2026-12-02', '2026-12-10').from.date, '2026-12-01')
  assert.equal(perf.indexReturn(points, '2026-11-01', '2026-12-10').percent, null)
  assert.equal(perf.indexReturn([], '2026-12-02', '2026-12-10').percent, null)
  assert.equal(perf.indexReturn(points, '2026-12-10', '2026-12-10').percent, null, 'a zero-length period is not a comparison')
})

test('a finished challenge is compared up to its valuation day, never the settlement processing time', () => {
  const base = { endsAt: '2026-12-14T14:00:00Z', result: { positions: [{ tradingDate: '2026-12-15' }] }, settledAt: '2027-01-20T00:00:00Z' }
  assert.equal(perf.challengeValuationDay({ ...base, status: 'completed' }), '2026-12-15')
  assert.equal(perf.challengeValuationDay({ ...base, status: 'abandoned', abandonedAt: '2026-12-10T03:00:00Z', result: null }), '2026-12-10')
  assert.equal(perf.challengeValuationDay({ ...base, status: 'completed', result: null }), '2026-12-14')
})

test('index history: a failed request, a short history and a period outside the history are told apart', () => {
  const points = [{ at: '2026-12-01', value: 100 }, { at: '2026-12-10', value: 110 }]
  assert.equal(perf.indexReturn([], '2026-12-02', '2026-12-10').issue, 'insufficient')
  assert.equal(perf.indexReturn(points, '2026-11-01', '2026-12-10').issue, 'out-of-range')
  assert.equal(perf.indexReturn(points, '2026-12-10', '2026-12-10').issue, 'insufficient')
  assert.equal(perf.indexFailure({ status: 403 }).issue, 'restricted')
  assert.equal(perf.indexFailure({ status: 401 }).issue, 'restricted')
  assert.equal(perf.indexFailure({ status: 429 }).issue, 'rate-limited')
  assert.equal(perf.indexFailure({ status: 503 }).issue, 'error')
  assert.equal(perf.indexFailure(new Error('network')).issue, 'error')
})

test('KR benchmark: official closes win, today counts only when KRX has it, and providers are never spliced', async () => {
  const { krIndexReturn } = await import('./performance.ts')
  const points = rows => ({ points: rows.map(([at, value]) => ({ at, value })) })
  let tossReads = 0
  const toss = rows => async () => { tossReads++; return rows }
  const official = points([['2026-12-01', 100], ['2026-12-16', 110]])
  const today = await krIndexReturn(official, toss(points([['2026-12-01', 1], ['2026-12-16', 9]])), '2026-12-01', '2026-12-16', '2026-12-16')
  assert.deepEqual([today.percent, today.to.date, today.source, tossReads], [10, '2026-12-16', 'KRX 공식', 0])
  // KRX does not reach back to the start: the whole period comes from Toss, whose bar of today is left out.
  const short = points([['2026-12-10', 100], ['2026-12-16', 110]])
  const moved = await krIndexReturn(short, toss(points([['2026-12-01', 200], ['2026-12-15', 210], ['2026-12-16', 999]])), '2026-12-01', '2026-12-16', '2026-12-16')
  assert.deepEqual([moved.from.close, moved.to.date, moved.source], [200, '2026-12-15', '토스 일봉'])
  // Official history that stopped updating is used only when Toss cannot answer.
  const stale = points([['2026-11-02', 100], ['2026-11-20', 120]])
  assert.equal((await krIndexReturn(stale, toss({ error: new Error('down') }), '2026-11-02', '2026-12-16', '2026-12-16')).source, 'KRX 공식')
  assert.equal((await krIndexReturn({ error: { status: 403 } }, toss({ error: { status: 403 } }), '2026-12-01', '2026-12-16', '2026-12-16')).issue, 'restricted')
  assert.equal((await krIndexReturn(points([]), toss({ error: new Error('down') }), '2026-12-01', '2026-12-16', '2026-12-16')).issue, 'error')
})
