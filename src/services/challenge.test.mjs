import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

let server, challenge, api, transport, respond
const raw = (extra = {}) => ({ id: 'c1', weeks: 2, markets: 'KR_US', principal: 1_000_000, cash: 600_000, firstWeek: '2026-12-14', startedAt: '2026-12-15T01:00:00Z',
  endsAt: '2026-12-24T18:00:00Z', status: 'active', revision: 3, tradeCount: 1, serverTime: '2026-12-15T02:00:00Z', result: null,
  trades: [{ id: 't1', market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side: 'buy', quantity: 5, price: 70_000, currency: 'KRW', fee: 0, tax: 0,
    amountKrw: 350_000, fxRate: null, fxDate: null, fxSource: null, priceSource: 'Toss', priceObservedAt: '2026-12-15T01:59:58Z', executedAt: '2026-12-15T02:00:00Z', memo: null }], ...extra })
const view = (extra = {}) => ({ serverTime: '2026-12-15T02:00:00Z', amounts: [100000, 1000000], defaultAmount: 1_000_000, defaultWeeks: 2, offers: [],
  trading: { quotes: true }, remaining: null, current: null, history: [], ...extra })

before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  challenge = await server.ssrLoadModule('/src/services/challenge.ts')
  api = await server.ssrLoadModule('/src/services/challengeApi.ts')
  transport = await server.ssrLoadModule('/src/services/memberTransport.ts')
  globalThis.window = { dispatchEvent: () => true, localStorage: { setItem: () => assert.fail('a challenge is never written to the browser'), removeItem() {}, getItem: () => null } }
  globalThis.fetch = async (url, options) => respond(String(url), options)
})
after(() => server.close())
beforeEach(() => { transport.setMemberSession(undefined, undefined); transport.setMemberSession('a.b.c', 'user-1') })

test('parsing keeps the server\'s figures and refuses anything it cannot read', () => {
  const parsed = challenge.parseChallenge(raw())
  assert.equal(parsed.trades[0].date, '2026-12-15') // Korean day of the fill
  assert.equal(parsed.trades[0].currency, 'KRW')
  assert.equal(parsed.cash, 600_000)
  for (const bad of [null, {}, raw({ weeks: 3 }), raw({ status: 'pending' }), raw({ cash: '1' }), raw({ endsAt: 'soon' }), raw({ trades: [{ id: 'x' }] })]) {
    assert.throws(() => challenge.parseChallenge(bad), JSON.stringify(bad).slice(0, 30))
  }
})

test('totals need every price (and the rate for dollars); nothing is guessed', () => {
  const parsed = challenge.parseChallenge(raw())
  const priced = [{ quantity: 5, marketValue: 360_000, currency: 'KRW' }]
  assert.deepEqual(challenge.challengeFigures(parsed, priced, null), { stock: 360_000, total: 960_000, pnl: -40_000, returnPercent: -4 })
  assert.equal(challenge.challengeFigures(parsed, [{ quantity: 5, marketValue: null, currency: 'KRW' }], null).total, null)
  const dollars = [{ quantity: 1, marketValue: 100, currency: 'USD' }]
  assert.equal(challenge.challengeFigures(parsed, dollars, null).total, null)
  assert.equal(challenge.challengeFigures(parsed, dollars, 1400).stock, 140_000)
  assert.equal(challenge.challengeFigures(parsed, [], null).total, 600_000) // all cash
})

test('remaining time and Korean clock text', () => {
  const end = '2026-12-24T18:00:00Z'
  assert.equal(challenge.remainingText(end, Date.parse('2026-12-21T12:00:00Z')), '3일 6시간 남음')
  assert.equal(challenge.remainingText(end, Date.parse('2026-12-24T16:30:00Z')), '1시간 30분 남음')
  assert.equal(challenge.remainingText(end, Date.parse('2026-12-24T17:50:00Z')), '10분 남음')
  assert.equal(challenge.remainingText(end, Date.parse(end)), '종료')
  assert.equal(challenge.kstText(end), '2026-12-25 03:00')
})

test('realized profit is kept per currency and every refusal has its own wording (an old and a missing quote share the one wording the policy fixes)', () => {
  const parsed = challenge.parseChallenge(raw({ trades: [
    { ...raw().trades[0], id: 'a' }, { ...raw().trades[0], id: 'b', side: 'sell', quantity: 5, price: 80_000, executedAt: '2026-12-16T02:00:00Z', amountKrw: 400_000 }] }))
  assert.deepEqual(challenge.realizedByCurrency(parsed.trades), { KRW: 50_000, USD: 0 })
  const texts = new Set(['ALREADY_RUNNING', 'CALENDAR_UNAVAILABLE', 'MARKET_CLOSED', 'STALE_QUOTE', 'QUOTE_UNAVAILABLE', 'INSUFFICIENT_CASH', 'OVERSELL', 'CHALLENGE_ENDED',
    'CHALLENGE_ABANDONED', 'REVISION_CONFLICT'].map(code => challenge.challengeMessage(new challenge.ChallengeError(code))))
  assert.equal(texts.size, 9) // STALE_QUOTE and QUOTE_UNAVAILABLE read the same: in session, no valid quote
  assert.match(challenge.challengeMessage(new Error('x')), /확인하지 못했/)
})

test('a join or trade shows only after the server confirmed it; a finished challenge moves to the history; another member sees nothing', async () => {
  respond = (url, options) => {
    if (options.method === 'GET') return Response.json(view())
    return Response.json({ challenge: raw() })
  }
  await api.loadChallenge('user-1', true)
  assert.equal(api.challengeView().data.current, null)
  respond = () => Response.json({ code: 'ALREADY_RUNNING' }, { status: 409 })
  await assert.rejects(() => api.joinChallenge('user-1', 'r1', 2, 'KR_US', 1_000_000), error => error.code === 'ALREADY_RUNNING')
  assert.equal(api.challengeView().data.current, null)
  respond = (url, options) => options.method === 'GET' ? Response.json(view()) : Response.json({ challenge: raw() })
  await api.joinChallenge('user-1', 'r2', 2, 'KR_US', 1_000_000)
  assert.equal(api.challengeView().data.current.id, 'c1')
  // an older answer does not replace a newer state
  await api.tradeChallenge('user-1', api.challengeView().data.current, 'r3', { market: 'KR', exchange: 'XKRX', symbol: '005930', side: 'buy', quantity: 1 })
  respond = () => Response.json({ challenge: raw({ revision: 1 }) })
  await api.tradeChallenge('user-1', api.challengeView().data.current, 'r4', { market: 'KR', exchange: 'XKRX', symbol: '005930', side: 'buy', quantity: 1 })
  assert.equal(api.challengeView().data.current.revision, 3)
  respond = () => Response.json({ challenge: raw({ status: 'abandoned', revision: 4, abandonedAt: '2026-12-16T00:00:00Z' }) })
  await api.abandonChallenge('user-1', api.challengeView().data.current)
  assert.equal(api.challengeView().data.current, null)
  assert.equal(api.challengeView().data.history[0].status, 'abandoned')
  assert.equal(api.challengeView().data.history[0].trades.length, 0, 'the list holds summaries; trades come on request')
  transport.setMemberSession('x.y.z', 'user-2')
  assert.equal(api.challengeView().data, undefined)
})

test('a failed or unreadable answer is a failed read, never an empty challenge', async () => {
  for (const failure of [() => Response.json({ code: 'CHALLENGE_UNAVAILABLE' }, { status: 503 }), () => { throw new TypeError('offline') }, () => Response.json({ amounts: [] })]) {
    respond = failure
    await api.loadChallenge('user-1', true)
    assert.equal(api.challengeView().failed, true)
    assert.equal(api.challengeView().data, undefined)
  }
})

test('the challenge ledger is calculated in execution order, not buys-first within a day', async () => {
  const { buildHoldings } = await server.ssrLoadModule('/src/services/portfolio.ts')
  const { realizedByCurrency } = challenge
  const trade = (id, side, price) => ({ id, market: 'KR', exchange: 'XKRX', symbol: '005930', side, date: '2026-12-15', quantity: 1, price, fee: 0, currency: 'KRW' })
  const ledger = [trade('a', 'buy', 100), trade('b', 'sell', 200), trade('c', 'buy', 300)]
  const ordered = buildHoldings(ledger, true)
  assert.equal(ordered.holdings[0].averageCost, 300)
  assert.equal(ordered.holdings[0].realizedPnl, 100)
  assert.equal(realizedByCurrency(ledger).KRW, 100)
  // date-only ledgers (real and practice accounts) keep their rule
  assert.equal(buildHoldings(ledger).holdings[0].averageCost, 200)
  // a sell that comes first in execution order really is an oversell
  assert.equal(buildHoldings([trade('x', 'sell', 100), trade('y', 'buy', 90)], true).errors[0].reason, 'oversell')
})

test('the session line says what the server judged, never claims an open or a next opening it cannot place', () => {
  const at = Date.parse('2026-12-15T07:00:00Z') // 16:00 KST
  const open = { phase: 'after', known: true, closesAt: '2026-12-15T11:00:00Z', nextOpen: null }
  assert.match(challenge.sessionLine('KR', open, at), /국내 애프터마켓 거래 가능/)
  assert.match(challenge.sessionLine('US', { ...open, phase: 'pre' }, at), /미국 프리마켓 거래 가능/)
  // the window has ended since the read: no stale "tradable" claim
  assert.match(challenge.sessionLine('KR', open, Date.parse('2026-12-15T11:00:01Z')), /새로고침/)
  const shut = { phase: null, known: true, closesAt: null, nextOpen: '2026-12-15T23:00:00Z' }
  assert.match(challenge.sessionLine('KR', shut, at), /지금은 거래 불가 · 다음 거래 시작 .*\(KST\)/)
  assert.match(challenge.sessionLine('KR', { ...shut, nextOpen: null }, at), /공식 일정이 확인되면/)
  assert.match(challenge.sessionLine('KR', { ...shut, nextOpen: null, known: false }, at), /확정되지 않았습니다/)
  assert.match(challenge.sessionLine('KR', undefined, at), /확인하지 못했습니다/)
  // The progress view states the same judgment in two parts, and a next open on another day keeps its date.
  assert.deepEqual(challenge.sessionParts('KR', open, at).open, true)
  assert.equal(challenge.sessionParts('KR', shut, at).state, '거래 불가')
  assert.match(challenge.sessionParts('KR', shut, at).detail, /^다음 거래 시작 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(challenge.sessionParts('KR', open, Date.parse('2026-12-15T11:00:01Z')).open, false)
  assert.equal(challenge.sessionParts('KR', undefined, at).state, '확인 불가')
})

test('the read keeps the server sessions and drops anything it cannot read', async () => {
  const good = { KR: { phase: 'pre', known: true, closesAt: '2026-12-14T23:50:00Z', nextOpen: null }, US: { phase: null, known: true, closesAt: null, nextOpen: '2026-12-15T09:00:00Z' } }
  respond = async () => Response.json(view({ sessions: good }))
  await api.loadChallenge('user-1', true)
  assert.deepEqual(api.challengeView().data.sessions, good)
  respond = async () => Response.json(view({ sessions: { KR: { phase: 'x' }, US: null } }))
  await api.loadChallenge('user-1', true)
  assert.equal(api.challengeView().data.sessions, null)
  assert.equal(challenge.challengeMessage(new challenge.ChallengeError('MARKET_CLOSED')).includes('프리마켓·정규장·애프터마켓'), true)
  assert.equal(challenge.challengeMessage(new challenge.ChallengeError('STALE_QUOTE')), '현재 거래시간이지만 체결에 필요한 유효한 시세를 확인하지 못했습니다.')
})

test('tradeGate: one rule for the button and the submit', () => {
  const open = { phase: 'regular', known: true, closesAt: '2026-12-15T06:20:00Z', nextOpen: null }
  const shut = { phase: null, known: true, closesAt: null, nextOpen: '2026-12-16T00:00:00Z' }
  const base = { status: 'active', endsAt: '2026-12-24T18:00:00Z', markets: 'KR_US', now: Date.parse('2026-12-15T02:00:00Z'), trading: { quotes: true },
    sessions: { KR: open, US: shut }, stock: { market: 'KR' }, side: 'buy', quantity: '3', held: 0, saving: false }
  const gate = extra => challenge.tradeGate({ ...base, ...extra })
  assert.deepEqual([gate({}).ok, gate({}).label], [true, '시장가 매수'])
  assert.equal(gate({ side: 'sell', held: 3 }).label, '시장가 매도')
  assert.equal(gate({ saving: true }).label, '체결 중…')
  assert.equal(gate({ stock: null }).label, '종목 선택 필요')
  assert.equal(gate({ quantity: '' }).label, '수량 입력 필요')
  assert.equal(gate({ quantity: '1.5' }).ok, false)
  assert.equal(gate({ side: 'sell', held: 2 }).label, '매도 가능 수량 초과')
  assert.equal(gate({ stock: { market: 'US' } }).label, '거래시간 외')
  assert.equal(gate({ stock: { market: 'US' }, sessions: { KR: open, US: { ...shut, known: false, nextOpen: null } } }).label, '거래 일정 미확정')
  assert.equal(gate({ sessions: null }).label, '거래시간 확인 중')
  assert.equal(gate({ now: Date.parse('2026-12-15T06:21:00Z') }).label, '거래시간 외', 'a window that ended since the read is closed')
  assert.equal(gate({ markets: 'US' }).label, '선택하지 않은 시장')
  assert.equal(gate({ status: 'abandoned' }).label, '거래 종료')
  assert.equal(gate({ trading: { quotes: false, reason: 'not-permitted' } }).label, '거래 권한 없음')
  assert.equal(gate({ trading: { quotes: false } }).label, '시세 연결 안 됨')
})

test('past challenges: newest end first, for none, one and many; a given-up one ends when given up', () => {
  const item = (id, startedAt, endsAt, abandonedAt) => ({ id, startedAt, endsAt, abandonedAt })
  assert.deepEqual(challenge.pastChallenges([]), [])
  assert.deepEqual(challenge.pastChallenges([item('a', '2026-11-30T00:00:00Z', '2026-12-11T06:30:00Z')]).map(row => row.id), ['a'])
  const rows = [item('old', '2026-11-02T00:00:00Z', '2026-11-13T06:30:00Z'), item('given-up', '2026-12-01T00:00:00Z', '2026-12-28T06:30:00Z', '2026-12-03T01:00:00Z'),
    item('new', '2026-12-15T00:00:00Z', '2026-12-18T21:00:00Z')]
  assert.deepEqual(challenge.pastChallenges(rows).map(row => row.id), ['new', 'given-up', 'old'])
  assert.equal(rows[0].id, 'old') // the stored order is not changed
})

test('past challenge period and end labels', () => {
  assert.equal(challenge.periodText({ startedAt: '2026-12-15T00:00:00Z', endsAt: '2026-12-18T21:00:00Z' }), '2026.12.15 ~ 12.19')
  assert.equal(challenge.periodText({ startedAt: '2026-12-21T00:00:00Z', endsAt: '2027-01-15T06:30:00Z' }), '2026.12.21 ~ 2027.01.15')
  assert.equal(challenge.periodText({ startedAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-28T00:00:00Z', abandonedAt: '2026-12-03T01:00:00Z' }), '2026.12.01 ~ 12.03')
  assert.equal(challenge.statusLabels.completed, '종료')
  assert.equal(challenge.statusLabels.abandoned, '중도 종료')
})
