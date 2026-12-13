import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { applyChange, chunk, createChangeQueue, createWatchlistChanges, isCancellation, missingItems, revertChange } from './watchlistMutations.ts'

const kr = symbol => ({ market: 'KR', exchange: 'XKRX', symbol })
const names = list => list.map(item => item.symbol)

test('add and remove change only the touched item and report how to undo it', () => {
  const start = [kr('005930'), kr('000660'), kr('035420')]
  const added = applyChange(start, 'add', kr('373220'))
  assert.deepEqual(names(added.list), ['005930', '000660', '035420', '373220'])
  assert.deepEqual(names(start), ['005930', '000660', '035420'], 'the input list is not mutated')
  const removed = applyChange(start, 'remove', kr('000660'))
  assert.deepEqual(names(removed.list), ['005930', '035420'])
  assert.equal(removed.revert.index, 1)
  assert.equal(applyChange(start, 'add', kr('005930')).revert, undefined, 'adding a present item is a no-op')
  assert.equal(applyChange(start, 'remove', kr('999999')).revert, undefined, 'removing an absent item is a no-op')
})

test('revert restores the original position and leaves other changes alone', () => {
  const start = [kr('005930'), kr('000660'), kr('035420')]
  const { list, revert } = applyChange(start, 'remove', kr('000660'))
  const meanwhile = applyChange(list, 'add', kr('373220')).list
  assert.deepEqual(names(revertChange(meanwhile, revert)), ['005930', '000660', '035420', '373220'])
  const added = applyChange(start, 'add', kr('373220'))
  const later = applyChange(added.list, 'remove', kr('005930')).list
  assert.deepEqual(names(revertChange(later, added.revert)), ['000660', '035420'])
  assert.deepEqual(names(revertChange(later, added.revert)), names(revertChange(revertChange(later, added.revert), added.revert)), 'reverting twice is harmless')
})

test('the queue sends in click order, ignores a second click on the same item and keeps going after a failure', async () => {
  const sent = []
  const gates = new Map()
  const queue = createChangeQueue((change, item) => new Promise((resolve, reject) => {
    gates.set(item.symbol, () => (item.symbol === '000660' ? reject(new Error('503')) : resolve()))
    sent.push(change + ':' + item.symbol)
  }))
  const settled = []
  assert.equal(queue.enqueue('add', kr('005930'), ok => settled.push(['005930', ok])), true)
  assert.equal(queue.enqueue('add', kr('005930'), () => assert.fail('duplicate must not settle')), false)
  assert.equal(queue.enqueue('add', kr('000660'), ok => settled.push(['000660', ok])), true)
  assert.equal(queue.enqueue('remove', kr('035420'), ok => settled.push(['035420', ok])), true)
  assert.equal(queue.size, 3)
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(sent, ['add:005930'], 'the next change waits for the previous one')
  gates.get('005930')()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(sent, ['add:005930', 'add:000660'])
  gates.get('000660')() // fails
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(sent, ['add:005930', 'add:000660', 'remove:035420'], 'a failed change does not block later ones')
  gates.get('035420')()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(settled, [['005930', true], ['000660', false], ['035420', true]])
  assert.equal(queue.size, 0)
  assert.equal(queue.enqueue('add', kr('005930'), () => {}), true, 'the item can be changed again once settled')
})

test('closing the queue drops waiting changes without calling the server or the callbacks', async () => {
  let calls = 0
  const queue = createChangeQueue(async () => { calls++ })
  let settled = 0
  queue.enqueue('add', kr('005930'), () => settled++)
  queue.enqueue('add', kr('000660'), () => settled++)
  queue.close()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(calls <= 1)
  assert.equal(settled, 0)
  assert.equal(queue.enqueue('add', kr('035420'), () => {}), false)
})

test('cancellation is recognised, a server failure is not', () => {
  assert.equal(isCancellation(new DOMException('x', 'AbortError')), true)
  assert.equal(isCancellation(new Error('Watchlist request failed: 503')), false)
})

test('only symbols without a stored quote are requested, in batches of at most 20', () => {
  const key = item => item.symbol
  const wanted = Array.from({ length: 45 }, (_, index) => kr(String(100000 + index)))
  const have = new Set(wanted.slice(0, 40).map(key))
  const todo = missingItems([...wanted, wanted[44]], have, key)
  assert.deepEqual(names(todo), names(wanted.slice(40)))
  assert.deepEqual(chunk(wanted, 20).map(batch => batch.length), [20, 20, 5])
  assert.deepEqual(missingItems(wanted, new Set(wanted.map(key)), key), [])
})

// An idempotent server (like the real one: insert-ignore-duplicates and filtered delete) and a hook-like session.
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function setup(initial = []) {
  const server = new Set(initial)
  const sent = [], reports = [], sends = [], loads = []
  let list = initial.map(kr), blocked = false, pending = new Set()
  const changes = createWatchlistChanges({
    read: () => list,
    write: next => { list = next },
    blocked: () => blocked,
    send: (change, item) => new Promise((resolve, reject) => {
      sent.push(change + ':' + item.symbol)
      const apply = () => { if (change === 'add') server.add(item.symbol); else server.delete(item.symbol) }
      sends.push({
        ok: () => { apply(); resolve() },
        lostResponse: () => { apply(); reject(new Error('timeout')) },
        notApplied: () => reject(new Error('503')),
      })
    }),
    // The answer is what the server held when the read was made, however late it arrives.
    load: () => new Promise((resolve, reject) => {
      const items = [...server].map(kr)
      loads.push({ answer: () => resolve(items), fail: () => reject(new Error('offline')) })
    }),
    pending: keys => { pending = keys },
    report: result => reports.push(result),
  })
  const settle = async (how = 'ok') => { await tick(); sends.shift()[how](); await tick() }
  const read = async (how = 'answer') => { await tick(); loads.shift()[how](); await tick() }
  return { changes, server, sent, reports, loads, settle, read, names: () => names(list), pending: () => pending,
    block: value => { blocked = value }, retry: () => reports.findLast(report => report.retry).retry() }
}

for (const [change, initial, after] of [['add', [], ['005930']], ['remove', ['005930'], []]]) {
  test(`${change} applied on the server but the response was lost: retry keeps it`, async () => {
    const s = setup(initial)
    s.changes.request(change, kr('005930'))
    await s.settle('lostResponse')
    await s.read()
    assert.deepEqual(s.names(), after)
    s.retry()
    await tick()
    assert.deepEqual(s.sent, [change + ':005930'], 'nothing is sent again')
    assert.deepEqual(s.names(), after)
    assert.equal(s.reports.at(-1).ok, true)
  })

  test(`${change} retried before the re-read answers repeats the same operation`, async () => {
    const s = setup(initial)
    s.changes.request(change, kr('005930'))
    await s.settle('lostResponse')
    assert.deepEqual(s.names(), initial, 'reverted while the server state is unknown')
    s.retry()
    await s.settle()
    await s.read() // the older read must not undo the retry
    assert.deepEqual(s.sent, [change + ':005930', change + ':005930'])
    assert.deepEqual(s.names(), after)
    assert.deepEqual([...s.server], after)
  })

  test(`${change} that never reached the server is retried normally`, async () => {
    const s = setup(initial)
    s.changes.request(change, kr('005930'))
    await s.settle('notApplied')
    await s.read()
    assert.deepEqual(s.names(), initial)
    s.retry()
    assert.deepEqual(s.names(), after, 'optimistic again')
    await s.settle()
    assert.deepEqual(s.sent, [change + ':005930', change + ':005930'])
    assert.deepEqual([...s.server], after)
  })
}

test('a stale retry never overrides a later choice for the same item', async () => {
  const s = setup()
  s.changes.request('add', kr('005930'))
  await s.settle('lostResponse')
  await s.read()
  const retry = s.reports.at(-1).retry
  s.changes.request('remove', kr('005930')) // the user takes it off again
  await s.settle()
  retry()
  await tick()
  assert.deepEqual(s.sent, ['add:005930', 'remove:005930'])
  assert.deepEqual(s.names(), [])
})

test('a change to another item does not cancel a retry, and a later import does', async () => {
  const s = setup()
  s.changes.request('add', kr('005930'))
  await s.settle('notApplied')
  await s.read()
  const retry = s.reports.at(-1).retry
  s.changes.request('add', kr('000660'))
  await s.settle()
  retry()
  await s.settle()
  assert.deepEqual([...s.server], ['000660', '005930'])
  s.changes.request('remove', kr('000660'))
  await s.settle('notApplied')
  s.changes.supersede([kr('000660')])
  s.reports.at(-1).retry()
  await tick()
  assert.equal(s.sent.at(-1), 'remove:000660')
  assert.equal(s.sent.length, 4)
})

test('a re-read that started before a newer change is thrown away', async () => {
  const s = setup()
  s.changes.request('add', kr('005930'))
  await s.settle('notApplied') // the read starts now, without 000660
  s.changes.request('add', kr('000660'))
  await s.settle() // queue already empty again when the old read answers
  await s.read()
  assert.deepEqual(s.names(), ['000660'])
  await s.read() // the read made after the newer change applies
  assert.deepEqual(s.names(), ['000660'])
  assert.equal(s.loads.length, 0)
})

test('a failure followed by a success for another item still ends with the server list', async () => {
  const s = setup()
  s.changes.request('add', kr('005930'))
  s.changes.request('add', kr('000660'))
  await s.settle('lostResponse')
  assert.equal(s.loads.length, 0, 'no read while another change is unfinished')
  await s.settle()
  await s.read()
  assert.deepEqual(s.names(), ['005930', '000660'])
})

test('a full load crossed by a change reads again', async () => {
  const s = setup()
  const mark = s.changes.mark()
  s.changes.request('add', kr('005930'))
  s.changes.loaded(mark)
  assert.equal(s.loads.length, 0)
  await s.settle()
  await s.read()
  assert.deepEqual(s.names(), ['005930'])
})

test('a double click is ignored while different items change together; blocked and closed send nothing', async () => {
  const s = setup()
  assert.equal(s.changes.request('add', kr('005930')), true)
  assert.equal(s.changes.request('remove', kr('005930')), false)
  assert.equal(s.changes.request('add', kr('000660')), true)
  assert.deepEqual([...s.pending()], ['KR:005930', 'KR:000660'])
  await s.settle()
  await s.settle('notApplied')
  await s.read()
  assert.deepEqual(s.names(), ['005930'])
  assert.equal(s.pending().size, 0)
  s.block(true)
  s.retry()
  assert.equal(s.changes.request('add', kr('035420')), false)
  s.block(false)
  s.changes.close()
  s.retry()
  await tick()
  assert.deepEqual(s.sent, ['add:005930', 'add:000660'])
})

test('the hook retries the original change and leaves guest toggling local', () => {
  const hook = readFileSync(new URL('./useWatchlist.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(hook, /toggleRef/)
  assert.match(hook, /createWatchlistChanges/)
  assert.match(hook, /if \(!userId\) \{\s+setGuest\(previous => existing/)
})
