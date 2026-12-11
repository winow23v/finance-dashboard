// Area basis for the US major-stock heatmap. The cached yfinance daily rows carry close and volume but no market cap,
// so the area is the daily traded value estimate (close × volume) when every tile has it, otherwise equal tiles.
// Mixing bases inside one map would misstate relative size, so a single missing volume switches the whole map to equal.
export type UsHeatRow = { symbol: string; price: number; volume?: number | null }
export type UsHeatBasis = 'turnover-estimate' | 'equal'

export function usHeatmapBasis(rows: readonly UsHeatRow[]): UsHeatBasis {
  return rows.length > 0 && rows.every(row => Number.isFinite(row.price) && row.price > 0 && typeof row.volume === 'number' && row.volume > 0)
    ? 'turnover-estimate' : 'equal'
}

export function usHeatmapWeight(row: UsHeatRow, basis: UsHeatBasis) {
  return basis === 'turnover-estimate' ? row.price * (row.volume as number) : 1
}
