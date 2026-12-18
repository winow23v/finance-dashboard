// Preview only (VITE_DATA_MODE=sample): an in-memory stand-in for /api/v1/challenge so the screen can be tried.
// It keeps no rules and fills every order at a fixed fictional price; the real rules are the server's and the database's.
type Row = Record<string, unknown>
let sequence = 0
let current: Row | null = null
const seeded = typeof localStorage !== 'undefined' && localStorage.getItem('finance-sample-seed') === '1'
const iso = (time: number) => new Date(time).toISOString()
const day = 86_400_000
const seedTrade = (id: string, side: string, quantity: number, price: number, ago: number): Row => ({ id, market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side, quantity, price, currency: 'KRW',
  fee: 0, tax: 0, amountKrw: quantity * price, priceSource: 'SAMPLE', priceObservedAt: iso(Date.now() - ago * day), executedAt: iso(Date.now() - ago * day), memo: null })
// One finished challenge so the past-record screens (the list holds a summary; the trades come with the detail read) can be previewed.
const history: Row[] = [{ id: 'sample-challenge-past', weeks: 1, markets: 'KR', principal: 1_000_000, cash: 660_000, firstWeek: '2026-12-07', startedAt: iso(Date.now() - 9 * day),
  endsAt: iso(Date.now() - 2 * day), status: 'completed', revision: 3, settledAt: iso(Date.now() - 2 * day + 3_600_000), finalStockValue: 356_000, finalTotal: 1_016_000, pnl: 16_000, returnPercent: 1.6,
  tradeCount: 2, trades: [seedTrade('sample-past-1', 'buy', 10, 70_000, 8), seedTrade('sample-past-2', 'sell', 5, 72_000, 7)],
  result: { positions: [{ market: 'KR', symbol: '005930', price: 71_200, tradingDate: iso(Date.now() - 2 * day).slice(0, 10), source: 'SAMPLE', basis: 'close' }], fx: null } }]
const weekMs = 7 * 86_400_000
if (seeded) {
  const trades = [seedTrade('seed-c1', 'buy', 20, 70_500, 2), seedTrade('seed-c2', 'buy', 5, 188_000, 1)]
  trades[1] = { ...trades[1], symbol: '000660', name: 'SK하이닉스' }
  current = { id: 'sample-challenge-seed', weeks: 2, markets: 'KR', principal: 5_000_000, cash: 5_000_000 - 20 * 70_500 - 5 * 188_000, firstWeek: '2026-12-14',
    startedAt: iso(Date.now() - 2 * day), endsAt: iso(Date.now() + 11 * day), status: 'active', revision: 3, tradeCount: 2, trades, result: null }
}
const offer = (weeks: number) => ({ weeks, available: true, startsAt: iso(Date.now()), endsAt: iso(Date.now() + weeks * weekMs - 2 * 3_600_000), firstWeek: '2026-12-14',
  remainingDays: { KR: weeks * 5 - 1, US: weeks * 5 - 1 }, markets: { KR: true, US: true, KR_US: weeks < 4 } })
const prices: Record<string, number> = { '005930': 71_200, '000660': 190_000, AAPL: 250 }

export function sampleChallenge(route: string, method: string, body?: string): unknown {
  const input = body ? JSON.parse(body) as Row : {}
  const state = () => structuredClone(current)
  if (route === '/api/v1/challenge' && method === 'GET') {
    return { serverTime: iso(Date.now()), sessions: { KR: { phase: 'regular', known: true, closesAt: iso(Date.now() + 2 * 3_600_000), nextOpen: null },
      US: { phase: null, known: true, closesAt: null, nextOpen: iso(Date.now() + 10 * 3_600_000) } }, amounts: [100_000, 300_000, 500_000, 1_000_000, 5_000_000, 10_000_000, 30_000_000, 50_000_000, 100_000_000],
      defaultAmount: 1_000_000, defaultWeeks: 2, offers: [1, 2, 4].map(offer), trading: { quotes: true },
      remaining: current ? { KR: 7, US: 7 } : null, current: state(), history: structuredClone(history).map(item => ({ ...item, trades: [] })) }
  }
  if (route === '/api/v1/challenge' && method === 'POST') {
    current = { id: 'sample-challenge-' + ++sequence, weeks: input.weeks, markets: input.markets, principal: input.amount, cash: input.amount, firstWeek: '2026-12-14',
      startedAt: iso(Date.now()), endsAt: iso(Date.now() + (input.weeks as number) * weekMs - 2 * 3_600_000), status: 'active', revision: 1, tradeCount: 0, trades: [], result: null }
    return { challenge: state() }
  }
  const [, id, action] = /^\/api\/v1\/challenge\/([^/]+)(?:\/(trades|abandon))?$/.exec(route) ?? []
  if (!current || current.id !== id) return history.find(item => item.id === id) ? { challenge: history.find(item => item.id === id) } : undefined
  if (action === 'trades') {
    const price = prices[input.symbol as string] ?? 10_000
    const usd = input.market === 'US'
    const amount = (input.quantity as number) * price * (usd ? 1400 : 1)
    const trades = current.trades as Row[]
    trades.push({ id: 'sample-trade-' + ++sequence, market: input.market, exchange: input.exchange ?? 'XKRX', symbol: input.symbol, name: input.name, side: input.side,
      quantity: input.quantity, price, currency: usd ? 'USD' : 'KRW', fee: 0, tax: 0, amountKrw: amount, priceSource: 'SAMPLE', priceObservedAt: iso(Date.now()),
      executedAt: iso(Date.now()), memo: input.memo ?? null, ...(usd && { fxRate: 1400, fxDate: iso(Date.now()).slice(0, 10), fxSource: 'SAMPLE' }) })
    current.cash = (current.cash as number) + (input.side === 'buy' ? -amount : amount)
    current.tradeCount = trades.length
  } else if (action === 'abandon') {
    const ended = { ...current, status: 'abandoned', abandonedAt: iso(Date.now()), finalTotal: current.principal, finalStockValue: 0, pnl: 0, returnPercent: 0, trades: current.trades }
    history.unshift(ended)
    current = null
    return { challenge: structuredClone(ended) }
  }
  ;(current as Row).revision = (current.revision as number) + 1
  return { challenge: state() }
}
