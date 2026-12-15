import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEveryMs, createConsentSession, recheckMs, withdrawFailed } from './analyticsSession.ts'

const tick = () => new Promise(done => setImmediate(done))

// A server holding one record, and answers that can be held back to force an order.
function setup(stored = { granted: null, revision: 0 }, { flag = false, readOnly = false, writeFails = false, shared } = {}) {
  // `shared` puts a second tab on the same server and browser storage.
  const world = shared ?? { server: { ...stored }, mark: flag ? 'earlier' : null }
  const { server } = world
  const answer = () => ({ state: server.granted === null ? 'unanswered' : server.granted ? 'granted' : 'denied', revision: server.revision })
  const log = []
  let time = 1_000_000, held = null, offline = false, view
  let collecting = false, refusesWrites = writeFails
  const apply = choice => {
    if (choice && (!choice.granted || choice.revision === server.revision)) Object.assign(server, { granted: choice.granted, revision: server.revision + 1 })
    else if (choice) return { state: 'unavailable', revision: 0 }
    return answer()
  }
  const session = createConsentSession({
    ask: choice => {
      if (offline) return Promise.resolve({ state: 'unavailable', revision: 0 })
      if (choice && refusesWrites) return Promise.resolve({ state: 'unavailable', revision: 0 })
      if (held) return new Promise(done => held.push(() => done(apply(choice))))
      return Promise.resolve(apply(choice))
    },
    ga: {
      start: () => { collecting = true },
      pause: () => { collecting = false },
      stop: () => { collecting = false },
      page: page => { if (collecting) log.push(page) },
      forget: () => log.push('forget'),
    },
    withdrawn: { get: () => world.mark, set: value => { if (!readOnly) world.mark = value } },
    now: () => time,
    change: next => { view = next },
  })
  return { session, server, log, writable: () => { refusesWrites = false }, settledElsewhere: () => { world.mark = null }, world, hold: () => (held = []), release: async () => { const run = held; held = null; run.forEach(go => go()); await tick() },
    later: () => { time += recheckMs }, offline: value => { offline = value },
    get view() { return view }, get collecting() { return collecting }, get withdrawn() { return world.mark !== null } }
}

test('nothing is collected before the stored answer, and only "granted" starts it', async () => {
  for (const [stored, state] of [[{ granted: null, revision: 0 }, 'unanswered'], [{ granted: false, revision: 1 }, 'denied'], [{ granted: true, revision: 1 }, 'granted']]) {
    const t = setup(stored)
    t.session.page('overview')
    assert.equal(t.collecting, false)
    await t.session.load()
    assert.equal(t.view.state, state)
    assert.equal(t.collecting, state === 'granted')
    assert.equal(t.log.includes('overview'), state === 'granted')
  }
})

test('a late agreement does not undo a withdrawal saved in the meantime', async () => {
  const t = setup()
  await t.session.load()
  t.hold()
  const agreeing = t.session.choose(true)
  // Another tab (or device) saves a refusal before the delayed agreement is stored.
  Object.assign(t.server, { granted: false, revision: 1 })
  t.session.remoteWithdrawn()
  await t.release()
  await agreeing
  assert.equal(t.server.granted, false)
  assert.equal(t.collecting, false)
  assert.equal(t.view.state, 'denied')
  assert.equal(t.view.saving, false)
})

test('a refused agreement shows what is stored and collects nothing', async () => {
  const t = setup()
  await t.session.load()
  Object.assign(t.server, { granted: false, revision: 1 })
  await t.session.choose(true)
  assert.equal(t.view.state, 'denied')
  assert.equal(t.collecting, false)
  assert.ok(t.view.error)
  // The retry starts from the stored revision.
  await t.session.choose(true)
  assert.equal(t.collecting, true)
  assert.equal(t.view.error, '')
})

test('a withdrawal made elsewhere stops this screen before anything more is sent', async () => {
  for (const act of [t => t.session.page('portfolio'), t => t.session.check()]) {
    const t = setup({ granted: true, revision: 1 })
    t.session.page('overview')
    await t.session.load()
    Object.assign(t.server, { granted: false, revision: 2 })
    t.later()
    act(t)
    assert.equal(t.collecting, false, 'paused while reading')
    await tick()
    assert.equal(t.view.state, 'denied')
    assert.deepEqual(t.log, ['overview', 'forget'])
  }
})

test('a confirmed recheck resumes and then reports the current screen; a fresh answer asks nothing', async () => {
  const t = setup({ granted: true, revision: 1 })
  t.session.page('overview')
  await t.session.load()
  t.session.page('market')
  assert.deepEqual(t.log, ['overview', 'market'])
  t.later()
  t.session.page('economy')
  await tick()
  assert.equal(t.collecting, true)
  assert.deepEqual(t.log, ['overview', 'market', 'economy'])
})

test('a failed withdrawal keeps this browser off; an unreadable store collects nothing', async () => {
  const t = setup({ granted: true, revision: 1 })
  await t.session.load()
  t.offline(true)
  await t.session.choose(false)
  assert.equal(t.collecting, false)
  assert.equal(t.view.state, 'denied')
  assert.equal(t.withdrawn, true)
  const next = setup({ granted: true, revision: 1 }, { flag: true })
  await next.session.load()
  assert.equal(next.collecting, false)
  const unreadable = setup({ granted: true, revision: 1 })
  unreadable.offline(true)
  await unreadable.session.load()
  assert.equal(unreadable.view.state, 'unavailable')
  assert.equal(unreadable.collecting, false)
})

test('sign-out stops collection, removes the cookie and ignores answers still on their way', async () => {
  const t = setup({ granted: true, revision: 1 })
  t.hold()
  const loading = t.session.load()
  t.session.dispose()
  await t.release()
  await loading
  assert.equal(t.collecting, false)
  assert.deepEqual(t.log, ['forget'])
})

test('an unsaved withdrawal stays off without browser storage, says so and is sent again', async () => {
  const t = setup({ granted: true, revision: 1 }, { readOnly: true, writeFails: true })
  t.session.page('overview')
  await t.session.load()
  await t.session.choose(false)
  assert.equal(t.collecting, false)
  assert.equal(t.view.state, 'denied')
  assert.equal(t.view.error, withdrawFailed)
  assert.equal(t.server.granted, true)
  t.writable()
  t.later()
  t.session.check()
  await tick()
  assert.equal(t.server.granted, false)
  assert.equal(t.view.error, '')
  assert.equal(t.collecting, false)
})

test('a withdrawal left over from an earlier visit is sent when the account is read again', async () => {
  const t = setup({ granted: true, revision: 1 }, { flag: true })
  await t.session.load()
  assert.equal(t.server.granted, false)
  assert.equal(t.withdrawn, false)
  assert.equal(t.collecting, false)
})

test('the timer rechecks within a minute of the last answer', () => {
  assert.ok(recheckMs + checkEveryMs <= 60_000)
})

test('an old withdrawal is not sent again once another tab has stored it and the member agreed again', async () => {
  const t = setup({ granted: true, revision: 1 }, { writeFails: true })
  await t.session.load()
  await t.session.choose(false)
  // Another tab of this browser stores the withdrawal (clearing the mark), and the member then agrees there.
  t.settledElsewhere()
  Object.assign(t.server, { granted: true, revision: 3 })
  t.writable()
  t.later()
  t.session.check()
  await tick()
  assert.deepEqual(t.server, { granted: true, revision: 3 })
  assert.equal(t.view.state, 'granted')
  assert.equal(t.view.error, '')
})

test('a late answer to an earlier withdrawal does not discard a newer one that is still unsaved', async () => {
  const a = setup({ granted: true, revision: 1 }, { writeFails: true })
  await a.session.load()
  const b = setup(undefined, { shared: a.world })
  await b.session.load()
  // B stores a withdrawal, but its answer is held back.
  b.hold()
  const earlier = b.session.choose(false)
  // Meanwhile the member agrees elsewhere, then withdraws in A and that save fails.
  Object.assign(a.server, { granted: true, revision: 5 })
  a.world.mark = null
  await a.session.load()
  await a.session.choose(false)
  const pending = a.world.mark
  await b.release()
  await earlier
  assert.equal(a.world.mark, pending, 'B cleared only its own mark')
  Object.assign(a.server, { granted: true, revision: 7 })
  a.writable()
  a.later()
  a.session.check()
  await tick()
  assert.equal(a.server.granted, false)
  assert.equal(a.collecting, false)
})

test('a leftover withdrawal is still sent after the first read fails', async () => {
  const t = setup({ granted: true, revision: 1 }, { flag: true })
  t.offline(true)
  await t.session.load()
  assert.equal(t.collecting, false)
  t.offline(false)
  t.later()
  t.session.check()
  await tick()
  assert.equal(t.server.granted, false)
  assert.equal(t.withdrawn, false)
  assert.equal(t.collecting, false)
})

test('a leftover withdrawal is sent even when the store already says denied, so a late agreement is refused', async () => {
  // Another device read revision 3 and agreed; that request is still on its way.
  const other = setup({ granted: false, revision: 3 })
  await other.session.load()
  other.hold()
  const agreeing = other.session.choose(true)
  other.world.mark = 'earlier' // this browser's unsent withdrawal
  const here = setup(undefined, { shared: other.world })
  await here.session.load()
  await other.release()
  await agreeing
  assert.equal(here.server.granted, false)
  assert.equal(here.withdrawn, false)
})
