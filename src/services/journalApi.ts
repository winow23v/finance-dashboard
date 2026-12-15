// The member's investment journal. The database is the only source: nothing here is written to browser storage, and a write
// is shown only after the server confirmed it. An entry may stand alone or point at one trade; the trade is never changed.
import { fetchForMember } from './memberTransport.ts'

export type JournalKind = 'real' | 'paper' | 'challenge'
export const journalKinds: Record<JournalKind, string> = { real: '실전', paper: '모의', challenge: '챌린지' }
export const journalTextFields = [
  ['reason', '매수·매도 이유'], ['strategy', '투자 전략'], ['plan', '거래 전 계획'], ['review', '거래 후 복기'], ['signalBasis', '판단 근거·투자 신호'], ['note', '자유 메모'],
] as const
export type JournalTextField = typeof journalTextFields[number][0]

export type JournalEntry = {
  id: string; revision: number; accountKind: JournalKind; basisDate: string; title?: string; tradeId?: string
  market?: 'KR' | 'US'; exchange?: string; symbol?: string; stockName?: string; tags: string[]; createdAt: string; updatedAt: string
} & Partial<Record<JournalTextField, string>>

/** What the member writes. Every text is optional, but an entry needs at least one. */
export type JournalDraft = {
  accountKind: JournalKind; basisDate: string; title: string; tradeId?: string
  stock?: { market: 'KR' | 'US'; exchange: string; symbol: string; name: string }; tags: string[]
} & Record<JournalTextField, string>
export type JournalFilter = { accountKind?: JournalKind; q?: string; tag?: string; symbol?: string; from?: string; to?: string; tradeId?: string; offset?: number }
export type JournalPage = { entries: JournalEntry[]; total: number; hasMore: boolean }

export class JournalError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

export function journalMessage(error: unknown): string {
  switch (error instanceof JournalError ? error.code : 'UNKNOWN') {
    case 'EMPTY_ENTRY': return '제목이나 내용을 한 줄 이상 입력해 주세요.'
    case 'INVALID_ENTRY': return '입력 내용을 확인해 주세요. 제목은 120자, 각 내용은 2,000자, 태그는 8개(각 20자)까지입니다.'
    case 'FUTURE_DATE': return '기준일은 오늘 이전 날짜여야 합니다.'
    case 'TRADE_NOT_FOUND': return '연결하려는 거래를 찾을 수 없습니다. 본인의 해당 계좌 거래만 연결할 수 있습니다.'
    case 'ENTRY_NOT_FOUND': return '일지가 이미 삭제되었거나 바뀌었습니다. 목록을 다시 불러와 주세요.'
    case 'REVISION_CONFLICT': return '다른 기기에서 이 일지가 수정되었습니다. 목록을 다시 불러온 뒤 확인해 주세요.'
    case 'REQUEST_CHANGED': return '같은 저장 요청에 다른 내용이 들어 있어 저장하지 않았습니다. 목록을 새로 불러와 확인해 주세요.'
    case 'REQUEST_REUSED': return '삭제된 일지의 저장 요청입니다. 새 일지로 다시 작성해 주세요.'
    case 'JOURNAL_LIMIT': return '저장할 수 있는 일지 수(2,000건)를 넘었습니다. 오래된 일지를 정리해 주세요.'
    case 'MEMBER_RATE_LIMITED': return '요청이 많습니다. 잠시 후 다시 시도해 주세요.'
    case 'JOURNAL_UNAVAILABLE': return '일지 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    default: return '저장 여부를 확인하지 못했습니다. 입력한 내용은 그대로 두었으니 다시 저장해 주세요. 같은 요청은 중복 저장되지 않습니다.'
  }
}

const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const optional = (value: unknown) => typeof value === 'string' && value ? value : undefined

export function parseEntry(value: unknown): JournalEntry {
  const item = value as Record<string, unknown> | null
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !Number.isSafeInteger(item.revision) || !isDate(item.basisDate)
    || !['real', 'paper', 'challenge'].includes(item.accountKind as string) || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string') throw new Error('Invalid journal entry')
  const tags = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === 'string') : []
  const market = item.market === 'KR' || item.market === 'US' ? item.market : undefined
  return {
    id: item.id, revision: item.revision as number, accountKind: item.accountKind as JournalKind, basisDate: item.basisDate, title: optional(item.title), tradeId: optional(item.tradeId),
    ...(market && { market, exchange: optional(item.exchange), symbol: optional(item.symbol), stockName: optional(item.stockName) }),
    ...Object.fromEntries(journalTextFields.map(([key]) => [key, optional(item[key])])), tags, createdAt: item.createdAt, updatedAt: item.updatedAt,
  } as JournalEntry
}

export function parsePage(value: unknown): JournalPage {
  const body = value as { entries?: unknown; total?: unknown; hasMore?: unknown } | null
  if (!body || !Array.isArray(body.entries) || !Number.isSafeInteger(body.total)) throw new Error('Invalid journal page')
  return { entries: body.entries.map(parseEntry), total: body.total as number, hasMore: body.hasMore === true }
}

/** The body the server takes. Empty texts are sent as null so a cleared field is really cleared. */
export function entryBody(draft: JournalDraft) {
  const text = (value: string) => value.trim() || null
  return {
    accountKind: draft.accountKind, basisDate: draft.basisDate, title: text(draft.title), tradeId: draft.tradeId ?? null,
    ...(draft.tradeId ? {} : draft.stock ? { market: draft.stock.market, exchange: draft.stock.exchange, symbol: draft.stock.symbol, stockName: draft.stock.name.slice(0, 120) } : {}),
    ...Object.fromEntries(journalTextFields.map(([key]) => [key, text(draft[key])])),
    tags: [...new Set(draft.tags.map(tag => tag.trim()).filter(Boolean))].slice(0, 8),
  }
}

async function refusal(response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown } | null
  return new JournalError(typeof body?.code === 'string' ? body.code : 'UNKNOWN')
}
/** Only a refusal the server decided on means nothing was recorded. Anything else (no answer, a gateway error) may have been recorded. */
export const outcomeUnknown = (error: unknown) => !(error instanceof JournalError) || ['UNKNOWN', 'JOURNAL_UNAVAILABLE'].includes(error.code)

export async function listJournal(userId: string, filter: JournalFilter, signal?: AbortSignal): Promise<JournalPage> {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) if (value !== undefined && value !== '' && value !== 0) query.set(key, String(value))
  const response = await fetchForMember(userId, '/api/v1/journal' + (query.size ? '?' + query : ''), { method: 'GET', signal })
  if (!response.ok) throw await refusal(response)
  return parsePage(await response.json())
}

async function save(userId: string, method: string, path: string, body: unknown): Promise<JournalEntry> {
  const response = await fetchForMember(userId, '/api/v1/journal' + path, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
  if (!response.ok) throw await refusal(response)
  return parseEntry(((await response.json()) as { entry?: unknown }).entry)
}
// `requestId` identifies one intent: sending it again records nothing more.
type Body = ReturnType<typeof entryBody>
const post = (userId: string, requestId: string, entry: Body) => save(userId, 'POST', '', { requestId, entry })
const patch = (userId: string, entry: JournalEntry, body: Body) => save(userId, 'PATCH', '/' + entry.id, { revision: entry.revision, entry: body })
export const createEntry = (userId: string, requestId: string, draft: JournalDraft) => post(userId, requestId, entryBody(draft))
export const updateEntry = (userId: string, entry: JournalEntry, draft: JournalDraft) => patch(userId, entry, entryBody(draft))
export async function deleteEntry(userId: string, entry: JournalEntry): Promise<void> {
  const response = await fetchForMember(userId, `/api/v1/journal/${entry.id}?revision=${entry.revision}`, { method: 'DELETE' })
  if (!response.ok) throw await refusal(response)
}

/** One new entry's save intent. `sent` is a create whose answer never arrived (the server may hold it); `created` is the confirmed entry. */
export type PendingCreate = { requestId: string; sent?: Body; created?: JournalEntry; createdBody?: string }

/**
 * Saves a new entry without losing edits made after a lost answer. It throws whenever a step is unconfirmed; the caller keeps the
 * form open and this state, so the next attempt continues from what is known.
 * - Same content: the same request id is sent again, and the server answers with the entry it already made.
 * - Changed content after an unconfirmed create: that first create is confirmed (same id, same content), then the change is an update.
 */
export async function saveNewEntry(userId: string, pending: PendingCreate, draft: JournalDraft): Promise<JournalEntry> {
  const want = entryBody(draft)
  const wantText = JSON.stringify(want)
  if (!pending.created && pending.sent && JSON.stringify(pending.sent) !== wantText) {
    try {
      pending.created = await post(userId, pending.requestId, pending.sent)
      pending.createdBody = JSON.stringify(pending.sent)
      pending.sent = undefined
    } catch (error) {
      if (outcomeUnknown(error)) throw error
      pending.sent = undefined // refused: it was never recorded, so the new content is a first save
    }
  }
  if (!pending.created) {
    pending.sent = want
    try {
      const entry = await post(userId, pending.requestId, want)
      pending.created = entry; pending.createdBody = wantText; pending.sent = undefined
      return entry
    } catch (error) {
      if (!outcomeUnknown(error)) pending.sent = undefined
      throw error
    }
  }
  if (pending.createdBody === wantText) return pending.created
  pending.created = await patch(userId, pending.created, want)
  pending.createdBody = wantText
  return pending.created
}
