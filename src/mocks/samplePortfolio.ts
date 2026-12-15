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
