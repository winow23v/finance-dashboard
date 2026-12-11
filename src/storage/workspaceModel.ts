// Personal watchlist workspace: groups, group membership, display order and private notes.
// Pure functions only (no React, no imports) so node:test can load this file directly.
// The watchlist itself (which symbols are watched) stays the source of truth: a watched symbol in no group is shown
// in the virtual "미분류" group, removing a symbol from a group never unwatches it, and unwatching never deletes its note.

export type WorkspaceGroup = { id: string; name: string; collapsed: boolean; members: string[] }
export type WorkspaceNote = { text: string; updatedAt: string }
export type Workspace = {
  version: 1
  groups: WorkspaceGroup[]
  notes: Record<string, WorkspaceNote>
  // Recorded only for symbols added after this feature existed; older items have no date (never backfilled).
  addedAt: Record<string, string>
  updatedAt: string | null
}

export const UNASSIGNED = 'unassigned'
export const UNASSIGNED_NAME = '미분류'
export const defaultGroupNames = ['반도체·AI', '전력 인프라', '원자력·에너지', '사이버보안', '방산·우주항공', '조선·해양', '이차전지',
  '바이오·헬스케어', '금융·보험', '로봇·자동화', '플랫폼·소프트웨어', '미국 기술주', 'ETF'] as const
export const limits = { groups: 40, groupName: 30, members: 200, note: 2000, notes: 500 }

const keyPattern = /^(KR|US):[0-9A-Z][0-9A-Z.-]{0,15}$/
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, limits.groupName)

// defaultGroupNames are offered as templates in the "그룹 추가" dialog. A new workspace starts with no groups unless ids
// are passed (one default group per id, in order), so a first visit is not a wall of 13 empty groups.
export function createWorkspace(ids: string[] = []): Workspace {
  return { version: 1, updatedAt: null, notes: {}, addedAt: {},
    groups: ids.slice(0, defaultGroupNames.length).map((id, index) => ({ id, name: defaultGroupNames[index], collapsed: false, members: [] })) }
}

/** Accepts only well-formed data; anything malformed is dropped rather than trusted. */
export function parseWorkspace(value: unknown): Workspace | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.groups)) return null
  const seen = new Set<string>()
  const groups: WorkspaceGroup[] = []
  for (const group of value.groups.slice(0, limits.groups)) {
    if (!isRecord(group) || typeof group.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(group.id) || group.id === UNASSIGNED || seen.has(group.id)) continue
    if (typeof group.name !== 'string' || !cleanName(group.name) || !Array.isArray(group.members)) continue
    seen.add(group.id)
    const members = [...new Set(group.members.filter((key): key is string => typeof key === 'string' && keyPattern.test(key)))].slice(0, limits.members)
    groups.push({ id: group.id, name: cleanName(group.name), collapsed: group.collapsed === true, members })
  }
  const notes: Record<string, WorkspaceNote> = {}
  if (isRecord(value.notes)) for (const [key, note] of Object.entries(value.notes).slice(0, limits.notes)) {
    if (keyPattern.test(key) && isRecord(note) && typeof note.text === 'string' && note.text.trim() && isTime(note.updatedAt))
      notes[key] = { text: note.text.slice(0, limits.note), updatedAt: note.updatedAt }
  }
  const addedAt: Record<string, string> = {}
  if (isRecord(value.addedAt)) for (const [key, at] of Object.entries(value.addedAt)) if (keyPattern.test(key) && isTime(at)) addedAt[key] = at
  return { version: 1, groups, notes, addedAt, updatedAt: isTime(value.updatedAt) ? value.updatedAt : null }
}

const touch = (workspace: Workspace, now: string, change: Partial<Workspace>): Workspace => ({ ...workspace, ...change, updatedAt: now })
const mapGroup = (workspace: Workspace, id: string, now: string, change: (group: WorkspaceGroup) => WorkspaceGroup) =>
  workspace.groups.some(group => group.id === id) ? touch(workspace, now, { groups: workspace.groups.map(group => group.id === id ? change(group) : group) }) : workspace

export function addGroup(workspace: Workspace, id: string, name: string, now: string): Workspace {
  const clean = cleanName(name)
  if (!clean || workspace.groups.length >= limits.groups || workspace.groups.some(group => group.id === id)) return workspace
  return touch(workspace, now, { groups: [...workspace.groups, { id, name: clean, collapsed: false, members: [] }] })
}
export function renameGroup(workspace: Workspace, id: string, name: string, now: string): Workspace {
  const clean = cleanName(name)
  return clean ? mapGroup(workspace, id, now, group => ({ ...group, name: clean })) : workspace
}
/** Deleting a group keeps its symbols watched; those in no other group fall back to 미분류. */
export function removeGroup(workspace: Workspace, id: string, now: string): Workspace {
  return workspace.groups.some(group => group.id === id) ? touch(workspace, now, { groups: workspace.groups.filter(group => group.id !== id) }) : workspace
}
export function moveGroup(workspace: Workspace, id: string, offset: number, now: string): Workspace {
  return touch(workspace, now, { groups: moveItem(workspace.groups, workspace.groups.findIndex(group => group.id === id), offset) })
}
export function setCollapsed(workspace: Workspace, id: string, collapsed: boolean, now: string): Workspace {
  return mapGroup(workspace, id, now, group => ({ ...group, collapsed }))
}
export function addMember(workspace: Workspace, id: string, key: string, now: string): Workspace {
  if (!keyPattern.test(key)) return workspace
  return mapGroup(workspace, id, now, group => group.members.includes(key) || group.members.length >= limits.members ? group : { ...group, members: [...group.members, key] })
}
export function removeMember(workspace: Workspace, id: string, key: string, now: string): Workspace {
  return mapGroup(workspace, id, now, group => ({ ...group, members: group.members.filter(member => member !== key) }))
}
/** Moves a symbol from one group to another (from = UNASSIGNED when it had no group). The symbol leaves the source
 *  group only once the target holds it (newly added or already there); if the target is missing, full or the key is
 *  invalid, the workspace is returned unchanged so the symbol is never dropped from both groups. */
export function transferMember(workspace: Workspace, from: string, to: string, key: string, now: string): Workspace {
  if (from === to) return workspace
  const added = addMember(workspace, to, key, now)
  if (!added.groups.some(group => group.id === to && group.members.includes(key))) return workspace
  return from === UNASSIGNED ? added : removeMember(added, from, key, now)
}
export function moveMember(workspace: Workspace, id: string, key: string, offset: number, now: string): Workspace {
  return mapGroup(workspace, id, now, group => ({ ...group, members: moveItem(group.members, group.members.indexOf(key), offset) }))
}
export function setNote(workspace: Workspace, key: string, text: string, now: string): Workspace {
  if (!keyPattern.test(key)) return workspace
  const notes = { ...workspace.notes }
  const value = text.slice(0, limits.note)
  if (value.trim()) {
    if (!notes[key] && Object.keys(notes).length >= limits.notes) return workspace
    notes[key] = { text: value, updatedAt: now }
  } else delete notes[key]
  return touch(workspace, now, { notes })
}
export function recordAdded(workspace: Workspace, keys: string[], now: string): Workspace {
  const fresh = keys.filter(key => keyPattern.test(key) && !workspace.addedAt[key])
  return fresh.length ? touch(workspace, now, { addedAt: { ...workspace.addedAt, ...Object.fromEntries(fresh.map(key => [key, now])) } }) : workspace
}

/** Watched symbols that belong to no group, in watchlist order. */
export function unassigned(workspace: Workspace, watched: string[]): string[] {
  const grouped = new Set(workspace.groups.flatMap(group => group.members))
  return watched.filter(key => !grouped.has(key))
}
/** A group's watched members in the user's order (symbols no longer watched are hidden, not deleted). */
export function visibleMembers(group: WorkspaceGroup, watched: ReadonlySet<string>): string[] {
  return group.members.filter(key => watched.has(key))
}
export function groupsOf(workspace: Workspace, key: string): string[] {
  return workspace.groups.filter(group => group.members.includes(key)).map(group => group.id)
}

function moveItem<T>(items: readonly T[], index: number, offset: number): T[] {
  const target = index + offset
  if (index < 0 || target < 0 || target >= items.length) return [...items]
  const next = [...items]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

// Group statistics from confirmed closes only. Rows are counted only on the most common trading date of the group, per
// market, so different sessions are never mixed. This is a simple average of the user's own list, not an index.
export type StatRow = { key: string; market: 'KR' | 'US'; changePercent: number | null; turnover: number | null; tradingDate: string | null }
export type GroupStats = { market: 'KR' | 'US'; tradingDate: string; counted: number; excluded: number; up: number; down: number; flat: number
  averageChangePercent: number | null; topGainer: string | null; topLoser: string | null; topTurnover: string | null }
export function groupStats(rows: StatRow[]): GroupStats[] {
  const out: GroupStats[] = []
  for (const market of ['KR', 'US'] as const) {
    const inMarket = rows.filter(row => row.market === market)
    const dated = inMarket.filter(row => row.tradingDate && row.changePercent !== null && Number.isFinite(row.changePercent))
    if (!dated.length) continue
    const counts = new Map<string, number>()
    for (const row of dated) counts.set(row.tradingDate!, (counts.get(row.tradingDate!) ?? 0) + 1)
    const tradingDate = [...counts].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0][0]
    const same = dated.filter(row => row.tradingDate === tradingDate)
    const changes = same.map(row => row.changePercent!)
    const by = (pick: (row: StatRow) => number | null, direction: 1 | -1) => same.filter(row => pick(row) !== null)
      .sort((a, b) => direction * (pick(b)! - pick(a)!))[0]?.key ?? null
    out.push({ market, tradingDate, counted: same.length, excluded: inMarket.length - same.length,
      up: changes.filter(value => value > 0).length, down: changes.filter(value => value < 0).length, flat: changes.filter(value => value === 0).length,
      averageChangePercent: Math.round(changes.reduce((sum, value) => sum + value, 0) / changes.length * 100) / 100,
      topGainer: by(row => row.changePercent, 1), topLoser: by(row => row.changePercent, -1),
      topTurnover: market === 'KR' ? by(row => row.turnover, 1) : null })
  }
  return out
}
