import { createContext } from 'react'
import type { ChartMark } from '../charts/PriceChart'

// Links the support/resistance list to the price chart above it and to the reward/risk calculator below it.
export type CalculatorField = 'entry' | 'stop' | 'target'
export type Levels = {
  marks: ChartMark[] | undefined
  setMarks: (marks: ChartMark[] | undefined) => void
  /** Price span of the drawn bars, so a level outside it can be reported. */
  range: { min: number; max: number } | null
  setRange: (range: { min: number; max: number } | null) => void
  pick: { field: CalculatorField; value: number; seq: number } | null
  apply: (field: CalculatorField, value: number) => void
}
export const LevelsContext = createContext<Levels | null>(null)
