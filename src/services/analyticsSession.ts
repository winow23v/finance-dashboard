import type { ConsentState } from './analytics.ts'

export type ConsentAnswer = { state: ConsentState; revision: number }
export type ConsentView = { state: ConsentState; saving: boolean; error: string }

/** How long a stored answer is trusted while collecting. With the check timer, a withdrawal made elsewhere takes effect
 *  within a minute. */
export const recheckMs = 55_000
export const checkEveryMs = 5_000
export const saveFailed = '선택을 저장하지 못해 이용 통계를 수집하지 않습니다. 설정에서 다시 시도해 주세요.'
export const withdrawFailed = '철회를 서버에 저장하지 못했습니다. 이 브라우저에서는 수집하지 않으며 저장을 다시 시도합니다. 다른 기기에는 아직 반영되지 않았을 수 있습니다.'

type Ports = {
  /** Reads the stored answer, or saves a choice. A failure is `unavailable`, never a rejection. */
  ask: (choice?: { granted: boolean; revision: number }) => Promise<ConsentAnswer>
  ga: { start: () => void; pause: () => void; stop: () => void; page: (page: string) => void; forget: () => void }
  /** A withdrawal that has not reached the server keeps this browser off. The mark names that one withdrawal. */
  withdrawn: { get: () => string | null; set: (mark: string | null) => void }
  now: () => number
  change: (view: ConsentView) => void
}

/** The consent state of one signed-in account. Nothing is collected unless the stored answer is a recent "granted". */
export function createConsentSession({ ask, ga, withdrawn, now, change }: Ports) {
  let view: ConsentView = { state: 'unknown', saving: false, error: '' }
  let revision = 0
  let checked = 0
  let page = ''
  // Every newer decision raises this, so an answer that was already on its way is ignored.
  let sequence = 0
  let verifying = false
  // Kept in memory as well: browser storage may refuse the write.
  let refused = false
  // A withdrawal the server has not stored yet; it is sent again until it is.
  let unsaved = false
  // The mark of the pending withdrawal as browser storage holds it (null if storage refused it). Once it is gone or
  // replaced, another tab has settled it or made a later choice.
  let mark: string | null = null
  const settle = () => { if (mark !== null && withdrawn.get() === mark) withdrawn.set(null) }
  const update = (patch: Partial<ConsentView>) => { view = { ...view, ...patch }; change(view) }
  const stale = () => now() - checked >= recheckMs

  function apply(answer: ConsentAnswer) {
    const state = refused || withdrawn.get() !== null ? 'denied' : answer.state
    revision = answer.revision
    if (state === 'granted') {
      checked = now()
      ga.start()
      ga.page(page)
    } else {
      ga.stop()
      if (state === 'denied' || state === 'unanswered') ga.forget()
    }
    update({ state })
  }

  async function resend() {
    checked = now()
    const request = sequence
    // Another tab has stored this withdrawal, or a later choice: sending the old one again could undo that choice.
    if (mark !== null && withdrawn.get() !== mark) {
      unsaved = refused = false
      mark = null
      update({ error: '' })
      const current = await ask()
      if (request === sequence) apply(current)
      return
    }
    const answer = await ask({ granted: false, revision })
    if (request !== sequence || answer.state !== 'denied') return
    unsaved = false
    settle()
    revision = answer.revision
    update({ error: '' })
  }

  // Nothing is sent while the answer is being read again.
  async function verify() {
    if (verifying || view.saving) return
    verifying = true
    ga.pause()
    const request = sequence
    const answer = await ask()
    verifying = false
    if (request === sequence) apply(answer)
  }

  return {
    async load() {
      const request = ++sequence
      const answer = await ask()
      if (request !== sequence) return
      apply(answer)
      const pending = withdrawn.get()
      if (pending === null) return
      mark = pending
      // Already stored: nothing left to send. Otherwise send it now, or on a later check if the store is unreachable.
      if (answer.state === 'denied') { settle(); return }
      unsaved = true
      if (answer.state === 'unavailable') checked = now()
      else await resend()
    },
    page(next: string) {
      page = next
      if (view.state !== 'granted' || view.saving) return
      if (stale() || verifying) void verify()
      else ga.page(page)
    },
    /** Called on a timer and when the tab comes back. */
    check() {
      if (!stale() || view.saving) return
      if (view.state === 'granted') void verify()
      else if (unsaved) void resend()
    },
    async choose(granted: boolean) {
      if (view.saving) return
      const request = ++sequence
      update({ saving: true, error: '' })
      // Withdrawal takes effect before the server is told; agreement only after it is stored.
      if (!granted) {
        refused = true
        withdrawn.set(now() + '-' + Math.random().toString(36).slice(2))
        mark = withdrawn.get()
        ga.stop()
        ga.forget()
        update({ state: 'denied' })
      }
      const wanted = granted ? 'granted' : 'denied'
      let answer = await ask({ granted, revision })
      const saved = answer.state === wanted
      // Refused or lost: read what is stored now, so the screen and the next attempt start from it.
      if (!saved) answer = await ask()
      if (request !== sequence) { update({ saving: false }); return }
      // Judged by what the server holds, not by what this screen already shows.
      const stored = answer.state === wanted
      unsaved = !granted && !stored
      if (stored) {
        refused = false
        // An agreement is the latest choice and clears any mark; a withdrawal clears only its own.
        if (granted) withdrawn.set(null)
        else settle()
      }
      update({ saving: false })
      apply(answer)
      if (!stored) {
        checked = now()
        update({ error: granted ? saveFailed : withdrawFailed })
      }
    },
    /** Another tab of this browser withdrew. */
    remoteWithdrawn() {
      sequence++
      refused = true
      ga.stop()
      ga.forget()
      update({ state: 'denied' })
    },
    dispose() {
      sequence++
      ga.stop()
      ga.forget()
    },
  }
}
