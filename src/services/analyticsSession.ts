import type { ConsentState } from './analytics.ts'

export type ConsentAnswer = { state: ConsentState; revision: number }
export type ConsentView = { state: ConsentState; saving: boolean; error: string }

/** How long a stored answer is trusted while collecting, so a withdrawal made elsewhere takes effect within this. */
export const recheckMs = 60_000
export const saveFailed = '선택을 저장하지 못해 이용 통계를 수집하지 않습니다. 설정에서 다시 시도해 주세요.'

type Ports = {
  /** Reads the stored answer, or saves a choice. A failure is `unavailable`, never a rejection. */
  ask: (choice?: { granted: boolean; revision: number }) => Promise<ConsentAnswer>
  ga: { start: () => void; pause: () => void; stop: () => void; page: (page: string) => void; forget: () => void }
  /** A withdrawal that has not reached the server keeps this browser off. */
  withdrawn: { get: () => boolean; set: (value: boolean) => void }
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
  const update = (patch: Partial<ConsentView>) => { view = { ...view, ...patch }; change(view) }
  const stale = () => now() - checked >= recheckMs

  function apply(answer: ConsentAnswer) {
    const state = withdrawn.get() ? 'denied' : answer.state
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
      if (request === sequence) apply(answer)
    },
    page(next: string) {
      page = next
      if (view.state !== 'granted' || view.saving) return
      if (stale() || verifying) void verify()
      else ga.page(page)
    },
    /** Called on a timer and when the tab comes back. */
    check() {
      if (view.state === 'granted' && stale()) void verify()
    },
    async choose(granted: boolean) {
      if (view.saving) return
      const request = ++sequence
      update({ saving: true, error: '' })
      // Withdrawal takes effect before the server is told; agreement only after it is stored.
      if (!granted) { withdrawn.set(true); ga.stop(); ga.forget(); update({ state: 'denied' }) }
      const wanted = granted ? 'granted' : 'denied'
      let answer = await ask({ granted, revision })
      const saved = answer.state === wanted
      // Refused or lost: read what is stored now, so the screen and the next attempt start from it.
      if (!saved) answer = await ask()
      if (request !== sequence) { update({ saving: false }); return }
      if (saved) withdrawn.set(false)
      update({ saving: false })
      apply(answer)
      if (!saved && view.state !== wanted) update({ error: saveFailed })
    },
    /** Another tab of this browser withdrew. */
    remoteWithdrawn() {
      sequence++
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
