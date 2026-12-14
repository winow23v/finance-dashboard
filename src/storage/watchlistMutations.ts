// Pure helpers for optimistic watchlist changes (no React, no imports, so node:test can load this file directly).

export type Change = 'add' | 'remove'

type Keyed = { market: string; symbol: string }
const keyOf = ({ market, symbol }: Keyed) => market + ':' + symbol.trim().toUpperCase()

export type Revert<T> = { change: Change; item: T; index: number }

/** Applies one change to a list and returns the new list plus what is needed to undo exactly this change. */
export function applyChange<T extends Keyed>(list: readonly T[], change: Change, item: T): { list: T[]; revert?: Revert<T> } {
  const key = keyOf(item)
  const index = list.findIndex(entry => keyOf(entry) === key)
  if (change === 'add') {
    if (index >= 0) return { list: [...list] }
    return { list: [...list, item], revert: { change, item, index: list.length } }
  }
  if (index < 0) return { list: [...list] }
  return { list: list.filter((_, position) => position !== index), revert: { change, item: list[index], index } }
}

/** Undoes only the one key. Other keys changed meanwhile by the user or by a later server read are left alone. */
export function revertChange<T extends Keyed>(list: readonly T[], revert: Revert<T>): T[] {
  const key = keyOf(revert.item)
  const present = list.some(entry => keyOf(entry) === key)
  if (revert.change === 'add') return present ? list.filter(entry => keyOf(entry) !== key) : [...list]
  if (present) return [...list]
  const next = [...list]
  next.splice(Math.min(revert.index, next.length), 0, revert.item)
  return next
}

/**
 * Sends changes one after another in click order (the server sees them in the order the user made them),
 * allows one unfinished change per item (a second click on the same item is ignored, not queued),
 * and never throws: a failure is reported through onSettled(false).
 */
export function createChangeQueue<T extends Keyed>(send: (change: Change, item: T) => Promise<void>) {
  const pending = new Set<string>()
  let tail: Promise<unknown> = Promise.resolve()
  let closed = false
  return {
    isPending: (item: T) => pending.has(keyOf(item)),
    pendingKeys: () => new Set(pending),
    get size() { return pending.size },
    enqueue(change: Change, item: T, onSettled: (ok: boolean, error?: unknown) => void) {
      const key = keyOf(item)
      if (closed || pending.has(key)) return false
      pending.add(key)
      tail = tail.then(async () => {
        if (closed) { pending.delete(key); return }
        let failure: unknown
        let ok = true
        try { await send(change, item) } catch (error) { ok = false; failure = error }
        pending.delete(key)
        if (!closed) onSettled(ok, failure)
      })
      return true
    },
    close() { closed = true },
  }
}

type ChangeSession<T> = {
  /** The list on screen right now, including optimistic changes. */
  read: () => readonly T[] | undefined
  write: (list: T[]) => void
  /** True while a bulk import or a failed read stops single changes. */
  blocked: () => boolean
  send: (change: Change, item: T) => Promise<void>
  load: () => Promise<T[]>
  pending: (keys: Set<string>) => void
  report: (result: { change: Change; item: T; ok: boolean; retry?: () => void }) => void
}

/**
 * Optimistic single changes with their retry and the silent server re-read after a failure.
 * A failed request may still have reached the server, so a retry repeats the original change and never toggles.
 */
export function createWatchlistChanges<T extends Keyed>(session: ChangeSession<T>) {
  const queue = createChangeQueue<T>(session.send)
  const latest = new Map<string, number>() // per item: the number of the user's newest change
  let revision = 0 // moves with every change to the list, so an older server read can be recognised
  let stale = false
  let closed = false

  async function resync() {
    const at = revision
    try {
      const items = await session.load()
      // A read that started before a newer change may not contain it; that change's own settling reads again.
      if (closed || revision !== at || queue.size) return
      stale = false
      session.write(items)
    } catch { /* The reverted list stays and the next settled change reads again. */ }
  }

  /** Applies and sends one change. False when nothing was sent. */
  function request(change: Change, item: T): boolean {
    const list = session.read()
    if (closed || !list || session.blocked() || queue.isPending(item)) return false // one unfinished change per item
    const applied = applyChange(list, change, item)
    if (!applied.revert) return false
    const revert = applied.revert
    const key = keyOf(item)
    const ticket = ++revision
    latest.set(key, ticket)
    session.write(applied.list)
    queue.enqueue(change, item, (ok, error) => {
      session.pending(queue.pendingKeys())
      if (!ok && isCancellation(error)) return // account switch or page close: keep the screen as it is
      if (ok) session.report({ change, item, ok })
      else {
        stale = true
        session.write(revertChange(session.read() ?? [], revert))
        session.report({ change, item, ok, retry: () => retry(change, item, ticket) })
      }
      if (stale && !queue.size) void resync() // silent: no loading state, only replaces the list with the server's truth
    })
    session.pending(queue.pendingKeys())
    return true
  }

  function retry(change: Change, item: T, ticket: number) {
    const key = keyOf(item)
    // The user has changed this item again since the failure: that newer choice stands.
    if (closed || latest.get(key) !== ticket || queue.isPending(item)) return
    const present = session.read()?.some(entry => keyOf(entry) === key)
    if (present === (change === 'add')) session.report({ change, item, ok: true }) // the server already has it
    else request(change, item)
  }

  return {
    request,
    /** A change made some other way (bulk import) replaces the older intent for these items. */
    supersede(items: readonly T[]) {
      revision++
      for (const item of items) latest.set(keyOf(item), revision)
    },
    mark: () => revision,
    /** Call after writing a full server read that began at `mark`: reads again if a change crossed it. */
    loaded(mark: number) {
      stale = revision !== mark || queue.size > 0
      revision++
      if (stale && !queue.size) void resync()
    },
    close() { closed = true; queue.close() },
  }
}

/** True for the abort raised when the page, the account or the request itself was cancelled (not a server answer). */
export function isCancellation(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** Items of `wanted` that have no stored observation yet (each item once, in the given order). */
export function missingItems<T>(wanted: readonly T[], have: ReadonlySet<string>, key: (item: T) => string): T[] {
  const seen = new Set<string>()
  return wanted.filter(item => {
    const id = key(item)
    if (have.has(id) || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size))
  return out
}
