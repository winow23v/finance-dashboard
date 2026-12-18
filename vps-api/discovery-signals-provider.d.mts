export type DiscoveryState = 'new' | 'kept' | 'released'
export type StrategyDefinition = { id: string; name: string; rules: readonly string[] }
export type DiscoveryRow = { m: 'KR' | 'US'; x: string; s: string; n: string; st: DiscoveryState; first: string
  strategies: { id: string; st: DiscoveryState; first: string }[]
  close: number; change: number; money: number; risks: { id: string; value: number }[]
  values: { ema20: number; ema50: number; ema100: number; rsi: number; macd: number | null; volumeRatio: number | null; high60: number }
  signals?: { sig: string; st: string }[] }
export const discoveryConfig: Readonly<{ version: number; minBars: number }>
export const strategies: readonly StrategyDefinition[]
export function strategyById(id: string): StrategyDefinition | undefined
export const stateLabels: Readonly<Record<DiscoveryState, string>>
export const riskLabels: Readonly<Record<string, { name: string; rule: string }>>
import type { Bar } from './signals-provider.mjs'
export function exclusionOf(bars: Bar[], date: string): string | null
export function evaluateStock(bars: Bar[], market: 'KR' | 'US'): Omit<DiscoveryRow, 'm' | 'x' | 's' | 'n' | 'signals'> | null
export function strategyTimeline(bars: Bar[]): (string[] | null)[]
