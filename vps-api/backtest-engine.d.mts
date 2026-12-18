import type { Bar } from './signals-provider.mjs'
export type BacktestPeriod = '3M' | '6M' | '1Y'
export type BacktestParams = { market: 'KR' | 'US'; strategy: string; period: BacktestPeriod; capital: number; feePercent: number; taxPercent: number
  slippagePercent: number; entryMode: 'new' | 'met'; exitOnRelease: boolean; stopLossPercent: number | null; takeProfitPercent: number | null; maxHoldDays: number | null }
export type BacktestInput = Partial<Omit<BacktestParams, 'market' | 'strategy' | 'period'>> & { market: 'KR' | 'US'; strategy: string; period: BacktestPeriod }
export type BacktestTrade = { entryDate: string; entryPrice: number; shares: number; exitDate: string; exitPrice: number; entryReason: string
  exitReason: 'release' | 'stop' | 'take' | 'hold-days' | null; pnl: number; percent: number; days: number; open: boolean }
export type CurvePoint = { date: string; equity: number }
export type BacktestResult = { status: 'unavailable'; reason: 'invalid-params' | 'invalid-bars' | 'insufficient-history' | 'price-basis-break'; field?: string; sessions?: number; basisBreak?: string | null }
  | { status: 'ok'; version: { backtest: number; discovery: number }; params: BacktestParams
    data: { lastDate: string; firstDate: string; sessions: number; basisBreak: string | null; adjustment: 'unadjusted' | 'adjusted' }
    window: { from: string; to: string; baseline: string; sessions: number; requestedSessions: number; shortened: boolean }
    metrics: { finalEquity: number; returnPercent: number; maxDrawdownPercent: number; cagrPercent: number | null; sharpe: number | null; trades: number; openTrades: number
      wins: number; losses: number; winRatePercent: number | null; realizedPnl: number; avgWin: number | null; avgLoss: number | null; payoff: number | null }
    curve: CurvePoint[]; monthly: { month: string; percent: number }[]; trades: BacktestTrade[]; skipped: { date: string; reason: string }[]
    pending: { side: 'buy' | 'sell'; reason: string; signalDate: string } | null; hold: CurvePoint[] }
export const backtestConfig: Readonly<{ version: number; periods: Readonly<Record<BacktestPeriod, number>>; minSessions: number; yearSessions: number; basisJump: number
  limits: Readonly<Record<string, readonly [number, number]> & { capital: Readonly<Record<'KR' | 'US', readonly [number, number]>> }> }>
export const defaultCosts: Readonly<Record<'KR' | 'US', Readonly<{ feePercent: number; taxPercent: number; slippagePercent: number }>>>
export const defaultCapital: Readonly<Record<'KR' | 'US', number>>
export function normalizeParams(input: unknown): { ok: true; params: BacktestParams } | { ok: false; field: string }
export function runBacktest(bars: Bar[], input: BacktestInput, options?: { unadjusted?: boolean }): BacktestResult
export function maxDrawdown(equity: number[]): number
export function annualized(start: number, end: number, from: string, to: string): number | null
export function alignBenchmark(points: { at: string; value: number }[], result: BacktestResult): { curve: CurvePoint[]; returnPercent: number; maxDrawdownPercent: number } | null
