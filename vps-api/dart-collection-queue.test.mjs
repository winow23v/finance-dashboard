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

test('background fill enqueues the largest common stocks first (KRX market cap), skipping preferred shares', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createDartProvider } = await import('./dart-provider.mjs')
  const root = await mkdtemp(join(tmpdir(), 'dart-fill-'))
  let dart
  t.after(async () => { await dart?.collectionQueue?.stop(); await new Promise(resolve => setTimeout(resolve, 50)); await rm(root, { recursive: true, force: true, maxRetries: 3 }) })
  const issues = [
    { symbol: '900001', shareClass: '보통주', marketCap: 10e9 },        // small cap listed first
    { symbol: '900002', shareClass: '보통주', marketCap: null },
    { symbol: '900003', shareClass: '보통주', marketCap: 400e12 },
    { symbol: '900004', shareClass: '우선주', marketCap: 900e12 },      // never filled
    { symbol: '900005', shareClass: '보통주', marketCap: 50e12 },
  ]
  dart = createDartProvider({ key: 'test-key', financialRoot: root, autoFillPerDay: 2, clock: () => Date.parse('2026-12-10T03:00:00Z'),
    issueFor: async () => null, listIssues: async () => issues,
    fetchImpl: async () => new Response(JSON.stringify({ status: '013', message: 'no data' }), { headers: { 'content-type': 'application/json' } }) })
  await dart.checkFilings()
  const queue = dart.collectionQueue
  assert.deepEqual(issues.map(issue => queue.has(issue.symbol)), [false, false, true, false, true])
})

test('fill target can be limited to the N largest common stocks', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createDartProvider } = await import('./dart-provider.mjs')
  const root = await mkdtemp(join(tmpdir(), 'dart-fill-top-'))
  let dart
  t.after(async () => { await dart?.collectionQueue?.stop(); await new Promise(resolve => setTimeout(resolve, 50)); await rm(root, { recursive: true, force: true, maxRetries: 3 }) })
  const issues = [{ symbol: '910001', shareClass: '보통주', marketCap: 3 }, { symbol: '910002', shareClass: '보통주', marketCap: 2 },
    { symbol: '910003', shareClass: '우선주', marketCap: 9 }, { symbol: '910004', shareClass: '보통주', marketCap: 1 }]
  dart = createDartProvider({ key: 'test-key', financialRoot: root, autoFillPerDay: 10, autoFillTop: 2, clock: () => Date.parse('2026-12-10T03:00:00Z'),
    issueFor: async () => null, listIssues: async () => issues,
    fetchImpl: async () => new Response(JSON.stringify({ status: '013', message: 'no data' }), { headers: { 'content-type': 'application/json' } }) })
  await dart.checkFilings()
  assert.deepEqual(issues.map(issue => dart.collectionQueue.has(issue.symbol)), [true, true, false, false])
})
