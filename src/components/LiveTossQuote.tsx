import { useEffect, useState } from 'react'
import { getJson } from '../services/apiFinanceService'

// Owner-only live price from the backend's single Toss WebSocket. Nothing is rendered when the owner API is not available,
// so ordinary members and un-activated deployments see no placeholder. The price is never presented as live when the socket is down.
type Live = { stream: { phase: string; resyncRequired: boolean; lastError: string | null }
  quotes: { symbol: string; live: boolean; trade: { price: number; volume: number | null; observedAt: string; currency: string | null; ageMs: number } | null }[] }
const device = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()).slice(2) + 'device0000' // memory only, not stored
const phaseText: Record<string, string> = { connected: '실시간 연결됨', connecting: '연결 중', reconnecting: '재연결 중', idle: '대기', 'not-enabled': '비활성' }
const kst = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

export function LiveTossQuote({ symbol }: { symbol: string }) {
  const [live, setLive] = useState<Live | null>(null)
  useEffect(() => {
    if (import.meta.env.VITE_DATA_MODE === 'sample') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const value = await getJson(`/api/v1/toss/stream/latest?v=${device}&focus=${encodeURIComponent(symbol)}`, false, controller.signal, 8_000) as Live
          if (!stopped && value?.stream && Array.isArray(value.quotes)) setLive(value)
        } catch { if (!stopped) setLive(null) }  // 401/403/404/503: owner API absent or disabled → show nothing
      }
      if (!stopped) timer = setTimeout(tick, 3_000)
    }
    void tick()
    return () => { stopped = true; clearTimeout(timer); controller.abort() }
  }, [symbol])
  const quote = live?.quotes.find(item => item.symbol === symbol.toUpperCase())
  if (!live || live.stream.phase === 'not-enabled') return null
  const connected = Boolean(quote?.live)
  return <p className="live-quote" role="status" data-live={connected} aria-live="off">
    <strong>{quote?.trade ? `${quote.trade.price.toLocaleString('ko-KR')} ${quote.trade.currency ?? ''}` : '체결 대기'}</strong>
    <span> · {phaseText[live.stream.phase] ?? live.stream.phase}</span>
    {quote?.trade && <span> · 체결 <time dateTime={quote.trade.observedAt}>{kst(quote.trade.observedAt)} KST</time>{!connected && ` · 마지막 값(${Math.round(quote.trade.ageMs / 1000)}초 전, 실시간 아님)`}</span>}
    {live.stream.resyncRequired && <span> · 재연결 후 REST 재확인 필요</span>}
    <small> · 토스증권 통합 시세(KRX+NXT / 미국 프리·정규·애프터 포함), 체결 단건 기준</small>
  </p>
}
