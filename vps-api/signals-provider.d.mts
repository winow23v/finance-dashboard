export type SignalState = 'approach' | 'confirmed' | 'held' | 'exited'
export type SignalDefinition = { id: string; category: string; name: string; states: readonly SignalState[]; risk?: boolean
  summary: string; formula: string; window: string; rule: string; metric: string; caution: string }
export type Bar = { date: string; open: number; high: number; low: number; close: number; volume: number; turnover?: number }
export type ScreenRow = { m: 'KR' | 'US'; x: string; s: string; n: string; sig: string; st: SignalState; first: string; last: string; age: number
  v: Record<string, number | boolean>; money: number; all?: string[] }
export type Snapshot = { computedAt: string; computeMs: number; markets: Record<string, object>; hits: ScreenRow[] }
export const thresholds: Readonly<Record<string, number>>
export const categories: readonly { id: string; name: string }[]
export const signals: readonly SignalDefinition[]
export const stateNames: Readonly<Record<SignalState, string>>
export function signalById(id: string): SignalDefinition | undefined
export function isRisk(hit: { st: SignalState; sig: string }): boolean
export function screenSymbol(info: Pick<ScreenRow, 'm' | 'x' | 's' | 'n'>, bars: Bar[], context: { index?: Map<string, number> }, tally?: Record<string, number>): ScreenRow[]
export function overviewView(snapshot: Snapshot, options?: { owner?: boolean; watch?: string[]; top?: number }): unknown
export function listView(snapshot: Snapshot, options?: { owner?: boolean; signal?: string; state?: string; limit?: number }): unknown
export declare const dayFigureDate: (row: { sig: string; st: string; last: string }) => string

export declare const signalAge: (row: { st: SignalState; age: number }) => 'fresh' | 'held' | 'approach' | 'past'
