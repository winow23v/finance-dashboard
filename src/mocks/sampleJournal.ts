// Preview only (VITE_DATA_MODE=sample): an in-memory stand-in for /api/v1/journal. It keeps no rules beyond the shape; the real rules are the database's.
type Row = Record<string, unknown>
let sequence = 0
const entries: Row[] = []
const iso = () => new Date().toISOString()
const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)

export function sampleJournal(route: string, method: string, body?: string): unknown {
  const input = body ? JSON.parse(body) as Row : {}
  const [, id] = /^\/api\/v1\/journal\/([^/?]+)$/.exec(route) ?? []
  if (route === '/api/v1/journal' && method === 'GET') return undefined // handled by the caller with the query
  if (route === '/api/v1/journal' && method === 'POST') {
    const entry = { id: 'sample-journal-' + ++sequence, revision: 1, basisDate: today(), tags: [], createdAt: iso(), updatedAt: iso(), ...(input.entry as Row) }
    entries.unshift(entry)
    return { entry }
  }
  const at = entries.findIndex(item => item.id === id)
  if (at < 0) return undefined
  if (method === 'PATCH') { entries[at] = { ...entries[at], ...(input.entry as Row), revision: (entries[at].revision as number) + 1, updatedAt: iso() }; return { entry: entries[at] } }
  if (method === 'DELETE') { entries.splice(at, 1); return { deleted: true } }
  return undefined
}

export function sampleJournalList(params: URLSearchParams) {
  const q = params.get('q')?.toLowerCase()
  const items = entries.filter(item => (!params.get('accountKind') || item.accountKind === params.get('accountKind'))
    && (!params.get('symbol') || item.symbol === params.get('symbol')) && (!params.get('tag') || (item.tags as string[]).includes(params.get('tag')!))
    && (!params.get('from') || (item.basisDate as string) >= params.get('from')!) && (!params.get('to') || (item.basisDate as string) <= params.get('to')!)
    && (!q || JSON.stringify(item).toLowerCase().includes(q)))
  return { entries: items.slice(0, 50), total: items.length, hasMore: items.length > 50 }
}
