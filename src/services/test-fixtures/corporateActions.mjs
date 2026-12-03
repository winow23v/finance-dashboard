// Synthetic OHLCV for regression tests only. Never imported by the application.
export function trendHistory({ count = 320, direction = 'up', factor = 1, at = 300 } = {}) {
  return {
    currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'unadjusted', completeness: 'complete',
    bars: Array.from({ length: count }, (_, i) => {
      const price = direction === 'up' ? 50000 + i * 200 + 280 * Math.sin(i) : 150000 - i * 200 + 280 * Math.sin(i)
      const scale = i >= at ? factor : 1
      const close = price / scale
      return { tradingDate: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
        open: close, high: close * 1.01, low: close * .99, close,
        volume: 10000 * scale, listedShares: 1000000 * scale }
    }),
  }
}

export function verifiedActions(history, type, at = 300) {
  return { status: 'verified', from: history.bars[0].tradingDate, through: history.bars.at(-1).tradingDate,
    source: { providerId: 'synthetic-official-fixture', url: 'https://example.invalid/corporate-actions' },
    events: type ? [{ exDate: history.bars[at].tradingDate, type }] : [] }
}

// Ordinary price movement coinciding with a share-count change, not an action.
export function shareChangeHistory({ shareRatio = 1.001, priceRatio = .999, count = 320, at = 300 } = {}) {
  const history = trendHistory({ count })
  const scale = history.bars[at - 1].close * priceRatio / history.bars[at].open
  for (const [index, bar] of history.bars.entries()) {
    if (index >= at) {
      bar.listedShares = Math.round(1000000 * shareRatio)
      for (const key of ['open', 'high', 'low', 'close']) bar[key] *= scale
    }
  }
  return history
}

export function krxResponse(history) {
  return { symbol: '000001', name: 'Synthetic only', market: 'KOSPI', reason: null,
    quote: history.bars.at(-1), history }
}

export const analysisSource = { market: 'KR', symbol: 'SYNTHETIC', collectedAt: null, simulated: true,
  stale: false, aligned: true, volumeAvailable: true }

export function marketMoveHistory({ count = 400, at = 100, ratio = .65 } = {}) {
  const history = trendHistory({ count })
  const scale = history.bars[at - 1].close * ratio / history.bars[at].open
  for (const [index, bar] of history.bars.entries()) {
    bar.listedShares = 1000000
    bar.volume = 10000
    if (index >= at) for (const key of ['open', 'high', 'low', 'close']) bar[key] *= scale
  }
  return { ...history, currency: 'USD', timeZone: 'America/New_York',
    adjustment: 'total-return-adjusted', adjustmentVerification: 'provider-declared', volumeAdjustment: 'unknown' }
}

export function usResponse(history) {
  return { status: 'available', reason: null, analysisStatus: 'available',
    tradingDate: history.bars.at(-1).tradingDate, quote: history.bars.at(-1), history }
}
