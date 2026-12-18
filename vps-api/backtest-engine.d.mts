import type { Bar } from './signals-provider.mjs'
export type BacktestPeriod = '3M' | '6M' | '1Y'
export type TaxEntry = { from: string; percent: number | null }
export type BacktestParams = { market: 'KR' | 'US'; strategy: string; period: BacktestPeriod; sessions: number | null; capital: number
  feeBuyPercent: number; feeSellPercent: number; slipBuyPercent: number; slipSellPercent: number; taxSchedule: TaxEntry[]
  entryMode: 'new' | 'met'; exitOnRelease: boolean; stopLossPercent: number | null; takeProfitPercent: number | null; maxHoldDays: number | null }
export type BacktestInput = { market: 'KR' | 'US'; strategy: string; period: BacktestPeriod; sessions?: number; capital?: number
  feePercent?: number; feeBuyPercent?: number; feeSellPercent?: number; slippagePercent?: number; slipBuyPercent?: number; slipSellPercent?: number
  taxPercent?: number | null; taxSchedule?: TaxEntry[]; entryMode?: 'new' | 'met'; exitOnRelease?: boolean
  stopLossPercent?: number | null; takeProfitPercent?: number | null; maxHoldDays?: number | null }
export type BacktestTrade = { entryDate: string; entryPrice: number; shares: number; exitDate: string; exitPrice: number; entryReason: string
  exitReason: 'release' | 'stop' | 'take' | 'hold-days' | null; pnl: number; percent: number; days: number; taxPercent: number | null; open: boolean }
export type CurvePoint = { date: string; equity: number }
export type BacktestMetrics = { finalEquity: number; returnPercent: number; maxDrawdownPercent: number; cagrPercent: number | null; sharpe: number | null; trades: number
  openTrades: number; wins: number; losses: number; winRatePercent: number | null; realizedPnl: number; avgWin: number | null; avgLoss: number | null; payoff: number | null }
export type BacktestWindow = { from: string; to: string; baseline: string; sessions: number; requestedSessions: number; shortened: boolean }
export type BacktestUnavailable = { status: 'unavailable'; reason: 'invalid-params' | 'invalid-bars' | 'insufficient-history' | 'price-basis-break'; field?: string; sessions?: number; basisBreak?: string | null }
export type BacktestOk = { status: 'ok'; version: { backtest: number; discovery: number }; params: BacktestParams
  data: { lastDate: string; firstDate: string; sessions: number; basisBreak: string | null; adjustment: 'unadjusted' | 'adjusted' }
  window: BacktestWindow; metrics: BacktestMetrics
  costs: { feeBuyPercent: number; feeSellPercent: number; slipBuyPercent: number; slipSellPercent: number; tax: 'none' | 'partial' | 'applied'; unknownTaxSales: number; taxSchedule: TaxEntry[] }
  curve: CurvePoint[]; monthly: { month: string; percent: number }[]; trades: BacktestTrade[]; skipped: { date: string; reason: string }[]
  pending: { side: 'buy' | 'sell'; reason: string; signalDate: string } | null; hold: CurvePoint[]; holdMetrics: BacktestMetrics }
export type BacktestResult = BacktestUnavailable | BacktestOk
export type ComparisonRow = { id: string; metrics: BacktestMetrics; tax: 'none' | 'partial' | 'applied' }
export type Comparison = BacktestUnavailable | { status: 'ok'; params: BacktestParams; window: BacktestWindow; rows: ComparisonRow[]; version: { backtest: number; discovery: number }
  data: { lastDate: string; basisBreak: string | null } }
export type SplitResult = BacktestUnavailable | { status: 'ok'; analysis: BacktestOk; validation: BacktestOk; validationPercent: number }
export const backtestConfig: Readonly<{ version: number; periods: Readonly<Record<BacktestPeriod, number>>; minSessions: number; maxSessions: number; yearSessions: number
  basisJump: number; rateStaleDays: number; limits: Readonly<Record<string, readonly [number, number]> & { capital: Readonly<Record<'KR' | 'US', readonly [number, number]>> }> }>
export const defaultCapital: Readonly<Record<'KR' | 'US', number>>
export const koreanTaxSchedule: Readonly<{ source: string; KOSPI: readonly TaxEntry[]; KOSDAQ: readonly TaxEntry[] }>
export function taxScheduleFor(board: string): TaxEntry[] | null
export function normalizeParams(input: unknown): { ok: true; params: BacktestParams } | { ok: false; field: string }
export function runBacktest(bars: Bar[], input: BacktestInput, options?: { unadjusted?: boolean }): BacktestResult
export function compareStrategies(bars: Bar[], input: BacktestInput, options?: { unadjusted?: boolean }): Comparison
export function splitBacktest(bars: Bar[], input: BacktestInput, validationPercent: number, options?: { unadjusted?: boolean }): SplitResult
export function maxDrawdown(equity: number[]): number
export function sharpeOf(equity: number[]): number | null
export function annualized(start: number, end: number, from: string, to: string): number | null
export function alignBenchmark(points: { at: string; value: number }[], result: BacktestResult): { curve: CurvePoint[]; returnPercent: number; maxDrawdownPercent: number } | null
export function curveInWon(curve: CurvePoint[], rates: { at: string; value: number }[]): (CurvePoint & { rate: number })[] | null
export function wonSummary(won: (CurvePoint & { rate: number })[]): { startEquity: number; finalEquity: number; returnPercent: number; maxDrawdownPercent: number; cagrPercent: number | null
  sharpe: number | null; startRate: number; finalRate: number }
