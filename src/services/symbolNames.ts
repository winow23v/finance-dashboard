import { useSyncExternalStore } from 'react'

// Shared name cache for listings: names already returned by KRX stock lists, KRX analysis, DART company profiles and
// watchlist observations are remembered here (and in this browser) so a watchlist row or the command palette never has
// to fall back to a bare 6-digit code. Only public listing names are stored; nothing account-specific.
const storageKey = 'finance.symbolNames.v1'
const maxEntries = 600
type Listing = { market: 'KR' | 'US'; symbol: string }
const keyOf = ({ market, symbol }: Listing) => market + ':' + symbol.trim().toUpperCase()

let names: Map<string, string> | null = null
let version = 0
const listeners = new Set<() => void>()

function store() {
  if (names) return names
  names = new Map()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(parsed)) for (const entry of parsed.slice(-maxEntries)) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && /^(KR|US):[0-9A-Z.-]{1,16}$/.test(entry[0])
        && typeof entry[1] === 'string' && entry[1].trim()) names.set(entry[0], entry[1].trim().slice(0, 80))
    }
  } catch { /* unavailable storage or malformed value: start empty */ }
  return names
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
function persist() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(storageKey, JSON.stringify([...store()].slice(-maxEntries))) } catch { /* quota or private mode */ }
  }, 500)
}

/** Records names; a bare code (name equal to the symbol) is never stored as a name. */
export function rememberNames(entries: Iterable<[Listing, string | null | undefined]>) {
  const map = store()
  let changed = false
  for (const [listing, raw] of entries) {
    const name = raw?.trim()
    if (!name || name.toUpperCase() === listing.symbol.trim().toUpperCase()) continue
    const key = keyOf(listing)
    if (map.get(key) === name) continue
    map.delete(key) // re-insert so the most recent names survive the size cap
    map.set(key, name.slice(0, 80))
    changed = true
  }
  if (!changed) return
  while (map.size > maxEntries) map.delete(map.keys().next().value!)
  version++
  persist()
  for (const listener of listeners) listener()
}

// Names that came from an owner-only provider. Memory only (never written to this browser's shared storage) and dropped
// as soon as the signed-in account is not the owner.
const ownerNames = new Map<string, string>()
export function rememberOwnerNames(entries: Iterable<[Listing, string]>) {
  let changed = false
  for (const [listing, raw] of entries) {
    const key = keyOf(listing), name = raw.trim().slice(0, 80)
    if (!name || ownerNames.get(key) === name) continue
    ownerNames.set(key, name)
    changed = true
  }
  if (!changed) return
  while (ownerNames.size > maxEntries) ownerNames.delete(ownerNames.keys().next().value!)
  version++
  for (const listener of listeners) listener()
}
export function forgetOwnerNames() {
  if (!ownerNames.size) return
  ownerNames.clear()
  version++
  for (const listener of listeners) listener()
}
/** The owner-only provider's name of a listing, when this session has learned it. Always undefined for other accounts. */
export function ownerName(listing: Listing) { return ownerNames.get(keyOf(listing)) }

// Well-known US listings, so they are named before any provider answer has been seen.
const defaultNames: Record<string, string> = {
  'US:TSLA': 'Tesla', 'US:NVDA': 'NVIDIA', 'US:AAPL': 'Apple', 'US:MSFT': 'Microsoft', 'US:GOOGL': 'Alphabet Class A',
  'US:GOOG': 'Alphabet Class C', 'US:AMZN': 'Amazon', 'US:DELL': 'Dell Technologies',
}
export const defaultUsNames = Object.entries(defaultNames).map(([key, name]) => ({ symbol: key.slice(3), name }))
/** Korean spellings, so these are found by the name a Korean reader types. */
export const koreanAliases: Record<string, string> = {
  TSLA: '테슬라', NVDA: '엔비디아', AAPL: '애플', MSFT: '마이크로소프트', GOOGL: '알파벳 구글', GOOG: '알파벳 구글', AMZN: '아마존', DELL: '델',
}

export function cachedName(listing: Listing) {
  const key = keyOf(listing)
  return ownerNames.get(key) ?? store().get(key) ?? defaultNames[key]
}

/** A name that may be handed on or stored in the browser: never one learned from the owner-only provider. */
export function publicName(listing: Listing) {
  const key = keyOf(listing)
  return store().get(key) ?? defaultNames[key]
}

/** Label for a listing whose name is still unknown: the code is never shown on its own. */
export function pendingNameLabel(symbol: string) {
  return symbol
}

/** Re-renders the caller whenever a new name is learned. */
export function useSymbolNames() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => version, () => version)
}
