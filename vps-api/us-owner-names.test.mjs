import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createUsMaster } from './us-master-provider.mjs'

test('names come from the saved list only: no provider call, the English name where the Korean one is the ticker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'us-names-'))
  try {
    const file = join(dir, 'master.json')
    await writeFile(file, JSON.stringify({ version: 1, refreshedAt: '2020-01-01T00:00:00.000Z', namesComplete: true, items: [
      { symbol: 'AAPL', raw: 'AAPL', name: '애플', englishName: 'Apple', exchange: 'NASDAQ', type: 'STOCK' },
      { symbol: 'SPY', raw: 'SPY', name: 'SPY', englishName: 'SPDR S&P 500 ETF Trust', exchange: 'AMEX', type: 'ETF' },
      { symbol: 'ZZZZ', raw: 'ZZZZ', name: 'ZZZZ', englishName: null, exchange: 'NYSE', type: 'STOCK' }] }))
    const calls = []
    const call = name => async () => { calls.push(name); return [] }
    const master = createUsMaster({ file, toss: { enabled: true, configured: true, listedStocks: call('listedStocks'), stockInfos: call('stockInfos') } })
    assert.deepEqual(await master.names(['AAPL', 'SPY', 'ZZZZ', 'NONE']), { AAPL: '애플', SPY: 'SPDR S&P 500 ETF Trust' })
    await master.settled()
    assert.deepEqual(calls, [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})
