// Preview only (VITE_DATA_MODE=sample): an in-memory stand-in for /api/v1/portfolio so the screens can be tried.
// It keeps no rules; refusals and balances are the server's and the database's, tested there.
type Row = Record<string, unknown>
type Account = { id: string; kind: 'real' | 'paper'; revision: number; transactions: Row[]; cash: Row[] }

let sequence = 0
const open = (kind: Account['kind']): Account => ({ id: `sample-${kind}-${++sequence}`, kind, revision: 1, transactions: [], cash: [] })
const accounts = { real: open('real'), paper: open('paper') }
const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
const priced = (trade: Row) => ({ ...trade, currency: trade.market === 'US' ? 'USD' : 'KRW',
  ...(trade.market === 'US' && { fxRate: 1400, fxDate: trade.date, fxSource: 'SAMPLE' }) })

// Preview only: localStorage 'finance-sample-seed' = '1' opens the paper account with 1,000,000 won and six Samsung shares,
// so screens that need a priced position can be checked.
if (typeof localStorage !== 'undefined' && localStorage.getItem('finance-sample-seed') === '1') {
  const seedTrade = (id: string, market: string, exchange: string, symbol: string, name: string, side: string, quantity: number, price: number, ago: number): Row =>
    priced({ id, market, exchange, symbol, name, side, date: new Date(Date.now() + 9 * 3_600_000 - ago * 86_400_000).toISOString().slice(0, 10), quantity, price, fee: 0, tax: 0 })
  for (const account of [accounts.paper, accounts.real]) {
    account.cash.push({ id: 'cash-seed-' + account.kind, kind: 'initial_topup', amount: account.kind === 'paper' ? 20_000_000 : 50_000_000, currency: 'KRW', date: today(), createdAt: new Date().toISOString() })
    account.transactions.push(
      seedTrade('t1-' + account.kind, 'KR', 'XKRX', '005930', '삼성전자', 'buy', 60, 71_700, 20),
      seedTrade('t2-' + account.kind, 'KR', 'XKRX', '000660', 'SK하이닉스', 'buy', 12, 175_000, 14),
      seedTrade('t3-' + account.kind, 'KR', 'XKRX', '035420', 'NAVER', 'buy', 8, 220_000, 10),
      seedTrade('t4-' + account.kind, 'KR', 'XKRX', '035420', 'NAVER', 'sell', 3, 214_000, 3),
      seedTrade('t5-' + account.kind, 'US', 'XNAS', 'NVDA', 'NVIDIA', 'buy', 15, 138.5, 7))
  }
}

export function samplePortfolio(route: string, method: string, body?: string): unknown {
  if (route === '/api/v1/portfolio') return structuredClone(accounts)
  const [, id, resource, record] = /^\/api\/v1\/portfolio\/([^/]+)\/(transactions|topups|reset)(?:\/([^/]+))?$/.exec(route) ?? []
  let account = Object.values(accounts).find(item => item.id === id)
  if (!account) return undefined
  const input = body ? JSON.parse(body) as Row : {}
  if (resource === 'reset') account = accounts.paper = open('paper')
  else if (resource === 'topups') account.cash.push({ id: 'cash-' + ++sequence, kind: account.cash.length ? 'topup' : 'initial_topup', amount: input.amount,
    currency: 'KRW', date: today(), createdAt: new Date().toISOString() })
  else if (method === 'POST') account.transactions.push({ id: 'trade-' + ++sequence, ...priced(input.trade as Row) })
  else if (method === 'PATCH') account.transactions = account.transactions.map(row => row.id === record ? { id: record, ...priced(input.trade as Row) } : row)
  else account.transactions = account.transactions.filter(row => row.id !== record)
  account.revision++
  return { account: structuredClone(account) }
}
