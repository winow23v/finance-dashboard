#!/usr/bin/env node
// Read-only Toss WebSocket smoke test: connects with the REST token, subscribes to market trade/orderbook only
// (never account channels), waits for frames, prints counts and field shapes. No credentials or tokens are printed.
//   sudo bash -c 'set -a; . /etc/finance-dashboard/api.env; set +a; TOSS_API_ENABLED=1 TOSS_WEBSOCKET_ENABLED=1 node ops/toss/ws-smoke.mjs'
import { configureToss } from '../../vps-api/toss-provider.mjs'
import { createTossStream } from '../../vps-api/toss-stream-provider.mjs'

const seconds = Math.min(Math.max(Number(process.argv[2]) || 30, 10), 120)
const toss = configureToss(process.env)
if (!toss.enabled || !toss.configured || process.env.TOSS_WEBSOCKET_ENABLED !== '1') {
  console.log(JSON.stringify({ verdict: 'BLOCKED', reason: 'TOSS_API_ENABLED=1 and TOSS_WEBSOCKET_ENABLED=1 with credentials are required' })); process.exit(2)
}
const stream = createTossStream({ provider: toss, enabled: true })
const symbols = ['005930', 'AAPL', 'NVDA']
const samples = []
const tick = () => { stream.watch('smoke', { focus: symbols.slice(0, 2), watch: symbols.slice(2) }) }
tick()
const renew = setInterval(tick, 10_000)
await new Promise(resolve => setTimeout(resolve, seconds * 1000))
clearInterval(renew)
const quotes = stream.read(symbols)
const status = stream.status()
stream.stop()
const received = quotes.filter(quote => quote.trade).length
console.log(JSON.stringify({
  verdict: status.phase === 'connected' ? (received > 0 ? 'PASS' : 'PARTIAL') : 'FAIL',
  note: received === 0 && status.phase === 'connected' ? 'connected but no trade frames (market closed or illiquid symbols) — handshake/ack verified only' : undefined,
  phase: status.phase, subscriptions: status.subscriptions, rejected: status.rejected, reconnects: status.reconnects, lastError: status.lastError,
  frames: quotes.map(quote => ({ symbol: quote.symbol, trade: quote.trade && { price: quote.trade.price, volume: quote.trade.volume, observedAt: quote.trade.observedAt, currency: quote.trade.currency, ageMs: quote.trade.ageMs },
    orderbook: quote.orderbook && { asks: quote.orderbook.asks.length, bids: quote.orderbook.bids.length, observedAt: quote.orderbook.observedAt } })),
}, null, 1))
process.exit(0)
