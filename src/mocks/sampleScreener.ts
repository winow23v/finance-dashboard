// Sample screener: the real engine run over the sample bars, so the preview shows real rule results on fake prices.
import { listView, overviewView, screenSymbol, type Bar, type Snapshot } from '../../vps-api/signals-provider.mjs'
import { evaluateLongBreakout, evaluateStock, exclusionOf, longBreakoutMinBars, strategies } from '../../vps-api/discovery-signals-provider.mjs'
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

/** Sample long breakouts: made-up flat series with one jump, judged by the real rules. Volume and size differ per row. */
function sampleBreakouts() {
  const dates = makeBars('krdate', 100, 520, 0.01, 1, false).map(bar => bar.tradingDate)
  const cases = [{ jump: 1.04, volume: 6, cap: 125e9 }, { jump: 1.03, volume: 3, cap: 90e9 }, { jump: 1.16, volume: 8, cap: 200e9 }]
  const rows = krStocks.slice(0, cases.length).map((stock, k) => {
    const { jump, volume, cap } = cases[k]
    const bars = dates.map((date, i) => {
      const close = Math.round(stock.price * (i >= dates.length - 3 ? jump : 1))
      return { date, open: close, high: Math.round(close * 1.01), low: Math.round(close * 0.99), close, volume: i === dates.length - 1 ? 100_000 * volume : 100_000 }
    })
    const { judged: _judged, ...found } = evaluateLongBreakout(bars.slice(-260), { older: bars.slice(0, -260).map(bar => bar.close), marketCap: cap })
    return { m: 'KR', x: stock.market, s: stock.symbol, n: stock.name, ...found }
  })
  return { rows, total: rows.length, judged: krStocks.length, insufficient: 0, unknownClass: 0, excluded: 0, minBars: longBreakoutMinBars }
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
    return { markets: { KR: { ...market('KR', krStocks), long: sampleBreakouts() }, US: market('US', usStocks) } }
  })()
  return discovered
}

export function sampleScreener(route: string, query: URLSearchParams): unknown {
  snapshot ??= build()
  if (route === '/api/v1/screener') return overviewView(snapshot, { owner: true, watch: query.get('watch')?.split(',') ?? [] })
  const [, kind, value] = /^\/api\/v1\/screener\/(signals|states)\/([a-z-]+)$/.exec(route) ?? []
  return kind ? listView(snapshot, { owner: true, ...(kind === 'signals' ? { signal: value } : { state: value }) }) : undefined
}
