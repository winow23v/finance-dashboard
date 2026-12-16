// Sample screener: the real engine run over the sample bars, so the preview shows real rule results on fake prices.
import { listView, overviewView, screenSymbol, type Bar, type Snapshot } from '../../vps-api/signals-provider.mjs'
import { evaluateStock, exclusionOf, strategies } from '../../vps-api/discovery-signals-provider.mjs'
import { indices, krStocks, makeBars, usStocks } from './sampleApi'

let snapshot: Snapshot | undefined
function build(): Snapshot {
  const bars = (key: string, price: number, vola: number, volume: number, integer: boolean): Bar[] =>
    makeBars(key, price, 260, vola, volume, integer).map(({ tradingDate, ...bar }) => ({ date: tradingDate, ...bar }))
  const index = (id: string) => {
    const item = indices.find(entry => entry.id === id)!
    return new Map(bars('ix' + id, item.price, item.vola, 1, false).map(bar => [bar.date, bar.close]))
  }
  const kospi = index('kospi'), spx = index('spx')
  const hits = [
    ...krStocks.flatMap(stock => screenSymbol({ m: 'KR', x: stock.market, s: stock.symbol, n: stock.name }, bars('kr' + stock.symbol, stock.price, stock.vola, stock.vol, true), { index: kospi })),
    ...usStocks.flatMap(stock => screenSymbol({ m: 'US', x: 'US', s: stock.symbol, n: stock.name }, bars('us' + stock.symbol, stock.price, stock.vola, stock.vol, false), { index: spx })),
  ]
  const date = makeBars('krdate', 100, 2, 0.01, 1, false).at(-1)!.tradingDate
  const meta = (universe: number, name: string) => ({ status: 'available', tradingDate: date, universe, analyzed: universe, insufficient: 0, suspended: 0, basisBreak: 0, delayed: 0, index: name })
  return { computedAt: new Date().toISOString(), computeMs: 1, markets: { KR: meta(krStocks.length, 'KOSPI'), US: meta(usStocks.length, 'S&P 500') }, hits }
}

let discovered: unknown
/** Sample auto-discovery: the real strategies over the sample bars. */
export function sampleDiscovery(): unknown {
  discovered ??= (() => {
    const market = (m: 'KR' | 'US', stocks: readonly { symbol: string; name: string; price: number; vola: number; vol: number; market?: string }[]) => {
      const rows = stocks.flatMap(stock => {
        const bars = makeBars(m.toLowerCase() + stock.symbol, stock.price, 260, stock.vola, stock.vol, m === 'KR').map(({ tradingDate, ...bar }) => ({ date: tradingDate, ...bar }))
        const found = exclusionOf(bars, bars.at(-1)!.date) ? null : evaluateStock(bars, m)
        return found ? [{ m, x: m === 'KR' ? stock.market : 'US', s: stock.symbol, n: stock.name, ...found, signals: [] }] : []
      })
      const found = rows.filter(row => row.st !== 'released')
      return { status: 'available', tradingDate: makeBars('krdate', 100, 2, 0.01, 1, false).at(-1)!.tradingDate, analyzedAt: new Date().toISOString(),
        universe: stocks.length, analyzed: stocks.length, excluded: {}, found: found.length,
        states: { new: found.filter(row => row.st === 'new').length, kept: found.filter(row => row.st === 'kept').length, released: rows.length - found.length },
        counts: Object.fromEntries(strategies.map(({ id }) => [id, rows.filter(row => row.strategies.some(item => item.id === id && item.st !== 'released')).length])), rows }
    }
    return { markets: { KR: market('KR', krStocks), US: market('US', usStocks) } }
  })()
  return discovered
}

export function sampleScreener(route: string, query: URLSearchParams): unknown {
  snapshot ??= build()
  if (route === '/api/v1/screener') return overviewView(snapshot, { owner: true, watch: query.get('watch')?.split(',') ?? [] })
  const [, kind, value] = /^\/api\/v1\/screener\/(signals|states)\/([a-z-]+)$/.exec(route) ?? []
  return kind ? listView(snapshot, { owner: true, ...(kind === 'signals' ? { signal: value } : { state: value }) }) : undefined
}
