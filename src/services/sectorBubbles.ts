export type SectorRow = { sectorId: string; name: string; changePercent: number; tradingAmount: number; marketCapitalization: number }

export type SectorStock = { symbol: string; name: string; tradingAmount: number | null }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Stocks of one sector. Only domestic six-character codes with a name are linked. */
export function parseSectorStocks(value: unknown): SectorStock[] {
  const body = value as { stocks?: unknown } | null
  if (!body || !Array.isArray(body.stocks)) throw new Error('Invalid sector stocks')
  return body.stocks.filter((row): row is SectorStock => !!row && /^[0-9A-Z]{6}$/.test(row.symbol) && typeof row.name === 'string' && !!row.name)
    .map(row => ({ symbol: row.symbol, name: row.name, tradingAmount: finite(row.tradingAmount) ? row.tradingAmount : null }))
}

/** Top sectors by turnover. A sector without a market cap, turnover or change rate is left out, never sized by a substitute. */
export function parseSectorBubbles(value: unknown, limit = 10) {
  const body = value as { sectors?: unknown; collectedAt?: unknown } | null
  if (!body || !Array.isArray(body.sectors) || typeof body.collectedAt !== 'string') throw new Error('Invalid sector rankings')
  const complete = body.sectors.filter((row): row is SectorRow => !!row && typeof row.sectorId === 'string' && typeof row.name === 'string'
    && finite(row.changePercent) && finite(row.tradingAmount) && finite(row.marketCapitalization) && row.marketCapitalization > 0)
  return { collectedAt: body.collectedAt, excluded: body.sectors.length - complete.length,
    sectors: [...complete].sort((a, b) => b.tradingAmount - a.tradingAmount).slice(0, limit) }
}
