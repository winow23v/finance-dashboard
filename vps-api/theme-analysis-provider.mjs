// Theme strength over the hand-kept theme classification, computed in the screener's batch pass from the daily bars it has
// already loaded. The classification is the owner's (admin route only), so nothing here reaches a shared member result.
// It describes price and traded value of the listed members, never money flowing in: that needs investor trading data.
export const themeConfig = Object.freeze({ version: 1, minMembers: 3, returns: [5, 10, 20], breadth: [5, 10], turnover: [5, 20], risingShare: 50 })

const round = value => Math.round(value * 100) / 100
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
const median = values => {
  const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}
const returnOver = (bars, days) => bars.length > days ? (bars.at(-1).close / bars.at(-1 - days).close - 1) * 100 : null
const tradedValue = bar => bar.turnover ?? bar.close * bar.volume

/** `members` maps a symbol to its theme names. */
export function createThemeAnalysis(members, { clock = Date.now } = {}) {
  let latest = null

  /** Collects one market pass. `add` takes every stock judged on the latest day, classified or not: the rest is the market. */
  function begin() {
    const market = Object.fromEntries(themeConfig.returns.map(days => [days, []]))
    const themes = new Map()
    return {
      add(symbol, bars, date) {
        if (bars.at(-1)?.date !== date) return
        const returns = Object.fromEntries(themeConfig.returns.map(days => [days, returnOver(bars, days)]))
        for (const days of themeConfig.returns) if (returns[days] !== null) market[days].push(returns[days])
        const names = members.get(symbol)
        if (!names || bars.length <= themeConfig.turnover[1]) return
        const [short, long] = themeConfig.turnover
        const stock = { symbol, returns, recent: mean(bars.slice(-short).map(tradedValue)), base: mean(bars.slice(-long).map(tradedValue)) }
        for (const name of names) themes.set(name, [...(themes.get(name) ?? []), stock])
      },
      finish(date) {
        const benchmark = Object.fromEntries(themeConfig.returns.map(days => [days, market[days].length ? median(market[days]) : null]))
        const rows = [...themes].filter(([, stocks]) => stocks.length >= themeConfig.minMembers).map(([name, stocks]) => {
          const at = days => stocks.map(stock => stock.returns[days]).filter(value => value !== null)
          const byDays = (list, pick) => Object.fromEntries(list.map(days => [days, at(days).length ? round(pick(at(days), days)) : null]))
          const medians = byDays(themeConfig.returns, median)
          const rising = byDays(themeConfig.breadth, values => values.filter(value => value > 0).length / values.length * 100)
          const relative = byDays(themeConfig.breadth, (values, days) => median(values) - benchmark[days])
          const base = stocks.reduce((sum, stock) => sum + stock.base, 0)
          return { name, members: stocks.map(stock => stock.symbol), average: byDays(themeConfig.returns, mean), median: medians, rising, relative,
            turnoverChange: base > 0 ? round((stocks.reduce((sum, stock) => sum + stock.recent, 0) / base - 1) * 100) : null,
            // Strong: ahead of the median stock over both spans, with at least half the members up.
            strong: themeConfig.breadth.every(days => relative[days] > 0 && rising[days] >= themeConfig.risingShare) }
        }).sort((a, b) => (b.relative[themeConfig.breadth[0]] ?? -Infinity) - (a.relative[themeConfig.breadth[0]] ?? -Infinity))
        latest = { tradingDate: date, analyzedAt: new Date(clock()).toISOString(), minMembers: themeConfig.minMembers, themes: rows }
      },
    }
  }

  return { begin, view: () => latest ? { status: 'available', ...latest } : { status: 'preparing' } }
}
