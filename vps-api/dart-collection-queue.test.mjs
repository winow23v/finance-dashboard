import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCollectionQueue, createPersistentBudget } from './dart-collection-queue-provider.mjs'

const memoryStore = () => { let value = null; return { load: async () => value && JSON.parse(value), save: async next => { value = JSON.stringify(next) } } }
const fixture = (collect, extra = {}) => {
  let now = 1_000_000
  const queue = createCollectionQueue({ collect, store: extra.store ?? memoryStore(), clock: () => now, setTimer: () => ({ unref() {} }), clearTimer() {}, minGapMs: 0, ...extra })
  return { queue, advance: ms => { now += ms } }
}

test('collects one symbol at a time in priority order and de-duplicates', async () => {
  const order = []
  const { queue } = fixture(async symbol => { order.push(symbol); return { progress: { status: 'complete' } } })
  await queue.start()
  queue.enqueue('000003', 'other'); queue.enqueue('000002', 'index'); queue.enqueue('000001', 'viewed')
  assert.deepEqual(queue.enqueue('000003', 'watchlist'), { accepted: true, deduplicated: true, state: 'queued' })
  for (let i = 0; i < 3; i++) await queue.tick()
  assert.deepEqual(order, ['000003', '000001', '000002'])
  assert.equal(queue.enqueue('000001', 'viewed').reason, 'fresh')
  assert.equal(queue.enqueue('bad', 'viewed').accepted, false)
})

test('failures back off, budget exhaustion pauses without consuming attempts, unmapped issuers are not retried soon', async () => {
  const codes = ['DART_UPSTREAM_TRANSIENT', 'DART_FINANCIAL_BUDGET_EXHAUSTED']
  const { queue, advance } = fixture(async () => { throw Object.assign(new Error('x'), { code: codes.shift() ?? 'DART_UPSTREAM_TRANSIENT' }) })
  await queue.start()
  queue.enqueue('000001', 'viewed')
  await queue.tick()
  assert.equal(queue.status().counts.queued, 1)
  assert.equal(queue.status().next.length, 0, 'not eligible before backoff')
  advance(61_000); await queue.tick()
  assert.ok(queue.status().pausedUntil, 'budget error pauses the queue')
  assert.equal(queue.status().failed.length, 0)
  const unmapped = fixture(async () => ({ progress: { status: 'identity-only' } }))
  await unmapped.queue.start(); unmapped.queue.enqueue('000009', 'other'); await unmapped.queue.tick()
  assert.equal(unmapped.queue.enqueue('000009', 'viewed').reason, 'fresh')
})

test('a symbol fails permanently after the attempt limit', async () => {
  const { queue, advance } = fixture(async () => { throw Object.assign(new Error('x'), { code: 'DART_PROVIDER_ERROR' }) }, { maxAttempts: 2 })
  await queue.start(); queue.enqueue('000001')
  await queue.tick(); advance(61_000); await queue.tick()
  assert.deepEqual(queue.status().failed, [{ symbol: '000001', code: 'DART_PROVIDER_ERROR' }])
})

test('state is restored after a restart and running items return to the queue', async () => {
  const store = memoryStore()
  const first = fixture(() => new Promise(() => {}), { store })
  await first.queue.start(); first.queue.enqueue('000001', 'watchlist'); void first.queue.tick()
  await new Promise(resolve => setImmediate(resolve)); await first.queue.stop()
  const second = fixture(async () => ({ progress: { status: 'complete' } }), { store })
  await second.queue.start()
  assert.equal(second.queue.status().counts.queued, 1)
  await second.queue.tick()
  assert.equal(second.queue.status().counts.done, 1)
})

test('the persistent budget caps requests per window and survives a restart', async () => {
  const store = memoryStore(); let now = 1_000_000
  const budget = createPersistentBudget({ limit: 3, store, clock: () => now })
  assert.deepEqual([budget.take(), budget.take(), budget.take(), budget.take()], [true, true, true, false])
  await budget.flush()
  const again = createPersistentBudget({ limit: 3, store, clock: () => now }); await again.restore()
  assert.equal(again.take(), false)
  now += 86_400_000; assert.equal(again.take(), true)
})
