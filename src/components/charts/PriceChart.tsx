import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  AreaSeries, type AutoscaleInfo, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, TickMarkType, createChart,
  type IChartApi, type ISeriesApi, type MouseEventParams, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts'

export type ChartBar = { time: string; open?: number; high?: number; low?: number; close: number; volume?: number }
/** `scale: 'volume'` draws the line on the volume histogram's overlay scale (e.g. volume moving averages). */
export type ChartLine = { id: string; label: string; color: string; points: { time: string; value: number }[]; scale?: 'volume' }
export type CrosshairValues = { time: string; open?: number; high?: number; low?: number; close?: number; volume?: number; lines?: Record<string, number> }

type Props = {
  bars?: ChartBar[]
  lines?: ChartLine[]
  mode?: 'area' | 'line' | 'candle'
  volume?: boolean
  height?: number
  /** Minute bars carry ISO timestamps; daily bars carry YYYY-MM-DD dates. */
  intraday?: boolean
  /** IANA zone for intraday axis labels (the canvas otherwise shows UTC). */
  timeZone?: string
  baseline?: number
  label: string
  formatPrice?: (value: number) => string
  onCrosshair?: (values: CrosshairValues | null) => void
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
/** Line colours may be given as `var(--token)`; the canvas needs the resolved value. */
const resolveColor = (color: string) => color.startsWith('var(') ? css(color.slice(4, -1)) || color : color
const toTime = (value: string, intraday?: boolean): Time => intraday
  ? Math.floor(Date.parse(value) / 1000) as UTCTimestamp
  : value.slice(0, 10) as Time
const fromTime = (time: Time): string => typeof time === 'number' ? new Date(time * 1000).toISOString()
  : typeof time === 'string' ? time : `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`

// Re-draw when the theme or the price-colour setting changes on <html>.
const paletteKey = () => `${document.documentElement.dataset.theme}:${document.documentElement.dataset.colors}`
function subscribePalette(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-colors'] })
  return () => observer.disconnect()
}
const usePaletteVersion = () => useSyncExternalStore(subscribePalette, paletteKey, () => '')

function palette() {
  return {
    text: css('--muted'), grid: css('--border-subtle'), line: css('--border-strong'), accent: css('--accent'),
    up: css('--up'), down: css('--down'), surface: css('--bg-surface'), font: css('--font-mono') || 'monospace',
  }
}

/**
 * TradingView Lightweight Charts wrapper. The attribution logo is disabled because it injects a <style>
 * element the CSP blocks; the visible caption below every chart keeps the required TradingView attribution.
 */
export function PriceChart({ bars = [], lines = [], mode = 'area', volume = false, height = 300, intraday, timeZone = 'Asia/Seoul', baseline, label, formatPrice, onCrosshair }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<IChartApi>(null)
  const crosshair = useRef(onCrosshair)
  crosshair.current = onCrosshair
  const paletteVersion = usePaletteVersion()

  useEffect(() => {
    const element = host.current
    if (!element) return
    const colors = palette()
    const hm = new Intl.DateTimeFormat('ko-KR', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const md = new Intl.DateTimeFormat('ko-KR', { timeZone, month: 'numeric', day: 'numeric' })
    const instant = (time: Time) => new Date(Number(time) * 1000)
    const zoned = intraday ? {
      tickMarkFormatter: (time: Time, type: TickMarkType) => type <= TickMarkType.DayOfMonth ? md.format(instant(time)) : hm.format(instant(time)),
    } : {}
    const api = createChart(element, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: colors.text, fontFamily: colors.font, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .12, bottom: volume ? .26 : .08 } },
      timeScale: { borderVisible: false, timeVisible: !!intraday, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true, ...zoned },
      crosshair: { mode: CrosshairMode.Magnet, vertLine: { color: colors.line, labelBackgroundColor: colors.line }, horzLine: { color: colors.line, labelBackgroundColor: colors.line } },
      localization: { locale: 'ko-KR', dateFormat: 'yyyy-MM-dd', ...(formatPrice ? { priceFormatter: formatPrice } : {}),
        ...(intraday ? { timeFormatter: (time: Time) => md.format(instant(time)) + ' ' + hm.format(instant(time)) } : {}) },
      handleScroll: { vertTouchDrag: false },
    })
    chart.current = api
    const series: { main?: ISeriesApi<SeriesType>; lines: Map<string, ISeriesApi<'Line'>> } = { lines: new Map() }

    if (bars.length) {
      const first = bars[0].close, last = bars.at(-1)!.close
      const trend = last >= (baseline ?? first) ? colors.up : colors.down
      if (mode === 'candle' && bars.every(bar => bar.open !== undefined && bar.high !== undefined && bar.low !== undefined)) {
        const candle = api.addSeries(CandlestickSeries, { upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, borderVisible: false })
        candle.setData(bars.map(bar => ({ time: toTime(bar.time, intraday), open: bar.open!, high: bar.high!, low: bar.low!, close: bar.close })))
        series.main = candle
      } else if (mode === 'line') {
        const line = api.addSeries(LineSeries, { color: trend, lineWidth: 2, priceLineVisible: false })
        line.setData(bars.map(bar => ({ time: toTime(bar.time, intraday), value: bar.close })))
        series.main = line
      } else {
        const area = api.addSeries(AreaSeries, { lineColor: trend, topColor: trend + '33', bottomColor: trend + '00', lineWidth: 2, priceLineVisible: false })
        area.setData(bars.map(bar => ({ time: toTime(bar.time, intraday), value: bar.close })))
        series.main = area
      }
      // A price line is not part of autoscale: without this a gap away from the base leaves the line off the chart.
      if (baseline !== undefined) series.main.applyOptions({ autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original()
        return info?.priceRange ? { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, baseline), maxValue: Math.max(info.priceRange.maxValue, baseline) } } : info
      } })
      if (baseline !== undefined) series.main.createPriceLine({ price: baseline, color: colors.line, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false })
      if (volume && bars.some(bar => bar.volume !== undefined)) {
        const histogram = api.addSeries(HistogramSeries, { priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false })
        api.priceScale('volume').applyOptions({ scaleMargins: { top: .8, bottom: 0 } })
        histogram.setData(bars.filter(bar => bar.volume !== undefined).map((bar, index, list) => ({
          time: toTime(bar.time, intraday), value: bar.volume!,
          color: (bar.close >= (bar.open ?? list[index - 1]?.close ?? bar.close) ? colors.up : colors.down) + '66',
        })))
      }
    }
    for (const line of lines) {
      const onVolume = line.scale === 'volume'
      const item = api.addSeries(LineSeries, onVolume
        ? { color: resolveColor(line.color), lineWidth: 1, priceScaleId: 'volume', priceFormat: { type: 'volume' }, lineStyle: LineStyle.Dashed, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }
        : { color: resolveColor(line.color), lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
      item.setData(line.points.map(point => ({ time: toTime(point.time, intraday), value: point.value })))
      series.lines.set(line.id, item)
    }
    api.timeScale().fitContent()

    const move = (event: MouseEventParams) => {
      if (!crosshair.current) return
      if (!event.time || !event.point) return crosshair.current(null)
      const main = series.main && event.seriesData.get(series.main) as Record<string, number> | undefined
      const bar = bars.find(item => fromTime(toTime(item.time, intraday)) === fromTime(event.time!))
      const values: CrosshairValues = { time: bar?.time ?? fromTime(event.time), ...(bar ?? {}) }
      if (main && 'value' in main) values.close = main.value
      if (series.lines.size) values.lines = Object.fromEntries([...series.lines].flatMap(([id, item]) => {
        const point = event.seriesData.get(item) as { value?: number } | undefined
        return point?.value === undefined ? [] : [[id, point.value]]
      }))
      crosshair.current(values)
    }
    api.subscribeCrosshairMove(move)
    return () => {
      api.unsubscribeCrosshairMove(move)
      api.remove()
      chart.current = null
    }
  }, [bars, lines, mode, volume, intraday, timeZone, baseline, formatPrice, paletteVersion])

  return <figure className="price-chart">
    <div ref={host} className="price-chart-canvas" role="img" aria-label={label} style={{ height }} />
    {lines.length > 0 && <ul className="chart-legend" aria-label="차트 범례">
      {lines.map(line => <li key={line.id}><i className="chart-legend-swatch" data-dashed={line.scale === 'volume' || undefined} style={{ color: line.color }} aria-hidden="true" />{line.label}</li>)}
    </ul>}
    <figcaption className="chart-credit">
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">Charting by TradingView</a>
    </figcaption>
  </figure>
}
