import { useEffect, useState } from 'react'
import { getJson, isNumber, isRecord } from './apiFinanceService'

export type Vix = { value: number; change: number | null; changePercent: number | null; tradingDate: string; source: string }
/**
 * Admin accounts only: Cboe VIX daily close from /api/v1/market/us/vix (the server checks the role; other accounts never
 * call it). null while loading or when the feature is off (card hidden), 'error' when the read failed.
 */
export function useVix(enabled: boolean) {
  const [vix, setVix] = useState<Vix | null | 'error'>(null)
  useEffect(() => {
    if (!enabled) { setVix(null); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const body = await getJson('/api/v1/market/us/vix', false, controller.signal, 12_000)
        // enabled: false — the source is switched off on the server; the card stays hidden and is not polled.
        if (isRecord(body) && body.enabled === false) { setVix(null); return }
        if (!isRecord(body) || !isNumber(body.value) || typeof body.tradingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.tradingDate)) throw new Error('Invalid VIX')
        setVix({ value: body.value, change: isNumber(body.change) ? body.change : null, changePercent: isNumber(body.changePercent) ? body.changePercent : null,
          tradingDate: body.tradingDate, source: typeof body.source === 'string' ? body.source : 'Cboe' })
      } catch {
        if (controller.signal.aborted) return
        setVix('error')
      }
      // The server keeps the close for 30 minutes; one read per half hour is enough and never loops on failure.
      if (!controller.signal.aborted) timer = setTimeout(load, 30 * 60_000)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [enabled])
  return vix
}
