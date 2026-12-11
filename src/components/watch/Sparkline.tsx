import { useEffect, useState, useSyncExternalStore } from 'react'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import type { MarketSymbol } from '../../types/marketSymbol'

const width = 72, height = 24, sessions = 20
// Hidden on narrow phones (cockpit.css); skip the history request there too.
const narrowQuery = '(max-width: 480px)'
const subscribe = (change: () => void) => {
  const media = matchMedia(narrowQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}
const isNarrow = () => matchMedia(narrowQuery).matches

// The shared history cache keeps only complete, current histories; remember every outcome here (incl. "no history")
// so revisiting the overview does not re-request a symbol whose history was incomplete a moment ago.
const remembered = new Map<string, { at: number; values: Promise<number[] | null> }>()
const ttl = 5 * 60_000
function rememberedCloses(key: string, listing: MarketSymbol) {
  const hit = remembered.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.values
  const values = closes(listing).catch(() => null)
  remembered.set(key, { at: Date.now(), values })
  return values
}

async function closes(listing: MarketSymbol): Promise<number[] | null> {
  const data = listing.market === 'KR' ? await readKrxStockHistory(listing.symbol) : await readUsStockHistory(listing.symbol)
  if ('status' in data && data.status === 'unavailable') return null
  const bars = data.history?.bars ?? []
  return bars.slice(-sessions).map(bar => bar.close)
}

/** 20-session close sparkline from the same cached daily history the stock page uses; nothing is drawn when it is missing. */
export function Sparkline({ listing }: { listing: MarketSymbol }) {
  const key = listing.market + ':' + listing.symbol
  const [state, setState] = useState<{ key: string; values: number[] | null }>()
  const narrow = useSyncExternalStore(subscribe, isNarrow, () => false)
  useEffect(() => {
    if (narrow) return
    let active = true
    void rememberedCloses(key, listing).then(values => { if (active) setState({ key, values }) })
    return () => { active = false }
  }, [key, listing, narrow])
  const values = state?.key === key ? state.values : undefined
  if (narrow) return null
  if (!values || values.length < 2) return <span className="sparkline" aria-hidden="true" />
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  const points = values.map((value, index) => `${(index / (values.length - 1) * width).toFixed(1)},${(height - 2 - (value - min) / span * (height - 4)).toFixed(1)}`).join(' ')
  const tone = values.at(-1)! > values[0] ? 'up' : values.at(-1)! < values[0] ? 'down' : 'flat'
  return <svg className="sparkline" data-tone={tone} viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img"
    aria-label={`최근 ${values.length}거래일 종가 추이 ${tone === 'up' ? '상승' : tone === 'down' ? '하락' : '보합'}`}>
    <polyline points={points} fill="none" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
  </svg>
}
