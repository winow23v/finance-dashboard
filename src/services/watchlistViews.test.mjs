import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultView, groupByNames } from './watchlistViews.ts'

test('themes lead only without official codes, a usable saved view wins, and nothing means the plain list', () => {
  assert.equal(defaultView({ theme: 2, category: 3, official: 0 }), 'theme')
  assert.equal(defaultView({ theme: 2, category: 3, official: 4 }), 'category')
  assert.equal(defaultView({ theme: 0, category: 0, official: 0 }), 'all')
  assert.equal(defaultView({ theme: 2, category: 3, official: 4 }, 'official'), 'official')
  assert.equal(defaultView({ theme: 2, category: 3, official: 0 }, 'official'), 'theme')
  assert.equal(defaultView({ theme: 2, category: 3, official: 4 }, 'nonsense'), 'category')
})
test('unclassified names are counted, not pooled into a group', () => {
  const { groups, unclassified } = groupByNames(['a', 'b', 'c'], key => key === 'a' ? ['AI', '서버'] : key === 'b' ? ['AI'] : [])
  assert.deepEqual(groups, [{ name: 'AI', keys: ['a', 'b'] }, { name: '서버', keys: ['a'] }])
  assert.equal(unclassified, 1)
})
