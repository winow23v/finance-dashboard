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

export type LongTech = 'met' | 'near' | 'overheated'
export type LongRow = { m: 'KR'; x: string; s: string; n: string; tech: LongTech; reasons: string[]; capUnknown: boolean
  open: number; high: number; low: number; close: number; change: number; money: number; marketCap: number | null
  sma: number; gap: number; volumeRatio: number | null
  breakout: { date: string; close: number; sessionsAgo: number; volumeRatio: number | null }
  values: { ema20: number | null; ema50: number | null; rsi: number | null; macd: number | null; atr: number | null; resistance: number } }
export const longStrategy: StrategyDefinition
export const longBreakoutMinBars: number
export const longTechLabels: Readonly<Record<LongTech, string>>
export const longReasonLabels: Readonly<Record<string, string>>
export function sma(values: number[], window: number): (number | null)[]
export function atr(bars: Bar[], period?: number): number | null
export function longExcluded(info: { name?: string; shareClass?: string }): boolean
export function longClassKnown(info: { shareClass?: string }): boolean
export function longTimeline(bars: Bar[]): (string[] | null)[]
export function evaluateLongBreakout(bars: Bar[], extra?: { older?: number[]; marketCap?: number | null }):
  { judged: boolean } & Partial<Omit<LongRow, 'm' | 'x' | 's' | 'n'>>
export function scenarioOf(row: Pick<LongRow, 'tech' | 'sma' | 'close' | 'breakout' | 'values'>):
  { ok: false; reason: string } | { ok: true; first: number[]; second: number[]; entry: number; stop: number; target1: number; target2: number; ratio: number; target1Basis: string; gapLimit: number }
