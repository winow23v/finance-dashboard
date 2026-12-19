import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, api, autoMessage, AutoTradeError, parseAccount, summaryOf
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  api = await server.ssrLoadModule('/src/services/autotradeApi.ts');
  ({ autoMessage, AutoTradeError, parseAccount, summaryOf } = api)
})
after(() => server.close())

const account = (extra = {}) => ({ id: 'a', name: 'n', market: 'US', mode: 'dry_run', status: 'paused', strategies: ['uptrend'], symbols: null, initialCash: 10_000, cash: 10_000,
  maxPerSymbol: 5000, maxPositions: 3, stopLossPercent: null, takeProfitPercent: 10, maxHoldDays: null, exitOnRelease: true, entryMode: 'new', stopReason: null, lastRun: null,
  positions: [], orders: [], valuations: [], ...extra })

test('an account is read as the server stored it, and a malformed one is refused', () => {
  const parsed = parseAccount(account())
  assert.equal(parsed.currency, 'USD')
  assert.equal(parsed.takeProfitPercent, 10)
  assert.equal(parsed.stopLossPercent, null)
  assert.throws(() => parseAccount(account({ mode: 'live' })))
  assert.throws(() => parseAccount(account({ cash: '10' })))
  assert.throws(() => parseAccount({ ...account(), orders: [{ id: 'x' }] }))
})

test('the total is the stored valuation only while it still matches the cash, otherwise the cost basis (and says so)', () => {
  const base = parseAccount(account({ cash: 4000, positions: [{ symbol: 'A', quantity: 10, avgPrice: 600, cost: 6000, entryDate: '2026-12-10' }] }))
  assert.deepEqual([summaryOf(base).total, summaryOf(base).basis], [10_000, '취득가'])
  const valued = parseAccount(account({ cash: 4000, positions: [{ symbol: 'A', quantity: 10, avgPrice: 600, cost: 6000, entryDate: '2026-12-10' }],
    valuations: [{ day: '2026-12-16', cash: 4000, positionsValue: 7000, equity: 11_000 }] }))
  assert.equal(summaryOf(valued).total, 11_000)
  assert.equal(summaryOf(valued).basis, '2026-12-16 종가')
  assert.equal(Math.round(summaryOf(valued).returnPercent), 10)
  const moved = parseAccount(account({ cash: 3000, valuations: [{ day: '2026-12-16', cash: 4000, positionsValue: 0, equity: 4000 }] }))
  assert.equal(summaryOf(moved).basis, '취득가')
})

test('refusals read as plain Korean sentences, an unknown one as a generic retry', () => {
  assert.match(autoMessage(new AutoTradeError('AUTOTRADE_DISABLED')), /AUTOTRADE_ENABLED/)
  assert.match(autoMessage(new AutoTradeError('SOMETHING_NEW')), /다시 시도/)
  assert.match(autoMessage(new Error('x')), /다시 시도/)
})

test('each market says its own state, and an unknown result is never shown as normal', () => {
  const run = extra => ({ at: '2026-12-19T01:00:00Z', date: '2026-12-18', status: 'ok', filled: 0, held: 0, notes: [], declined: [], ...extra })
  const view = (lastRun, extra = {}, enabled = true) => ({ enabled, accounts: [parseAccount(account({ market: 'KR', status: 'running', lastRun, ...extra }))] })
  const result = (...args) => api.marketStatus(view(...args), 'KR').result
  assert.equal(api.marketStatus(view(run()), 'US').account, '미등록')
  assert.equal(api.marketStatus(view(run(), {}, false), 'KR').account, '서버 비활성화')
  assert.equal(result(null), '점검 기록 없음')
  assert.equal(result(run()), '판단 내역 확인 불가')
  assert.equal(result(run({ examined: 0, judged: 0 })), '신규 판단 대상 없음')
  assert.equal(result(run({ examined: 60, judged: 60 })), '매매 신호 없음')
  assert.equal(result(run({ status: 'data-delayed' })), '데이터 수집 대기')
  assert.equal(result(run({ status: 'failed' })), '실행 오류')
  assert.equal(result(run({ filled: 2 })), '체결 완료 2건')
  const planned = { orders: [{ id: 'p', side: 'buy', status: 'planned', signal_date: '2026-12-17', signal_close: 1 }] }
  assert.equal(result(run(), planned), '주문 대기 1건 · 다음 거래일 시가 체결')
  assert.equal(result(run({ status: 'failed' }), planned), '실행 오류 · 주문 대기 1건')
  assert.equal(result(run({ status: 'data-delayed' }), planned), '데이터 수집 대기 · 주문 대기 1건')
  assert.equal(result(run({ notes: ['FILL_DATA_UNAVAILABLE'] }), planned), '체결 자료 확인 대기 · 주문 대기 1건')
  assert.equal(result(run({ judged: 5, notes: ['OPEN_ALREADY_PASSED'] })), '신호 있음 · 시가가 지나 주문 안 함')
  assert.equal(result(run({ judged: 5 }), { orders: [{ id: 'o', side: 'buy', status: 'simulated', signal_date: '2026-12-18', signal_close: 1 }] }), '신호 분석 완료 · 신호 기록 1건')
})
