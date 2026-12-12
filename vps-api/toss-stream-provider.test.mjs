import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTossStream } from './toss-stream-provider.mjs'

function setup(overrides = {}) {
  let now = 1_000_000
  const timers = []
  const sockets = []
  class FakeSocket {
    constructor(url, options) { this.url = url; this.options = options; this.sent = []; sockets.push(this) }
    send(data) { this.sent.push(data) }
    close() { this.closed = true; this.onclose?.({ code: 1000 }) }
    open() { this.onopen() }
    frame(object) { this.onmessage({ data: typeof object === 'string' ? object : JSON.stringify(object) }) }
  }
  let tokens = 0
  const provider = { enabled: true, configured: true, status: null, setStreamStatus(value) { this.status = value },
    async accessToken() { return 'tok-' + (tokens + 1) }, async refreshToken() { tokens++; return 'tok-' + (tokens + 1) } }
  const stream = createTossStream({ provider, enabled: true, WebSocketImpl: FakeSocket, clock: () => now,
    setTimer: (fn, ms) => { const t = { fn, ms, at: now + ms }; timers.push(t); return t }, clearTimer: t => { if (t) t.dead = true }, random: () => 0.5, ...overrides })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const fire = predicate => { const t = timers.find(item => !item.dead && predicate(item)); assert.ok(t, 'timer'); t.dead = true; now = Math.max(now, t.at); t.fn() }
  return { stream, sockets, provider, flush, timers, fire, advance: ms => { now += ms } }
}

test('disabled stream never opens a socket', async () => {
  const { stream, sockets } = setup({ enabled: false })
  stream.watch('a', { focus: ['AAPL'] })
  assert.equal(sockets.length, 0); assert.equal(stream.status().phase, 'not-enabled')
})

test('connects with a bearer header, declares market topics only, merges viewers and never declares account channels', async () => {
  const { stream, sockets, flush } = setup()
  stream.watch('pc', { focus: ['005930'], watch: ['AAPL', '005930'] })
  stream.watch('phone', { focus: ['005930'], watch: ['AAPL', '0184E0', '00104K'] })
  await flush()
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].options.headers.Authorization, 'Bearer tok-1')
  sockets[0].open()
  const declared = JSON.parse(sockets[0].sent[0])
  const topics = declared.filter(item => item.type).flatMap(item => item.codes.map(code => `${item.type}:${code}`)).sort()
  assert.deepEqual(topics, ['orderbook:kr:005930', 'trade:kr:00104K', 'trade:kr:005930', 'trade:kr:0184E0', 'trade:us:AAPL'])
  assert.ok(!JSON.stringify(declared).includes('personal'))
})

test('caps topics at the official 100 per connection', async () => {
  const { stream, sockets, flush } = setup()
  const watch = Array.from({ length: 20 }, (_, i) => 'AB' + String.fromCharCode(65 + i))
  for (let v = 0; v < 8; v++) stream.watch('v' + v, { watch: watch.map(item => item + v) })
  await flush(); sockets[0].open()
  const count = JSON.parse(sockets[0].sent[0]).filter(item => item.type).reduce((total, item) => total + item.codes.length, 0)
  assert.ok(count <= 100)
})

test('keeps the newest trade, drops out-of-order frames, exposes age and never sums volume', async () => {
  const { stream, sockets, flush, advance } = setup()
  stream.watch('pc', { focus: ['AAPL'] }); await flush(); sockets[0].open()
  const trade = (price, ts) => sockets[0].frame({ type: 'message', topic: 'trade:us:AAPL', data: { price: String(price), volume: '8', timestamp: ts, currency: 'USD' } })
  trade(243, '2026-06-18T23:30:05.000+09:00'); trade(240, '2026-06-18T23:30:01.000+09:00')
  advance(4000)
  const [quote] = stream.read(['AAPL'])
  assert.equal(quote.trade.price, 243); assert.equal(quote.trade.volume, 8); assert.equal(quote.trade.currency, 'USD')
  assert.equal(quote.trade.ageMs, 4000); assert.equal(quote.live, true)
  assert.ok(!('cumulativeVolume' in quote.trade))
})

test('reconnects with exponential backoff, flags REST resync, and shows the last price as not live while down', async () => {
  const { stream, sockets, flush, fire } = setup()
  stream.watch('pc', { focus: ['AAPL'] }); await flush(); sockets[0].open()
  sockets[0].frame({ type: 'message', topic: 'trade:us:AAPL', data: { price: '1', volume: '1', timestamp: '2026-06-18T23:30:05.000+09:00', currency: 'USD' } })
  sockets[0].onclose({ code: 1006 })
  assert.equal(stream.status().phase, 'reconnecting')
  assert.equal(stream.read(['AAPL'])[0].live, false)
  assert.ok(stream.read(['AAPL'])[0].trade)          // last value kept but flagged not live, with its age
  fire(timer => timer.ms >= 500); await flush()
  assert.equal(sockets.length, 2); sockets[1].open()
  assert.equal(stream.status().resyncRequired, true); assert.equal(stream.status().phase, 'connected')
  stream.acknowledgeResync(); assert.equal(stream.status().resyncRequired, false)
})

test('auth-revoked triggers a token re-issue and a fast reconnect with the new token', async () => {
  const { stream, sockets, flush, fire } = setup()
  stream.watch('pc', { focus: ['AAPL'] }); await flush(); sockets[0].open()
  sockets[0].frame({ type: 'error', error: { code: 'auth-revoked', message: 'x' } })
  sockets[0].onclose({ code: 1008 }); await flush()
  assert.equal(stream.status().lastError, 'TOSS_WS_AUTH_REVOKED')
  fire(timer => timer.ms <= 300); await flush()
  assert.equal(sockets[1].options.headers.Authorization, 'Bearer tok-2')
})

test('rejected symbols are reported; the connection is released after every viewer lease expires', async () => {
  const { stream, sockets, flush, advance, fire } = setup()
  stream.watch('pc', { focus: ['NOPE'] }); await flush(); sockets[0].open()
  sockets[0].frame({ type: 'subscriptions', subscribed: [], rejected: [{ target: 'trade:us:NOPE', code: 'stock-not-found', message: 'm' }] })
  assert.equal(stream.status().rejected[0].code, 'stock-not-found')
  advance(25_000)
  fire(timer => timer.ms === 60_000)
  assert.equal(sockets[0].closed, true); assert.equal(stream.status().phase, 'idle')
  assert.ok(sockets[0].sent.every(item => item === 'PING' || item.startsWith('[')))
})

test('alphanumeric KR focus uses the same market key for orderbook, trade and reads', async () => {
  const { stream, sockets, flush } = setup()
  stream.watch('pc', { focus: ['0184e0'], watch: ['0184E0', 'ABCDEF'] })
  await flush()
  const [socket] = sockets
  socket.open()
  const topics = JSON.parse(socket.sent[0]).filter(item => item.type)
  assert.deepEqual(topics, [
    { type: 'trade:kr', codes: ['0184E0'] }, { type: 'orderbook:kr', codes: ['0184E0'] },
    { type: 'trade:us', codes: ['ABCDEF'] },
  ])
  const timestamp = '2026-12-10T15:29:00+09:00'
  socket.frame({ type: 'message', topic: 'trade:kr:0184E0', data: { price: '101', timestamp, currency: 'KRW' } })
  socket.frame({ type: 'message', topic: 'orderbook:kr:0184E0', data: { asks: [{ price: '102', volume: '5' }], timestamp } })
  const [quote] = stream.read(['0184e0'])
  assert.equal(quote.trade.price, 101)
  assert.equal(quote.trade.currency, 'KRW')
  assert.deepEqual(quote.orderbook.asks, [{ price: 102, volume: 5 }])
})
