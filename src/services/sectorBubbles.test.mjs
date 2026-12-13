import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSectorBubbles, parseSectorStocks } from './sectorBubbles.ts'

const row = (id, tradingAmount, marketCapitalization) => ({ sectorId: id, name: id, changePercent: 1, tradingAmount, marketCapitalization })

test('keeps the biggest turnover sectors and never substitutes a missing market cap', () => {
  const result = parseSectorBubbles({ collectedAt: 'now', sectors: [row('a', 1, 5), row('b', 9, null), row('c', 3, 5), row('d', 2, 5)] }, 2)
  assert.deepEqual([result.sectors.map(item => item.sectorId), result.excluded], [['c', 'd'], 1])
  assert.throws(() => parseSectorBubbles({ sectors: [] }))
})

test('sector stocks keep only linkable rows and never invent a turnover', () => {
  assert.deepEqual(parseSectorStocks({ stocks: [{ symbol: '005930', name: '삼성전자', tradingAmount: 5 }, { symbol: 'AAPL', name: 'Apple' }, { symbol: '000660', name: 'SK하이닉스', tradingAmount: null }] }),
    [{ symbol: '005930', name: '삼성전자', tradingAmount: 5 }, { symbol: '000660', name: 'SK하이닉스', tradingAmount: null }])
  assert.throws(() => parseSectorStocks({}))
})
