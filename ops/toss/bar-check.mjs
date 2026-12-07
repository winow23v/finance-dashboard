#!/usr/bin/env node
// FALLBACK ONLY: this revokes the running service's Toss token (see NOTE below). Prefer opening, as the signed-in owner,
//   /api/v1/toss/candles/005930?interval=1d&count=3&adjusted=true  and  ...?interval=15m&count=53&adjusted=true
// Evidence for the daily-bar confirmation time (20:05 KST) and the real 15m bar count. Read-only market data.
// Run it twice on one trading day (about 15:40 and 20:10 KST) and compare `daily`.
// NOTE: Toss allows one valid token per client, so each run invalidates the running service's token once;
// the service re-issues it on its next request and the WebSocket reconnects.
//   sudo bash -c 'set -a; . /etc/finance-dashboard/api.env; set +a; node ops/toss/bar-check.mjs'
import { aggregateMinutes, configureToss } from '../../vps-api/toss-provider.mjs'

const toss = configureToss(process.env)
const symbol = process.argv[2] ?? '005930'
const daily = await toss.candles(symbol, { interval: '1d', adjusted: true, count: 3 })
const minute = await toss.candles(symbol, { interval: '1m', adjusted: true, count: 795 })
const quarter = aggregateMinutes(minute.bars, 15).slice(-53)
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), symbol,
  daily: daily.bars.map(({ tradingDate, open, high, low, close, volume }) => ({ tradingDate, open, high, low, close, volume })),
  minuteBars: minute.bars.length, quarterBars: quarter.length, quarterConfirmed: quarter.filter(bar => bar.confirmed).length,
  firstQuarter: quarter[0]?.time ?? null, lastQuarter: quarter.at(-1)?.time ?? null }, null, 1))
