const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export type ReferenceRow = { symbol: string; name: string; price: number; changePercent: number | null; currency: 'USD' | 'KRW'; unit: string | null; observedAt: string }
export type ReferenceGroup = { id: 'metals' | 'crypto' | 'offHours'; label: string; source: string; status: 'live' | 'stale' | 'unavailable'; collectedAt: string | null; rows: ReferenceRow[] }

const ids = ['metals', 'crypto', 'offHours']
const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))

/** Only well-formed rows are kept; a group the server could not answer stays in the list as unavailable and shows nothing. */
export function parseReferenceQuotes(data: unknown): ReferenceGroup[] {
  if (!isRecord(data) || !Array.isArray(data.groups)) throw new Error('Invalid reference quotes')
  return data.groups.flatMap((group): ReferenceGroup[] => {
    if (!isRecord(group) || !ids.includes(String(group.id)) || typeof group.label !== 'string' || typeof group.source !== 'string'
      || !['live', 'stale', 'unavailable'].includes(String(group.status)) || !Array.isArray(group.rows)) return []
    const rows = group.rows.flatMap((row): ReferenceRow[] => isRecord(row) && typeof row.symbol === 'string' && typeof row.name === 'string'
      && isNumber(row.price) && row.price > 0 && (row.currency === 'USD' || row.currency === 'KRW') && isTime(row.observedAt)
      ? [{ symbol: row.symbol, name: row.name, price: row.price, changePercent: isNumber(row.changePercent) ? row.changePercent : null,
        currency: row.currency, unit: typeof row.unit === 'string' ? row.unit : null, observedAt: row.observedAt }] : [])
    return [{ id: group.id as ReferenceGroup['id'], label: group.label, source: group.source, status: group.status as ReferenceGroup['status'],
      collectedAt: isTime(group.collectedAt) ? group.collectedAt : null, rows: group.status === 'unavailable' ? [] : rows }]
  })
}

export function formatReferencePrice(row: Pick<ReferenceRow, 'price' | 'currency'>) {
  const digits = row.currency === 'KRW' ? 0 : row.price >= 1 ? 2 : 4
  return (row.currency === 'USD' ? '$' : '') + row.price.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + (row.currency === 'KRW' ? '원' : '')
}
