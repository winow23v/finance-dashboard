// The member's investment challenges. The database is the only source: nothing here is written to browser storage, a write is
// shown only after the server confirmed it, and a failed read is never presented as "no challenge".
import { fetchForMember, memberDataEpoch } from './memberTransport.ts'
import { onMemberDataReset } from './requestCache.ts'
import { ChallengeError, isCancelledEntry, parseChallenge, type Challenge, type ChallengeMarkets, type ChallengeSessions, type ChallengeView, type MarketWindow, type Offer } from './challenge.ts'

export type ChallengeState = { userId?: string; data?: ChallengeView; loading: boolean; failed: boolean; readAt: number }

const staleAfterMs = 20_000
let view: ChallengeState = { loading: false, failed: false, readAt: 0 }
let writes = 0
let pending: Promise<void> | undefined
let ticket = 0
const listeners = new Set<() => void>()
function publish(next: ChallengeState) { view = next; for (const listener of listeners) listener() }
onMemberDataReset(() => { pending = undefined; publish({ loading: false, failed: false, readAt: 0 }) })

export const challengeView = () => view
export function subscribeChallenge(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }

async function refusal(response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown; symbol?: string } | null
  return new ChallengeError(typeof body?.code === 'string' ? body.code : 'UNKNOWN', body?.symbol)
}

const phases = new Set(['pre', 'regular', 'after'])
function parseWindow(value: unknown): MarketWindow | null {
  const item = value as Partial<Record<keyof MarketWindow, unknown>> | null
  if (!item || typeof item !== 'object') return null
  const text = (entry: unknown) => typeof entry === 'string' && Number.isFinite(Date.parse(entry)) ? entry : null
  return { phase: typeof item.phase === 'string' && phases.has(item.phase) ? item.phase as MarketWindow['phase'] : null, known: item.known === true,
    closesAt: text(item.closesAt), nextOpen: text(item.nextOpen) }
}
function parseSessions(value: unknown): ChallengeSessions | null {
  const item = value as { KR?: unknown; US?: unknown } | null
  const kr = parseWindow(item?.KR), us = parseWindow(item?.US)
  return kr && us ? { KR: kr, US: us } : null
}

function parseView(body: Record<string, unknown>): ChallengeView {
  if (!Array.isArray(body.amounts) || !Array.isArray(body.offers) || !Array.isArray(body.history) || typeof body.serverTime !== 'string') throw new Error('Invalid challenge view')
  return { serverTime: body.serverTime, sessions: parseSessions(body.sessions), amounts: body.amounts as number[], defaultAmount: Number(body.defaultAmount) || 1_000_000, defaultWeeks: Number(body.defaultWeeks) || 2,
    offers: body.offers as Offer[], remaining: (body.remaining as ChallengeView['remaining']) ?? null, trading: { quotes: (body.trading as { quotes?: boolean } | undefined)?.quotes === true,
      reason: (body.trading as { reason?: string } | undefined)?.reason === 'not-permitted' ? 'not-permitted' : null },
    current: body.current ? parseChallenge(body.current) : null, history: (body.history as unknown[]).map(parseChallenge) }
}

export function loadChallenge(userId: string, force = false): Promise<void> {
  if (view.userId !== userId) { pending = undefined; publish({ userId, loading: false, failed: false, readAt: 0 }) }
  if (pending) return pending
  if (!force && view.data && !view.failed && Date.now() - view.readAt < staleAfterMs) return Promise.resolve()
  const epoch = memberDataEpoch()
  const started = writes
  publish({ ...view, loading: true })
  const mine = ++ticket
  const request = (async () => {
    try {
      const response = await fetchForMember(userId, '/api/v1/challenge', { method: 'GET' })
      if (!response.ok) throw await refusal(response)
      const data = parseView(await response.json() as Record<string, unknown>)
      if (epoch !== memberDataEpoch() || mine !== ticket) return
      pending = undefined
      if (started !== writes) { publish({ ...view, loading: false }); return loadChallenge(userId, true) }
      publish({ userId, data, loading: false, failed: false, readAt: Date.now() })
    } catch {
      if (epoch !== memberDataEpoch() || mine !== ticket) return
      pending = undefined
      publish({ ...view, loading: false, failed: true })
    }
  })()
  pending = request
  return request
}

async function write(userId: string, path: string, body: unknown): Promise<Challenge> {
  const epoch = memberDataEpoch()
  try {
    const response = await fetchForMember(userId, '/api/v1/challenge' + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    if (!response.ok) throw await refusal(response)
    const next = parseChallenge((await response.json() as Record<string, unknown>).challenge)
    if (epoch === memberDataEpoch() && view.userId === userId && view.data) {
      writes++
      const finished = next.status === 'completed' || next.status === 'abandoned'
      const current = view.data.current
      // The answer for a challenge the screen has since replaced, or one older than what it shows, is dropped.
      if (!(current && current.id === next.id && next.revision < current.revision)) {
        publish({ ...view, data: { ...view.data,
          current: finished ? null : next,
          history: finished && !isCancelledEntry(next) ? [{ ...next, trades: [] }, ...view.data.history.filter(item => item.id !== next.id)] : view.data.history } })
      }
    }
    // The remaining trading days come with the read, not with the write's answer.
    if (path === '' && epoch === memberDataEpoch()) { pending = undefined; void loadChallenge(userId, true) }
    return next
  } catch (error) {
    // Refused, or unknown whether it arrived: read what is stored before the member decides anything.
    if (epoch === memberDataEpoch()) { pending = undefined; void loadChallenge(userId, true) }
    throw error instanceof ChallengeError ? error : new ChallengeError('UNKNOWN')
  }
}

/** `requestId` identifies one intent: sending it again starts / records nothing more. */
export const joinChallenge = (userId: string, requestId: string, weeks: number, markets: ChallengeMarkets, amount: number) =>
  write(userId, '', { requestId, weeks, markets, amount })
export const tradeChallenge = (userId: string, challenge: Challenge, requestId: string,
  trade: { market: 'KR' | 'US'; exchange: string; symbol: string; name?: string; side: 'buy' | 'sell'; quantity: number; memo?: string }) =>
  write(userId, '/' + challenge.id + '/trades', { requestId, ...trade })
export const abandonChallenge = (userId: string, challenge: Challenge) =>
  write(userId, '/' + challenge.id + '/abandon', { revision: challenge.revision, confirm: true })

/** Trades of a finished challenge (the list carries summaries only). */
export async function readChallengeDetail(userId: string, id: string): Promise<Challenge> {
  const response = await fetchForMember(userId, '/api/v1/challenge/' + id, { method: 'GET' })
  if (!response.ok) throw await refusal(response)
  return parseChallenge((await response.json() as Record<string, unknown>).challenge)
}
