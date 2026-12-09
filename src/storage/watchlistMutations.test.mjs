import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyChange, chunk, createChangeQueue, isCancellation, missingItems, revertChange } from './watchlistMutations.ts'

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
