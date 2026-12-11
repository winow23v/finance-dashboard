// US market summary assembled only from observations the collector has already cached. It never
// triggers collection (no queue writes), and anything not cached is reported as unavailable.
const sectors = [['xlk', '기술', 'XLK'], ['xlf', '금융', 'XLF'], ['xle', '에너지', 'XLE'], ['xlv', '헬스케어', 'XLV'], ['xly', '경기소비재', 'XLY'],
  ['xlp', '필수소비재', 'XLP'], ['xli', '산업재', 'XLI'], ['xlu', '유틸리티', 'XLU'], ['xlc', '커뮤니케이션', 'XLC'], ['xlb', '소재', 'XLB'], ['xlre', '부동산', 'XLRE']]
const leaders = [['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['NVDA', 'NVIDIA'], ['GOOGL', 'Alphabet Class A'], ['AMZN', 'Amazon'], ['DELL', 'Dell Technologies'], ['V', 'Visa'], ['BRK-B', 'Berkshire Hathaway Class B']]
const usable = result => result && (result.status === 'available' || result.status === 'stale') && result.quote

const sessionNames = { premarket: '프리마켓', regular: '정규장', afterhours: '애프터마켓' }

// `intraday` (optional, us-intraday-provider) adds live prices during the ET extended day; the daily close stays the fallback.
export function createUsOverview({ memberUs, intraday, vixFallback, clock = Date.now }) {
  return async () => {
    const stock = symbol => memberUs.stock(symbol).catch(() => null)
    const live = symbols => intraday ? intraday.quotes(symbols).catch(() => symbols.map(() => null)) : symbols.map(() => null)
    const [sectorResults, moverResults, vix, sectorLive, moverLive, [vixLive]] = await Promise.all([
      Promise.all(sectors.map(([, , etf]) => stock(etf))),
      Promise.all(leaders.map(([symbol]) => stock(symbol))),
      typeof memberUs.index === 'function' ? memberUs.index('^VIX').catch(() => null) : null,
      live(sectors.map(([, , etf]) => etf)), live(leaders.map(([symbol]) => symbol)), live(['^VIX']),
    ])
    const rows = sectors.flatMap(([id, name, etf], index) => {
      const now = sectorLive[index]
      if (now) return [{ id, name, etf, changePercent: now.changePercent, live: true }]
      return usable(sectorResults[index]) && sectorResults[index].quote.changePercent !== null
        ? [{ id, name, etf, changePercent: sectorResults[index].quote.changePercent }] : []
    })
    const movers = leaders.flatMap(([symbol, name], index) => {
      const now = moverLive[index]
      if (now) return [{ symbol, name, price: now.price, changePercent: now.changePercent, live: true }]
      return usable(moverResults[index]) && moverResults[index].quote.changePercent !== null
        ? [{ symbol, name, price: moverResults[index].quote.close, changePercent: moverResults[index].quote.changePercent, volume: moverResults[index].quote.volume }] : []
    })
    const vixOk = vix && (vix.status === 'available' || vix.status === 'stale') && Number.isFinite(vix.price)
    const fredVix = !vixLive && !vixOk && vixFallback ? await vixFallback().catch(() => null) : null
    const anyDaily = rows.length > 0 || movers.length > 0 || vixOk
    const liveQuotes = [...sectorLive, ...moverLive, vixLive].filter(Boolean)
    const session = intraday?.session() ?? 'closed'
    const liveSource = liveQuotes[0]?.source
    const tradingDates = [...sectorResults, ...moverResults].filter(usable).map(result => result.tradingDate)
    const extended = id => intraday && session === id && liveQuotes.length
      ? { status: 'available', reason: `${liveSource} 준실시간 (최대 ${id === 'regular' ? 1 : 3}분 캐시${liveQuotes.some(quote => quote.delayed) ? ', 지연 가능' : ''})` }
      : { status: 'unavailable', reason: intraday ? (session === id ? '장중 시세 조회 실패' : `${sessionNames[id]} 시간 아님`) : `${sessionNames[id]} 시세 공급자 미연결` }
    return {
      source: liveQuotes.length ? `${liveSource} (장중) · Yahoo Finance via yfinance (일 종가)` : 'Yahoo Finance via yfinance (cached daily collection)',
      collectedAt: new Date(clock()).toISOString(),
      tradingDate: tradingDates.sort().at(-1) ?? null,
      live: liveQuotes.length ? { session, source: liveSource, observedAt: liveQuotes.map(quote => quote.observedAt).sort().at(-1) } : null,
      sessionData: {
        premarket: extended('premarket'),
        regular: session === 'regular' && liveQuotes.length ? extended('regular')
          : anyDaily ? { status: 'available', reason: '일 종가 기준 (실시간 아님)' } : { status: 'unavailable', reason: '수집된 일봉 없음' },
        afterhours: extended('afterhours'),
      },
      vix: vixLive ? { value: vixLive.price, change: vixLive.change, changePercent: vixLive.changePercent, observedAt: vixLive.observedAt, live: true }
        // Collector ^VIX: a Cboe daily close as published by Yahoo, never shown as live; stale after the next close.
        : vixOk ? { value: vix.price, change: vix.change, changePercent: vix.changePercent, observedAt: vix.observedAt ?? vix.collectedAt,
          tradingDate: vix.tradingDate ?? null, close: true, stale: vix.status === 'stale', source: 'Cboe VIX 일 종가 · Yahoo Finance via yfinance' }
          : fredVix ? { ...fredVix, close: true } : null,
      sectors: rows, movers,
    }
  }
}
