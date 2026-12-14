// Which grouping the watchlist shows (no imports, so node:test can load it).
export const watchViews = ['all', 'theme', 'category', 'official'] as const
export type WatchView = typeof watchViews[number]
export type ViewCounts = { theme: number; category: number; official: number }

/** A view is offered only when at least one watched name belongs to one of its groups. */
export const viewAvailable = (view: WatchView, counts: ViewCounts) => view === 'all' || counts[view] > 0

/** The saved choice while it is still usable; otherwise themes when there is no official code but there are themes,
 *  the representative categories when there are any, else the plain list. */
export function defaultView(counts: ViewCounts, saved?: unknown): WatchView {
  const known = watchViews.find(view => view === saved)
  if (known && viewAvailable(known, counts)) return known
  if (!counts.official && counts.theme) return 'theme'
  return counts.category ? 'category' : 'all'
}

export type ViewGroup = { name: string; keys: string[] }
/** Only classified names are grouped (a name may sit under several themes); the rest are counted, never pooled. */
export function groupByNames(keys: readonly string[], namesOf: (key: string) => readonly string[]) {
  const groups = new Map<string, string[]>()
  let unclassified = 0
  for (const key of keys) {
    const names = namesOf(key)
    if (!names.length) unclassified++
    for (const name of names) groups.set(name, [...groups.get(name) ?? [], key])
  }
  return { groups: [...groups].map(([name, members]): ViewGroup => ({ name, keys: members })), unclassified }
}
