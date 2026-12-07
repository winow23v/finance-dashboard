// US market summary assembled only from observations the collector has already cached. It never
// triggers collection (no queue writes), and anything not cached is reported as unavailable.
const sectors = [['xlk', '기술', 'XLK'], ['xlf', '금융', 'XLF'], ['xle', '에너지', 'XLE'], ['xlv', '헬스케어', 'XLV'], ['xly', '경기소비재', 'XLY'],
  ['xlp', '필수소비재', 'XLP'], ['xli', '산업재', 'XLI'], ['xlu', '유틸리티', 'XLU'], ['xlc', '커뮤니케이션', 'XLC'], ['xlb', '소재', 'XLB'], ['xlre', '부동산', 'XLRE']]
const leaders = [['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['NVDA', 'NVIDIA'], ['GOOGL', 'Alphabet Class A'], ['AMZN', 'Amazon'], ['DELL', 'Dell Technologies'], ['V', 'Visa'], ['BRK-B', 'Berkshire Hathaway Class B']]
const usable = result => result && (result.status === 'available' || result.status === 'stale') && result.quote

export function createUsOverview({ memberUs, clock = Date.now }) {
  return async () => {
    const stock = symbol => memberUs.stock(symbol).catch(() => null)
    const [sectorResults, moverResults, vix] = await Promise.all([
      Promise.all(sectors.map(([, , etf]) => stock(etf))),
      Promise.all(leaders.map(([symbol]) => stock(symbol))),
      typeof memberUs.index === 'function' ? memberUs.index('^VIX').catch(() => null) : null,
    ])
    const rows = sectors.flatMap(([id, name, etf], index) => usable(sectorResults[index]) && sectorResults[index].quote.changePercent !== null
      ? [{ id, name, etf, changePercent: sectorResults[index].quote.changePercent }] : [])
    const movers = leaders.flatMap(([symbol, name], index) => usable(moverResults[index]) && moverResults[index].quote.changePercent !== null
      ? [{ symbol, name, price: moverResults[index].quote.close, changePercent: moverResults[index].quote.changePercent, volume: moverResults[index].quote.volume }] : [])
    const vixOk = vix && (vix.status === 'available' || vix.status === 'stale') && Number.isFinite(vix.price)
    const anyDaily = rows.length > 0 || movers.length > 0 || vixOk
    const tradingDates = [...sectorResults, ...moverResults].filter(usable).map(result => result.tradingDate)
    return {
      source: 'Yahoo Finance via yfinance (cached daily collection)', collectedAt: new Date(clock()).toISOString(),
      tradingDate: tradingDates.sort().at(-1) ?? null,
      // Daily collection only: extended-hours quotes have no approved provider.
      sessionData: {
        premarket: { status: 'unavailable', reason: '프리마켓 시세 공급자 미연결' },
        regular: anyDaily ? { status: 'available', reason: '일 종가 기준 (실시간 아님)' } : { status: 'unavailable', reason: '수집된 일봉 없음' },
        afterhours: { status: 'unavailable', reason: '애프터마켓 시세 공급자 미연결' },
      },
      vix: vixOk ? { value: vix.price, change: vix.change, changePercent: vix.changePercent, observedAt: vix.observedAt ?? vix.collectedAt } : null,
      sectors: rows, movers,
    }
  }
}
