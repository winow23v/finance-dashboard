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

// A traded-value map leaves thin slivers for the smallest names, where even the ticker is hidden. Each tile gets a
// minimum share of the weight so its change stays readable; `floored` lets the screen say that the areas are not exact.
const minimumShare = 0.07
export function usHeatmapWeights(rows: readonly UsHeatRow[], basis: UsHeatBasis) {
  const raw = rows.map(row => usHeatmapWeight(row, basis))
  const total = raw.reduce((sum, weight) => sum + weight, 0)
  const floor = total * Math.min(minimumShare, 1 / (2 * Math.max(1, rows.length)))
  return { weights: new Map(rows.map((row, index) => [row.symbol, Math.max(raw[index], floor)])), floored: raw.some(weight => weight < floor) }
}
