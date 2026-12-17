import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { readKrxStockHistory, readUsStockHistory } from '../../services/stockHistoryCache'
import type { MarketSymbol } from '../../types/marketSymbol'

const width = 72, height = 24, sessions = 20
// Narrow phones draw only the closes that came with the observation and never request a history for this.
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

/** Draws up to 20 confirmed daily closes. The dates, when known, are part of the label. */
export function SparklineSvg({ values, from, to }: { values: number[]; from?: string; to?: string }) {
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  const points = values.map((value, index) => `${(index / (values.length - 1) * width).toFixed(1)},${(height - 2 - (value - min) / span * (height - 4)).toFixed(1)}`).join(' ')
  const tone = values.at(-1)! > values[0] ? 'up' : values.at(-1)! < values[0] ? 'down' : 'flat'
  const range = from && to ? ` (${from}~${to})` : ''
  const fill = 'spark' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  return <svg className="sparkline" data-tone={tone} viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img"
    aria-label={`최근 ${values.length}거래일 종가 추이 ${tone === 'up' ? '상승' : tone === 'down' ? '하락' : '보합'}${range}`}>
    <defs><linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stopColor="currentColor" stopOpacity=".22" /><stop offset="1" stopColor="currentColor" stopOpacity="0" />
    </linearGradient></defs>
    <polygon points={`0,${height} ${points} ${width},${height}`} fill={`url(#${fill})`} />
    <polyline points={points} fill="none" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
  </svg>
}

/**
 * 20-session close sparkline. `recent` comes with the watchlist observations (no extra request). Without it (older API)
 * the overview falls back to the cached daily history the stock page uses, except on narrow phones.
 */
export function Sparkline({ listing, recent }: { listing: MarketSymbol; recent?: { closes: number[]; from: string; to: string } }) {
  const key = listing.market + ':' + listing.symbol
  const [state, setState] = useState<{ key: string; values: number[] | null }>()
  const narrow = useSyncExternalStore(subscribe, isNarrow, () => false)
  const fallback = !recent && !narrow
  useEffect(() => {
    if (!fallback) return
    let active = true
    void rememberedCloses(key, listing).then(values => { if (active) setState({ key, values }) })
    return () => { active = false }
  }, [key, listing, fallback])
  if (recent && recent.closes.length >= 2) return <SparklineSvg values={recent.closes} from={recent.from} to={recent.to} />
  const values = state?.key === key ? state.values : undefined
  if (!recent && !narrow && values === undefined) return <span className="sparkline" aria-hidden="true" />
  if (!values || values.length < 2) return <span className="sparkline sparkline-empty" role="img" aria-label="최근 가격 이력 미확보" title="최근 가격 이력 미확보">—</span>
  return <SparklineSvg values={values} />
}
