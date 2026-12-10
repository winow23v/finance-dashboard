import { useCallback, useEffect, useRef, useState } from 'react'
import { guestPreferences } from './guestStorage'
import { createWorkspace, defaultGroupNames, parseWorkspace, recordAdded, addMember, type Workspace } from './workspaceModel'

// Saved in this browser, per account (the guest workspace never flows into an account). A database table for
// cross-device sync is prepared as a migration but not applied; until then export/import moves the data.
const keyFor = (userId?: string) => 'finance.workspace.' + (userId ?? 'guest')
const newId = () => (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 40)

export function useWorkspace(userId: string | undefined, watchedKeys: string[], ready: boolean) {
  const [workspace, setWorkspace] = useState<Workspace>(() =>
    parseWorkspace(guestPreferences.load(keyFor(userId))) ?? createWorkspace(defaultGroupNames.map(newId)))
  const [saveFailed, setSaveFailed] = useState(false)
  const target = useRef<string | null>(null) // group that receives symbols added from its "종목 추가" button
  const baseline = useRef<Set<string> | null>(null)

  const lastWritten = useRef<string | null>(null)
  useEffect(() => {
    const ok = guestPreferences.save(keyFor(userId), workspace)
    lastWritten.current = ok ? localStorage.getItem(keyFor(userId)) : null
    setSaveFailed(!ok)
  }, [workspace, userId])
  // Another tab (e.g. a stock detail opened from the workspace) saved a note: adopt it instead of overwriting it later.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== keyFor(userId) || event.newValue === null || event.newValue === lastWritten.current) return
      let stored: unknown
      try { stored = JSON.parse(event.newValue) } catch { return }
      const data = stored && typeof stored === 'object' && 'version' in stored && (stored as { version: unknown }).version === 1 && 'data' in stored
        ? (stored as { data: unknown }).data : undefined
      const parsed = parseWorkspace(data)
      if (parsed) { lastWritten.current = event.newValue; setWorkspace(parsed) }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [userId])

  // Symbols added from now on get an added date (and join the group that asked for them). Items present at the first
  // complete load are the baseline and never receive an invented date.
  const watchedKey = watchedKeys.join('|')
  useEffect(() => {
    if (!ready) return
    if (!baseline.current) { baseline.current = new Set(watchedKeys); return }
    const fresh = watchedKeys.filter(key => !baseline.current!.has(key))
    baseline.current = new Set(watchedKeys)
    if (!fresh.length) return
    const now = new Date().toISOString()
    setWorkspace(current => {
      let next = recordAdded(current, fresh, now)
      if (target.current) for (const key of fresh) next = addMember(next, target.current, key, now)
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedKey, ready])

  const update = useCallback((change: (current: Workspace, now: string) => Workspace) =>
    setWorkspace(current => change(current, new Date().toISOString())), [])
  const replace = useCallback((value: unknown) => {
    const parsed = parseWorkspace(value)
    if (parsed) setWorkspace(parsed)
    return !!parsed
  }, [])
  const setAddTarget = useCallback((id: string | null) => { target.current = id }, [])
  return { workspace, update, replace, saveFailed, newId, setAddTarget }
}
