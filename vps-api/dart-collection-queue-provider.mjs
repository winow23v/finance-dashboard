import { randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

// Serial, persistent, prioritised queue for OPEN DART financial collection.
// - one collection at a time, minimum gap between collections
// - dedupe by symbol (the best priority wins), no re-collection inside the refresh window
// - failures back off exponentially; a spent budget pauses the whole queue instead of burning attempts
// - state survives restarts; existing cache files are never touched here
const dayMs = 86_400_000
export const priorities = { watchlist: 0, viewed: 1, index: 2, other: 3 }
const symbolPattern = /^[0-9A-Z]{6}$/

export function createJsonStore(filename, { fsOpen = open, fsRename = rename, fsUnlink = unlink, fsRead = readFile } = {}) {
  return {
    async load() {
      try { return JSON.parse(await fsRead(filename, 'utf8')) } catch { return null }
    },
    async save(value) {
      const temporary = `${filename}.${randomUUID()}.tmp`
      const file = await fsOpen(temporary, 'wx', 0o600)
      try {
        try { await file.writeFile(JSON.stringify(value)); await file.sync() } finally { await file.close() }
        await fsRename(temporary, filename)
      } catch (error) {
        await fsUnlink(temporary).catch(() => {})
        throw error
      }
    },
  }
}
export const storeIn = root => ({ queue: createJsonStore(join(root, '.queue-state.json')), budget: createJsonStore(join(root, '.request-budget.json')),
  filings: createJsonStore(join(root, '.filing-state.json')) })

// Project-internal request budget (NOT the provider's official limit). Persisted so a restart cannot reset it.
export function createPersistentBudget({ limit = 100, windowMs = dayMs, store, clock = Date.now, onError = () => {} }) {
  let stamps = [], kinds = [], observed = {}
  let ready = Promise.resolve()
  const prune = now => { while (stamps.length && now - stamps[0] >= windowMs) { stamps.shift(); kinds.shift() } }
  const save = () => { ready = ready.then(() => store?.save({ version: 1, stamps, kinds })).catch(onError) }
  return {
    async restore() {
      const saved = await store?.load()
      if (Array.isArray(saved?.stamps)) {
        const rows = saved.stamps.map((at, index) => [at, saved.kinds?.[index] ?? 'unlabelled'])
          .filter(([at]) => Number.isFinite(at) && at <= clock()).sort((a, b) => a[0] - b[0])
        stamps = rows.map(row => row[0]); kinds = rows.map(row => row[1])
      }
      prune(clock())
    },
    // Returns false when the window is full. The caller must not call the provider then.
    take(now = clock(), kind = 'statement') {
      prune(now)
      if (stamps.length >= limit) return false
      stamps.push(now); kinds.push(kind); save(); return true
    },
    // DART calls made outside this budget (interactive search, company catalog): counted since start, never blocked.
    observe(kind) { observed[kind] = (observed[kind] ?? 0) + 1 },
    status(now = clock()) {
      prune(now)
      const byKind = kinds.reduce((out, kind) => ({ ...out, [kind]: (out[kind] ?? 0) + 1 }), {})
      return { limit, used: stamps.length, remaining: limit - stamps.length, resetsAt: stamps.length ? new Date(stamps[0] + windowMs).toISOString() : null,
        byKind, outsideBudgetSinceStart: { ...observed } }
    },
    flush: () => ready,
  }
}

export function createCollectionQueue({ collect, store, budget, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  minGapMs = 3000, refreshMs = dayMs, maxAttempts = 5, backoffBaseMs = 60_000, backoffMaxMs = 6 * 3600_000, unmappedRetryMs = 7 * dayMs,
  budgetPauseMs = 3600_000, maxItems = 5000, onEvent = () => {} }) {
  let items = new Map()   // symbol -> { priority, enqueuedAt, attempts, nextAt, state, lastError, doneAt, progress }
  let pausedUntil = 0, timer, running = null, started = false, lastFinishedAt = 0
  let persistChain = Promise.resolve()
  const persist = () => { persistChain = persistChain.then(() => store?.save({ version: 1, pausedUntil, items: Object.fromEntries(items) })).catch(error => onEvent({ event: 'queue-persist-failed', code: error?.code ?? 'UNKNOWN' })) }

  const eligible = now => [...items.entries()].filter(([, item]) => item.state === 'queued' && item.nextAt <= now)
    .sort((a, b) => a[1].priority - b[1].priority || a[1].enqueuedAt - b[1].enqueuedAt)

  function schedule() {
    clearTimer(timer); timer = undefined
    if (!started || running) return
    const now = clock()
    const next = [...items.values()].filter(item => item.state === 'queued').map(item => Math.max(item.nextAt, pausedUntil)).sort((a, b) => a - b)[0]
    if (next === undefined) return
    timer = setTimer(() => { void tick() }, Math.max(next - now, lastFinishedAt + minGapMs - now, 0))
    timer.unref?.()
  }

  async function tick() {
    if (running) return running
    const now = clock()
    if (now < pausedUntil) return schedule()
    const [symbol, item] = eligible(now)[0] ?? []
    if (!symbol) return schedule()
    item.state = 'running'; persist()
    running = (async () => {
      try {
        const result = await collect(symbol)
        const status = result?.progress?.status
        if (status === 'identity-only') Object.assign(item, { state: 'done', progress: 'unmapped', doneAt: clock(), nextAt: clock() + unmappedRetryMs, lastError: null })
        else if (status === 'partial') throw Object.assign(new Error('partial'), { code: result.progress.reason ?? 'PARTIAL' })
        else Object.assign(item, { state: 'done', progress: status ?? 'complete', kind: result?.progress?.kind ?? null, doneAt: clock(), attempts: 0, lastError: null })
        onEvent({ event: 'queue-collected', symbol, progress: item.progress })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN'
        if (['DART_FINANCIAL_BUDGET_EXHAUSTED', 'DART_PROVIDER_LIMITED'].includes(code)) {
          // The budget is spent, not the symbol's fault: no attempt is consumed.
          pausedUntil = clock() + budgetPauseMs
          Object.assign(item, { state: 'queued', nextAt: pausedUntil, lastError: code })
        } else {
          item.attempts += 1; item.lastError = code
          if (item.attempts >= maxAttempts) Object.assign(item, { state: 'failed', doneAt: clock() })
          else Object.assign(item, { state: 'queued', nextAt: clock() + Math.min(backoffMaxMs, backoffBaseMs * 2 ** (item.attempts - 1)) })
        }
        onEvent({ event: 'queue-error', symbol, code, state: item.state })
      } finally {
        lastFinishedAt = clock(); running = null; persist(); schedule()
      }
    })()
    return running
  }

  return {
    async start() {
      const saved = await store?.load()
      if (saved?.version === 1 && saved.items && typeof saved.items === 'object') {
        items = new Map(Object.entries(saved.items).filter(([symbol, item]) => symbolPattern.test(symbol) && item && Number.isFinite(item.priority))
          .map(([symbol, item]) => [symbol, { ...item, state: item.state === 'running' ? 'queued' : item.state }]).slice(0, maxItems))
        pausedUntil = Number.isFinite(saved.pausedUntil) ? saved.pausedUntil : 0
      }
      started = true; schedule()
    },
    stop() { started = false; clearTimer(timer); timer = undefined; return persistChain },
    enqueue(symbol, priority = 'other', { force = false } = {}) {
      if (!symbolPattern.test(symbol) || !(priority in priorities)) return { accepted: false, reason: 'invalid-request' }
      const rank = priorities[priority], now = clock(), existing = items.get(symbol)
      if (existing) {
        if (existing.state === 'queued' || existing.state === 'running') { existing.priority = Math.min(existing.priority, rank); persist(); schedule(); return { accepted: true, deduplicated: true, state: existing.state } }
        if (!force && existing.state === 'done' && now < (existing.progress === 'unmapped' ? existing.nextAt : existing.doneAt + refreshMs))
          return { accepted: false, reason: 'fresh', state: 'done' }
        if (!force && existing.state === 'failed' && now < existing.doneAt + backoffMaxMs) return { accepted: false, reason: 'recently-failed', state: 'failed' }
      }
      if (!existing && items.size >= maxItems) return { accepted: false, reason: 'queue-full' }
      items.set(symbol, { priority: rank, enqueuedAt: now, attempts: 0, nextAt: now, state: 'queued', lastError: null, doneAt: null, progress: null })
      persist(); schedule()
      return { accepted: true, deduplicated: false, state: 'queued' }
    },
    tick,
    has: symbol => items.has(symbol),
    status() {
      const counts = { queued: 0, running: 0, done: 0, failed: 0 }
      const collections = {}
      for (const item of items.values()) {
        counts[item.state] += 1
        if (item.kind) collections[item.kind] = (collections[item.kind] ?? 0) + 1
      }
      return { counts, collections, pausedUntil: pausedUntil > clock() ? new Date(pausedUntil).toISOString() : null, budget: budget?.status?.() ?? null,
        next: eligible(clock()).slice(0, 5).map(([symbol, item]) => ({ symbol, priority: item.priority, attempts: item.attempts })),
        failed: [...items].filter(([, item]) => item.state === 'failed').slice(0, 20).map(([symbol, item]) => ({ symbol, code: item.lastError })) }
    },
  }
}
