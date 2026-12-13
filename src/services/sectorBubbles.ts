export type SectorRow = { sectorId: string; name: string; changePercent: number; tradingAmount: number; marketCapitalization: number }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Top sectors by turnover. A sector without a market cap, turnover or change rate is left out, never sized by a substitute. */
export function parseSectorBubbles(value: unknown, limit = 10) {
  const body = value as { sectors?: unknown; collectedAt?: unknown } | null
  if (!body || !Array.isArray(body.sectors) || typeof body.collectedAt !== 'string') throw new Error('Invalid sector rankings')
  const complete = body.sectors.filter((row): row is SectorRow => !!row && typeof row.sectorId === 'string' && typeof row.name === 'string'
    && finite(row.changePercent) && finite(row.tradingAmount) && finite(row.marketCapitalization) && row.marketCapitalization > 0)
  return { collectedAt: body.collectedAt, excluded: body.sectors.length - complete.length,
    sectors: [...complete].sort((a, b) => b.tradingAmount - a.tradingAmount).slice(0, limit) }
}
