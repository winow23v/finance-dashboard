// Diverging bar geometry for sector changes: one shared scale (max |change| of the compared set), 0% baseline in the middle.
export type SectorRow = { id: string; name: string; note?: string; changePercent: number; turnover?: number }
export type SectorView = 'gainers' | 'losers' | 'turnover' | 'all'

export function barScale(rows: { changePercent: number }[]) {
  const max = rows.reduce((top, row) => Math.max(top, Math.abs(row.changePercent)), 0)
  // All values equal / all zero → no bar is drawn rather than inventing a length.
  return max > 0 ? max : null
}
// Returns half-width percentages (0–50) so negative bars extend left and positive bars right of the 0% line.
export function barHalf(value: number, scale: number | null) {
  if (scale === null || !Number.isFinite(value) || value === 0) return 0
  return Math.max(1, Math.round(Math.abs(value) / scale * 50 * 10) / 10)
}
export function selectSectors(rows: SectorRow[], view: SectorView, query = '') {
  const q = query.trim().toLowerCase()
  const byChange = [...rows].sort((a, b) => b.changePercent - a.changePercent)
  const picked = view === 'gainers' ? byChange.filter(row => row.changePercent > 0).slice(0, 10)
    : view === 'losers' ? [...byChange].reverse().filter(row => row.changePercent < 0).slice(0, 10)
      : view === 'turnover' ? [...rows].filter(row => row.turnover !== undefined).sort((a, b) => b.turnover! - a.turnover!).slice(0, 10)
        : byChange
  return view === 'all' && q ? picked.filter(row => row.name.toLowerCase().includes(q) || (row.note ?? '').toLowerCase().includes(q)) : picked
}

// Counts behind each view's tab label: gainers/losers count every row on that side, not just the top 10 shown.
export function sectorCounts(rows: SectorRow[]) {
  return { gainers: rows.filter(row => row.changePercent > 0).length, losers: rows.filter(row => row.changePercent < 0).length,
    turnover: rows.filter(row => row.turnover !== undefined).length, all: rows.length } satisfies Record<SectorView, number>
}
// Opening view: turnover ranking when the provider supplies turnover, otherwise the full list. A one-sided market day
// therefore never opens on a near-empty "gainers" list that looks like missing data.
export function defaultSectorView(rows: SectorRow[], withTurnover: boolean): SectorView {
  return withTurnover && rows.some(row => row.turnover !== undefined) ? 'turnover' : 'all'
}
