const resetters = new Set<() => void>()
/** Registers extra module-level state that must be dropped when the member or the member session changes. */
export function onMemberDataReset(reset: () => void) { resetters.add(reset) }
/** Drops every cached response and every shared in-flight request (called on sign-out, account switch and lost access). */
export function resetMemberCaches() { for (const reset of resetters) reset() }

export function createRequestCache<T>(limit: number, ttlMs: number, clock = Date.now) {
  const entries = new Map<string, { value: T; expiresAt: number }>()
  const pending = new Map<string, Promise<T>>()

  function read(key: string) {
    const entry = entries.get(key)
    return entry && entry.expiresAt > clock() ? entry.value : undefined
  }

  function load(key: string, fetchValue: () => Promise<T>, shouldStore: (value: T) => boolean = () => true) {
    const cached = read(key)
    if (cached !== undefined) return Promise.resolve(cached)
    const existing = pending.get(key)
    if (existing) return existing
    const request = Promise.resolve().then(fetchValue).then(value => {
      if (pending.get(key) !== request || !shouldStore(value)) return value
      entries.delete(key)
      entries.set(key, { value, expiresAt: clock() + ttlMs })
      if (entries.size > limit) entries.delete(entries.keys().next().value!)
      return value
    }).finally(() => { if (pending.get(key) === request) pending.delete(key) })
    pending.set(key, request)
    return request
  }

  function invalidate(key: string) {
    entries.delete(key)
    pending.delete(key)
  }

  // An in-flight request that finishes after a reset is not stored (its promise is no longer the pending one).
  onMemberDataReset(() => { entries.clear(); pending.clear() })

  return { read, load, invalidate }
}
