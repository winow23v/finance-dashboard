import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ksicDivision } from './ksic.ts'

test('industry codes map to their KSIC division; anything else stays unclassified', () => {
  assert.equal(ksicDivision('264'), '전자부품·컴퓨터·통신장비')
  assert.equal(ksicDivision('64992'), '금융')
  for (const code of [null, undefined, '', '9', '99999', 'abc']) assert.equal(ksicDivision(code), null)
})
