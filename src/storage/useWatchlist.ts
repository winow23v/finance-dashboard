import { useCallback, useEffect, useRef, useState } from 'react'
import { createWatchlistChanges, type Change } from './watchlistMutations'
import { favoriteKey, isWatchlistSymbol } from '../services/watchlist'
import { listingLabel } from '../services/listingLabel'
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
  const listRef = useRef<MarketSymbol[] | undefined>(undefined)
  const changes = useRef<ReturnType<typeof createWatchlistChanges<MarketSymbol>> | undefined>(undefined)
  const blockedRef = useRef(false) // read by a retry button that outlives the render that created it
  const say = (message: string, failed: boolean, retry?: () => void) => setNotice({ seq: ++noticeSeq.current, message, failed, retry })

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
    const session = changes.current
    if (operation.type === 'import') session?.supersede(operation.items)
    let mark = session?.mark() ?? 0
    const confirmed: MarketSymbol[] = []
    try {
      if (operation.type === 'load') {
        const items = await cloudFavorites.load(userId, signal)
        if (signal.aborted) return
        setRemote(items)
        session?.loaded(mark)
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
        mark = session?.mark() ?? 0
        const items = await cloudFavorites.load(userId, signal)
        if (signal.aborted) return
        setRemote(items)
        session?.loaded(mark)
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
    changes.current = createWatchlistChanges<MarketSymbol>({
      read: () => listRef.current,
      write: list => { listRef.current = list; setRemote(list) },
      blocked: () => blockedRef.current,
      send: (change, item) => change === 'add'
        ? cloudFavorites.add(userId!, [item], own.signal)
        : cloudFavorites.remove(userId!, item, own.signal),
      load: () => cloudFavorites.load(userId!, own.signal),
      pending: setPendingKeys,
      // The label is part of the message and the toast id, so failures of different items stay apart.
      report: ({ change, item, ok, retry }) => say(listingLabel(item) + ': ' + (ok
        ? (change === 'add' ? '관심종목에 추가했습니다.' : '관심종목에서 삭제했습니다.')
        : (change === 'add' ? '관심종목을 추가하지 못했습니다.' : '관심종목을 삭제하지 못했습니다.') + ' 이전 상태로 되돌렸습니다.'), !ok, retry),
    })
    void run({ type: 'load' })
    return () => {
      changes.current?.close()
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
  blockedRef.current = blocked

  function toggle(item: MarketSymbol) {
    const existing = selected.find(entry => favoriteKey(entry) === favoriteKey(item))
    if (!userId) {
      setGuest(previous => existing ? previous.filter(entry => favoriteKey(entry) !== favoriteKey(item))
        : mergeFavorites(previous, [item]))
      return
    }
    const base = listRef.current // the newest list, also between two clicks that happen before React re-renders
    if (!isWatchlistSymbol(item) || !base) return
    const current = base.find(entry => favoriteKey(entry) === favoriteKey(item))
    const change: Change = current ? 'remove' : 'add'
    changes.current?.request(change, current ?? item)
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
