#!/usr/bin/env node
// Read-only Toss Open API smoke test. Prints PASS/FAIL per check and field shapes only;
// never prints credentials or tokens. Run on the server with the service env loaded, e.g.
//   sudo bash -c 'set -a; . /etc/finance-dashboard/api.env; set +a; TOSS_API_ENABLED=1 node ops/toss/smoke.mjs'
// While TOSS_API_ENABLED=0 in the running service no token is in use, so this does not invalidate one.
import { configureToss } from '../../vps-api/toss-provider.mjs'

const toss = configureToss(process.env)
const out = []
const nulls = row => row && typeof row === 'object' ? Object.entries(row).filter(([, v]) => v === null).map(([k]) => k) : []
async function check(name, run) {
  const started = Date.now()
  try {
    const value = await run()
    const rows = Array.isArray(value) ? value : value?.bars ?? value?.rankings ?? null
    const sample = rows ? rows[rows.length - 1] : value
    out.push({ name, result: 'PASS', ms: Date.now() - started, count: rows?.length ?? null,
      first: rows?.[0]?.time ?? rows?.[0]?.tradingDate ?? null, last: rows ? (sample?.time ?? sample?.tradingDate ?? null) : null,
      nullFields: nulls(sample), sample })
    return value
  } catch (error) {
    out.push({ name, result: 'FAIL', ms: Date.now() - started, code: error.code ?? 'ERROR', status: error.statusCode ?? null })
    return null
  }
}
if (!toss.enabled || !toss.configured) {
  console.log(JSON.stringify({ verdict: 'BLOCKED', reason: !toss.enabled ? 'TOSS_API_ENABLED is not 1' : 'TOSS_CLIENT_ID/SECRET missing' }))
  process.exit(2)
}
const kr = ['005930', '006340', '034020', '150900', '263860', '356680']
const us = ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'DELL', 'VOO']
await check('quotes-kr', () => toss.quotes(kr))
await check('quotes-us', () => toss.quotes(us))
const raw = await check('candles-1d-raw-400', () => toss.candles('005930', { interval: '1d', adjusted: false, count: 800 }))
const adj = await check('candles-1d-adjusted-400', () => toss.candles('005930', { interval: '1d', adjusted: true, count: 800 }))
await check('candles-1d-us', () => toss.candles('AAPL', { interval: '1d', count: 800 }))
await check('candles-1m-kr', () => toss.candles('005930', { interval: '1m', count: 30 }))
await check('candles-1m-us', () => toss.candles('AAPL', { interval: '1m', count: 30 }))
await check('investor-trading', () => toss.investorTrading('005930', { count: 60 }))
await check('short-selling', () => toss.shortSelling('005930', { count: 60 }))
await check('credit-trades', () => toss.creditTrades('005930', { count: 60 }))
await check('securities-lending', () => toss.securitiesLending('005930', { count: 60 }))
await check('indicators', () => toss.indicators(['KOSPI', 'KOSDAQ']))
await check('market-investor-kospi', () => toss.marketInvestorTrading('KOSPI'))
await check('sector-rankings-kr', () => toss.sectorRankings({ market: 'KR' }))
await check('sector-rankings-us', () => toss.sectorRankings({ market: 'US' }))
await check('rankings-kr', () => toss.rankings({ market: 'KR', count: 5 }))
await check('calendar-kr', () => toss.calendar('KR'))
await check('calendar-us', () => toss.calendar('US'))
// adjusted vs raw: report days where close differs (corporate action evidence)
let adjustment = null
if (raw?.bars?.length && adj?.bars?.length) {
  const rawMap = new Map(raw.bars.map(b => [b.time, b]))
  const diffs = adj.bars.filter(b => rawMap.has(b.time) && rawMap.get(b.time).close !== b.close)
  adjustment = { rawBars: raw.bars.length, adjBars: adj.bars.length, differingDays: diffs.length, firstDiff: diffs[0]?.time ?? null,
    volumeDiffers: adj.bars.some(b => rawMap.has(b.time) && rawMap.get(b.time).volume !== b.volume) }
}
const failed = out.filter(item => item.result === 'FAIL').length
console.log(JSON.stringify({ verdict: failed === 0 ? 'PASS' : failed === out.length ? 'FAIL' : 'PARTIAL', status: toss.status(), adjustment, checks: out }, null, 1))
