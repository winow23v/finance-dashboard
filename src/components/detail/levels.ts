import { createContext } from 'react'
import type { ChartMark } from '../charts/PriceChart'

// Links the support/resistance list to the price chart above it and to the reward/risk calculator below it.
export type CalculatorField = 'entry' | 'stop' | 'target'
export type ZoneGroup = 'support' | 'resistance' | 'testing'
/** The group keeps equal prices in different lists apart; a zone whose bounds change is a different level. */
export const zoneKey = (group: ZoneGroup, zone: { low: number; high: number }) => `${group}:${zone.low}:${zone.high}`
export function zoneMarks(groups: readonly { group: ZoneGroup; label: string; zones: readonly { low: number; high: number }[] }[]) {
  return new Map(groups.flatMap(({ group, label, zones }) => zones.map((zone): [string, ChartMark[]] => [zoneKey(group, zone),
    zone.low === zone.high ? [{ price: zone.low, label }] : [{ price: zone.low, label: label + ' 하단' }, { price: zone.high, label: label + ' 상단' }]])))
}
// One pinned level for the whole page, plus a passing mouse preview drawn over it. Keys that no longer exist resolve to nothing.
export type LevelSelection = { pinned: string | null; preview: string | null }
export const noSelection: LevelSelection = { pinned: null, preview: null }
/** Pressing the pinned level releases it. The preview is dropped either way, so a released line does not stay under the pointer. */
export const togglePin = ({ pinned }: LevelSelection, key: string): LevelSelection => ({ pinned: pinned === key ? null : key, preview: null })
export const shownMarks = (marks: ReadonlyMap<string, ChartMark[]>, { pinned, preview }: LevelSelection) =>
  marks.get(preview ?? '') ?? marks.get(pinned ?? '')
/** Forgets keys the refreshed analysis no longer has, so they cannot come back later. */
export function pruneSelection(marks: ReadonlyMap<string, ChartMark[]>, selection: LevelSelection): LevelSelection {
  const keep = (key: string | null) => key !== null && marks.has(key) ? key : null
  const pinned = keep(selection.pinned), preview = keep(selection.preview)
  return pinned === selection.pinned && preview === selection.preview ? selection : { pinned, preview }
}

export type Levels = {
  marks: ChartMark[] | undefined
  pinned: string | null
  pin: (key: string) => void
  setPreview: (key: string | null) => void
  /** Price span of the drawn bars, so a level outside it can be reported. */
  range: { min: number; max: number } | null
  setRange: (range: { min: number; max: number } | null) => void
  pick: { field: CalculatorField; value: number; seq: number } | null
  apply: (field: CalculatorField, value: number) => void
}
export const LevelsContext = createContext<Levels | null>(null)
