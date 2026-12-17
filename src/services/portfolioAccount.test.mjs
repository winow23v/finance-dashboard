import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstAccount, rememberAccount, rememberedAccount } from './portfolioAccount.ts'

test('the last used tab is kept per member and nothing else is stored', () => {
  const data = new Map()
  globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, String(value)) }
  assert.equal(rememberedAccount('a'), undefined)
  rememberAccount('a', 'paper'); rememberAccount('b', 'real')
  assert.equal(rememberedAccount('a'), 'paper')
  assert.equal(rememberedAccount('b'), 'real')
  assert.deepEqual([...data], [['finance.portfolio.account.a', 'paper'], ['finance.portfolio.account.b', 'real']])
  data.set('finance.portfolio.account.a', 'sample')
  assert.equal(rememberedAccount('a'), undefined)
})

test('without a choice the practice account is first until a real trade exists', () => {
  assert.equal(firstAccount(0), 'paper')
  assert.equal(firstAccount(3), 'real')
})
