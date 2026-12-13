import { useCallback, useEffect, useRef, useState } from 'react'
import { applyChange, createChangeQueue, isCancellation, revertChange, type Change, type Revert } from './watchlistMutations'
import { favoriteKey, isWatchlistSymbol } from '../services/watchlist'
import type { MarketSymbol } from '../types/marketSymbol'
import { cloudFavorites } from './cloudStorage'
import { mergeFavorites } from './favorites'
import { guestPreferences, guestStorage } from './guestStorage'

type Operation = { type: 'load' } | { type: 'import'; items: MarketSymbol[] }
type Status = 'loading' | 'ready' | 'saving' | 'saved' | 'error'
export type WatchlistNotice = { seq: number; message: string; failed: boolean; retry?: () => void }
const importedKey = 'finance.watchlist-imported'
const empty: MarketSymbol[] = []

function readKeys(key: string): string[] {
  const value = guestPreferences.load(key)
  return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
}

export function useWatchlist(userId?: string) {
  const [local] = useState(() => guestStorage.favorites.load())
  const [guest, setGuest] = useState(local)
  const [localError, setLocalError] = useState(false)
  const [remote, setRemote] = useState<MarketSymbol[]>()
  const [status, setStatus] = useState<Status>('loading')
  const [failure, setFailure] = useState<Operation>()
  const marker = 'finance.watchlist-reviewed.' + userId
  const [reviewed, setReviewed] = useState(() => userId ? readKeys(marker) : [])
  const [imported, setImported] = useState(() => userId ? readKeys(importedKey) : [])
  const active = useRef<AbortController | null>(null)
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState<WatchlistNotice>()
  const noticeSeq = useRef(0)
  const clearNotice = useCallback(() => setNotice(undefined), [])
  const lifetime = useRef<AbortController>(new AbortController())
  const listRef = useRef<MarketSymbol[] | undefined>(undefined)
  const queue = useRef<ReturnType<typeof createChangeQueue<MarketSymbol>> | undefined>(undefined)
  const say = (message: string, failed: boolean, retry?: () => void) => setNotice({ seq: ++noticeSeq.current, message, failed, retry })
  const toggleRef = useRef<(item: MarketSymbol) => void>(() => {})

  function remember(items: MarketSymbol[], adopted = false) {
    if (!items.length) return
    const key = adopted ? importedKey : marker
    const prior = adopted ? imported : reviewed
    const keys = [...new Set([...readKeys(key), ...prior, ...items.map(favoriteKey)])]
    if (adopted) setImported(keys)
    else setReviewed(keys)
    setLocalError(!guestPreferences.save(key, keys))
  }

  async function run(operation: Operation) {
    if (!userId || active.current) return
    const controller = new AbortController()
    const signal = controller.signal
    active.current = controller
    setFailure(undefined)
    setStatus(operation.type === 'load' ? 'loading' : 'saving')
    let remaining = operation.type === 'import' ? operation.items : []
    let reading = operation.type === 'load'
    const confirmed: MarketSymbol[] = []
    try {
      if (operation.type === 'load') {
        const items = await cloudFavorites.load(userId, signal)
        if (signal.aborted) return
        setRemote(items)
        remember(items.filter(item => local.some(entry => favoriteKey(entry) === favoriteKey(item))))
      } else {
        while (remaining.length && !signal.aborted) {
          const batch = remaining.slice(0, 100)
          await cloudFavorites.add(userId, batch, signal)
          if (signal.aborted) return
          remaining = remaining.slice(batch.length)
          confirmed.push(...batch)
        }
      }
      if (operation.type !== 'load' && !signal.aborted) {
        reading = true
        const items = await cloudFavorites.load(userId, signal)
        if (signal.aborted) return
        setRemote(items)
      }
      if (!signal.aborted) setStatus(operation.type === 'load' ? 'ready' : 'saved')
    } catch {
      if (!signal.aborted) {
        setFailure(reading || operation.type === 'load' ? { type: 'load' } : { type: 'import', items: remaining })
        setStatus('error')
      }
    } finally {
      if (!signal.aborted && confirmed.length) remember(confirmed, true)
      if (active.current === controller) active.current = null
    }
  }

  useEffect(() => {
    // Created per mount (not per render) so a development double-mount does not leave a closed queue behind.
    const own = new AbortController()
    lifetime.current = own
    queue.current = createChangeQueue<MarketSymbol>((change, item) => change === 'add'
      ? cloudFavorites.add(userId!, [item], own.signal)
      : cloudFavorites.remove(userId!, item, own.signal))
    void run({ type: 'load' })
    return () => {
      queue.current?.close()
      own.abort()
      active.current?.abort()
      active.current = null
    }
    // App is keyed by member ID. Load once for each mounted account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  listRef.current = remote
  const selected = userId ? remote ?? empty : guest
  const saved = new Set(selected.map(favoriteKey))
  const missing = remote ? [...new Map(local.filter(item => !saved.has(favoriteKey(item)) && !reviewed.includes(favoriteKey(item)) && !imported.includes(favoriteKey(item)))
    .map(item => [favoriteKey(item), item])).values()] : []
  const importable = missing.filter(isWatchlistSymbol)
  // Only the initial read, a bulk import or a failed read block the star buttons. A single add/remove never does.
  const blocked = !!userId && (!remote || status === 'saving' || status === 'loading' || !!failure)

  function toggle(item: MarketSymbol) {
    const existing = selected.find(entry => favoriteKey(entry) === favoriteKey(item))
    if (!userId) {
      setGuest(previous => existing ? previous.filter(entry => favoriteKey(entry) !== favoriteKey(item))
        : mergeFavorites(previous, [item]))
      return
    }
    const base = listRef.current // the newest list, also between two clicks that happen before React re-renders
    if (blocked || !isWatchlistSymbol(item) || !base || !queue.current) return
    const current = base.find(entry => favoriteKey(entry) === favoriteKey(item))
    const change: Change = current ? 'remove' : 'add'
    const target = current ?? item
    if (queue.current?.isPending(target)) return // one unfinished change per item: a second click is ignored
    const applied = applyChange(base, change, target)
    if (!applied.revert) return
    const revert: Revert<MarketSymbol> = applied.revert
    setRemote(applied.list)
    listRef.current = applied.list
    const accepted = queue.current?.enqueue(change, target, (ok, error) => {
      setPendingKeys(queue.current?.pendingKeys() ?? new Set())
      if (ok) {
        say(change === 'add' ? '관심종목에 추가했습니다.' : '관심종목에서 삭제했습니다.', false)
        return
      }
      if (isCancellation(error)) return // account switch or page close: keep the screen as it is
      const reverted = revertChange(listRef.current ?? [], revert)
      listRef.current = reverted
      setRemote(reverted)
      say((change === 'add' ? '관심종목을 추가하지 못했습니다.' : '관심종목을 삭제하지 못했습니다.') + ' 이전 상태로 되돌렸습니다.', true,
        () => toggleRef.current(target))
      if (!queue.current?.size) void resync() // silent: no loading state, only replaces the list with the server's truth
    })
    if (accepted) setPendingKeys(queue.current?.pendingKeys() ?? new Set())
  }

  toggleRef.current = toggle

  async function resync() {
    if (!userId) return
    try {
      const items = await cloudFavorites.load(userId, lifetime.current.signal)
      if (!lifetime.current.signal.aborted && !queue.current?.size) { listRef.current = items; setRemote(items) }
    } catch { /* The reverted list stays; the next explicit reload or the status panel handles a persistent failure. */ }
  }

  useEffect(() => {
    if (!userId && guest !== local) setLocalError(!guestStorage.favorites.save(guest))
  }, [guest, local, userId])

  return {
    selected, toggle, localError, blocked, pending: pendingKeys,
    sync: userId ? {
      status, failure: failure?.type, importable, unsupported: missing.length - importable.length,
      notice, clearNotice,
      retry: () => { if (failure) void run(failure) },
      reload: () => { void run({ type: 'load' }) },
      importLocal: () => { if (!blocked && importable.length) void run({ type: 'import', items: importable }) },
      dismiss: () => { if (!blocked) remember(importable) },
    } : undefined,
  }
}

export type WatchlistSync = ReturnType<typeof useWatchlist>['sync']
