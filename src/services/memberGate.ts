// Decides what the member gate does with the result of one /api/v1/session check (pure, unit tested).
// A signed-in approved member keeps the dashboard through a failed or slow check. Only a definite answer removes it:
// 401 (the session is gone) or a status other than "approved".
export type GateSession = { userId: string; status: string }
export type GateOutcome = { ok: true; session: GateSession } | { ok: false; httpStatus?: number }
export type GateDecision<S extends GateSession> = {
  member: S | undefined
  invalidate: boolean // true: drop cached member data and abort requests of the old session
  error: '' | 'session' | 'unavailable'
}

export function decideGate<S extends GateSession>(current: S | undefined, outcome: GateOutcome & { session?: S }): GateDecision<S> {
  if (outcome.ok) {
    const session = outcome.session as S
    return { member: session, invalidate: session.status !== 'approved', error: '' }
  }
  if (outcome.httpStatus === 401) return { member: undefined, invalidate: true, error: 'session' }
  if (current?.status === 'approved') return { member: current, invalidate: false, error: '' }
  return { member: undefined, invalidate: true, error: 'unavailable' }
}
