import { alignBenchmark, runBacktest, backtestConfig, type BacktestInput, type BacktestResult } from '../../vps-api/backtest-engine.mjs'
import { discoveryConfig } from '../../vps-api/discovery-signals-provider.mjs'
import { benchmarkSeries } from './benchmarkHistory'
import { readKrxStockHistory, readUsStockHistory } from './stockHistoryCache'
import { memberDataEpoch } from './memberTransport'
import { onMemberDataReset } from './requestCache'
import { usOwner } from './usOwnerData'

export { backtestConfig, defaultCapital, defaultCosts, normalizeParams, type BacktestInput, type BacktestResult, type BacktestTrade } from '../../vps-api/backtest-engine.mjs'

export type BacktestMarket = 'KR' | 'US'
export type BacktestBenchmark = { label: string; returnPercent: number; maxDrawdownPercent: number; curve: { date: string; equity: number }[] } | { reason: 'owner-only' | 'unavailable' | 'period' }
export type BacktestOutcome =
  | { status: 'unavailable'; reason: string; detail?: BacktestResult }
  | { status: 'ok'; result: Extract<BacktestResult, { status: 'ok' }>; name: string; basis: string; benchmark: BacktestBenchmark; ms: number }

const unavailableText: Record<string, string> = {
  'insufficient-history': '일봉 이력이 부족해 분석할 수 없습니다.',
  'price-basis-break': '분할·병합 등으로 가격 기준이 끊겨 분석할 수 없습니다.',
  'invalid-bars': '일봉 데이터에 이상이 있어 분석할 수 없습니다.',
  'invalid-params': '설정 값이 올바르지 않습니다.',
  'incomplete-history': '일봉에 빠진 거래일이 있어 분석할 수 없습니다.',
  'not-found': '종목을 찾을 수 없거나 일봉이 수집되지 않았습니다.',
  'not-published': '아직 일봉이 수집되지 않았습니다.',
  collecting: '일봉을 수집하는 중입니다. 잠시 후 다시 시도해 주세요.',
  'rate-limited': '요청이 많아 잠시 후 다시 시도해 주세요.',
  'provider-error': '데이터 공급처 오류로 불러오지 못했습니다.',
  failed: '데이터를 불러오지 못했습니다.',
}
export const unavailableMessage = (reason: string) => unavailableText[reason] ?? unavailableText.failed

type Loaded = { name: string; bars: { date: string; open: number; high: number; low: number; close: number; volume: number }[]; basis: string } | { reason: string }
const toBars = (bars: readonly { tradingDate: string; open: number; high: number; low: number; close: number; volume: number }[]) =>
  bars.map(({ tradingDate, open, high, low, close, volume }) => ({ date: tradingDate, open, high, low, close, volume }))

/** One stock's confirmed daily bars through the same readers, caches and owner/member sources as the analysis screens. */
async function loadBars(market: BacktestMarket, symbol: string): Promise<Loaded> {
  try {
    if (market === 'KR') {
      const data = await readKrxStockHistory(symbol)
      if (data.history.completeness !== 'complete') return { reason: 'incomplete-history' }
      return { name: data.name, bars: toBars(data.history.bars), basis: '수정 전 종가(분할·병합 미반영)' }
    }
    const data = await readUsStockHistory(symbol)
    if (data.status === 'unavailable') return { reason: data.reason }
    // Bars are read as consecutive sessions: a history with missing days would be skipped over, not refused by the engine.
    if (data.history.completeness !== 'complete') return { reason: 'incomplete-history' }
    const basis = data.history.adjustment === 'split-adjusted' ? '분할 수정 종가(토스, 소유자)' : '분할·배당 수정 종가(Yahoo)'
    return { name: symbol, bars: toBars(data.history.bars), basis }
  } catch (error) {
    const status = (error as { status?: number })?.status
    return { reason: status === 404 ? 'not-found' : status === 429 ? 'rate-limited' : 'failed' }
  }
}

// Same stock, same settings, same data day and versions give the same result: kept for the session, so a repeated run costs nothing.
/** A digest of every price in the series: a corrected bar or another provider gives another key, whatever the dates and length. */
function fingerprint(bars: Loaded extends infer L ? L extends { bars: infer B } ? B : never : never, basis: string) {
  let hash = 2166136261
  const mix = (text: string) => { for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0 }
  mix(basis)
  for (const bar of bars) mix(`${bar.date}|${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.volume};`)
  return hash.toString(36)
}
const runs = new Map<string, BacktestOutcome>()
onMemberDataReset(() => runs.clear())
const runLimit = 12

export async function runStockBacktest(market: BacktestMarket, symbol: string, input: Omit<BacktestInput, 'market'>): Promise<BacktestOutcome> {
  const loaded = await loadBars(market, symbol)
  if ('reason' in loaded) return { status: 'unavailable', reason: loaded.reason }
  const last = loaded.bars.at(-1)
  const key = JSON.stringify([memberDataEpoch(), market === 'US' && usOwner(), market, symbol, input, last?.date, loaded.bars.length, fingerprint(loaded.bars, loaded.basis),
    backtestConfig.version, discoveryConfig.version])
  const hit = runs.get(key)
  if (hit) { runs.delete(key); runs.set(key, hit); return hit }
  const started = performance.now()
  const result = runBacktest(loaded.bars, { ...input, market })
  const ms = Math.round((performance.now() - started) * 10) / 10
  if (result.status !== 'ok') return { status: 'unavailable', reason: result.reason, detail: result }
  const index = await benchmarkSeries(market)
  let benchmark: BacktestBenchmark
  if ('reason' in index) benchmark = { reason: index.reason }
  else {
    const aligned = alignBenchmark(index.points, result)
    benchmark = aligned ? { label: index.label, ...aligned } : { reason: 'period' }
  }
  const outcome: BacktestOutcome = { status: 'ok', result, name: loaded.name, basis: loaded.basis, benchmark, ms }
  runs.set(key, outcome)
  if (runs.size > runLimit) runs.delete(runs.keys().next().value!)
  return outcome
}
