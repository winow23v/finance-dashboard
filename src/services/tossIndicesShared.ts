import { useEffect, useState } from 'react'
import { getJson } from './apiFinanceService'
import { memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache'
import { parseTossIndices, type KrSessionPhase, type TossIndices } from './tossMarket'

// One shared read of the owner-only Toss KR indicators for every screen that shows them (market board, top strip,
// 1-minute summary). Each consumer polls every 30 s, but a response is reused for 25 s and in-flight requests are
// shared, so several consumers on one page still cause about one API call per 30 s.
const cache = createRequestCache<TossIndices>(4, 25_000)
const path = '/api/v1/toss/kr/indicators'
// Rankings and candles are re-read on every return to a market screen; without reuse a few taps between a stock and the
// market exhaust the member request limit. Minute data is reused for 25 s (polls are 30 s or longer), daily bars for 5 min.
const liveReads = createRequestCache<unknown>(16, 25_000)
const dailyReads = createRequestCache<unknown>(8, 5 * 60_000)
export function readTossShared(path: string, revision: number) {
  const reads = path.includes('interval=1d') ? dailyReads : liveReads
  return reads.load(JSON.stringify([memberDataEpoch(), path, revision]), () => getJson(path, false, undefined, 20_000))
}
export const indexCandlesPath = (symbol: string, minute: boolean) =>
  `/api/v1/toss/kr/indicators/${symbol}/candles?interval=${minute ? '1m&count=400' : '1d&count=240'}`

export const liveTossPhases: KrSessionPhase[] = ['pre', 'regular', 'after']

// Consumers without the page's refresh counter (stock detail, index page) pass 0 and share the newest one, so a manual
// refresh never leaves the indicators being polled under two keys.
let latestRevision = 0
export function useTossIndices(enabled: boolean, revision: number, everyMs = 30_000) {
  const [state, setState] = useState<{ revision: number; data: TossIndices | null; failed: boolean }>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let loaded = false
    const tick = async () => {
      if (!loaded || document.visibilityState === 'visible') {
        try {
          latestRevision = Math.max(latestRevision, revision)
          const data = await cache.load(String(latestRevision), async () => parseTossIndices(await getJson(path, false, undefined, 20_000)))
          loaded = true
          if (active) setState({ revision, data, failed: false })
        } catch {
          if (active) setState(previous => ({ revision, data: previous?.data ?? null, failed: true }))
        }
      }
      if (active) timer = setTimeout(tick, everyMs)
    }
    void tick()
    return () => { active = false; clearTimeout(timer) }
  }, [enabled, revision, everyMs])
  return enabled ? state : undefined
}

/** Toss KOSPI/KOSDAQ value that is at least as recent as the KRX close it would replace; null otherwise. */
export function tossIndexFor(data: TossIndices | null | undefined, id: 'kospi' | 'kosdaq', krxTradingDate?: string | null) {
  const row = data?.indices.find(index => index.symbol === id.toUpperCase())
  if (!row || row.value === null || !row.tradingDate) return null
  if (krxTradingDate && row.tradingDate < krxTradingDate) return null
  return { price: row.value, changePercent: row.changePercent, tradingDate: row.tradingDate,
    live: !!data?.session && liveTossPhases.includes(data.session.phase) }
}
