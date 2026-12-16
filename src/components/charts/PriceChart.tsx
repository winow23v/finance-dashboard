import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  AreaSeries, type AutoscaleInfo, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, TickMarkType, TrackingModeExitMode, createChart,
  type IPriceLine, type ISeriesApi, type MouseEventParams, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts'
import { barSummary, paddedRange } from '../../services/chartMath'
import { financialNumber, financialPercent } from '../../services/financialNumbers'

export type ChartBar = { time: string; open?: number; high?: number; low?: number; close: number; volume?: number }
/** `scale: 'volume'` draws the line on the volume histogram's overlay scale (e.g. volume moving averages). */
export type ChartLine = { id: string; label: string; color: string; points: { time: string; value: number }[]; scale?: 'volume' }
/** An indicator drawn in a second pane of the same chart, so it shares the time axis, the crosshair and the touch handling. */
export type ChartPane = {
  lines: ChartLine[]
  histogram?: { label: string; points: { time: string; value: number }[] }
  levels?: number[]
  digits: 1 | 2
}
/** A level to emphasise on the main series (support, resistance). It never widens the price axis. */
export type ChartMark = { price: number; label: string }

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
  marks?: ChartMark[]
  /** Must keep one identity between renders, like `bars` and `lines`. */
  pane?: ChartPane
  /** 'value' for single-value series (rates, statistics): the header states date, value and change only. */
  readout?: 'price' | 'value'
}

// Defaults must keep one identity: the chart effect depends on them and sets state, so a new [] each render
// would destroy and rebuild the chart for ever.
const EMPTY_BARS: ChartBar[] = []
const EMPTY_LINES: ChartLine[] = []
const PANE_HEIGHT = 160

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

// The values under the crosshair (else the latest bar). It owns its state, so moving the crosshair re-renders nothing else.
function CrosshairHeader({ bars, intraday, timeZone, formatPrice, readout, publish, pane }: {
  pane?: ChartPane
  readout?: 'price' | 'value'; bars: ChartBar[]; intraday?: boolean; timeZone: string; formatPrice?: (value: number) => string; publish: { current: (time?: string) => void }
}) {
  const [time, setTime] = useState<string>()
  publish.current = setTime
  const summary = barSummary(bars, time)
  if (!summary) return null
  const { bar, change } = summary
  const price = (value: number | undefined) => value === undefined ? '—' : formatPrice ? formatPrice(value) : financialNumber(value)
  // A time that cannot be parsed is shown as given: throwing here would take the whole screen down.
  const when = intraday && !Number.isNaN(Date.parse(bar.time)) ? new Intl.DateTimeFormat('ko-KR', { timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(bar.time)) : bar.time
  return <dl className="chart-readout num" data-active={time !== undefined || undefined}>
    <div className="chart-readout-date"><dt className="sr-only">일시</dt><dd><time dateTime={bar.time}>{when}</time></dd></div>
    {readout !== 'value' && <><div><dt>시</dt><dd>{price(bar.open)}</dd></div><div><dt>고</dt><dd>{price(bar.high)}</dd></div>
      <div><dt>저</dt><dd>{price(bar.low)}</dd></div></>}<div><dt>{readout === 'value' ? '값' : '종'}</dt><dd>{price(bar.close)}</dd></div>
    <div title={intraday ? '직전 분봉 대비' : '직전 봉 종가 대비'}><dt>{intraday ? '직전봉' : '등락'}</dt>
      <dd className={change ? change.amount > 0 ? 'up' : change.amount < 0 ? 'down' : undefined : undefined}>{change ? financialPercent(change.percent, true) : '—'}</dd></div>
    {pane && [...pane.lines, ...(pane.histogram ? [pane.histogram] : [])].map(series => {
      const value = series.points.find(point => point.time === bar.time)?.value
      return <div key={series.label}><dt>{series.label}</dt><dd>{financialNumber(value ?? null, pane.digits)}</dd></div>
    })}
  </dl>
}

/**
 * TradingView Lightweight Charts wrapper. The attribution logo is disabled because it injects a <style>
 * element the CSP blocks; the visible caption below every chart keeps the required TradingView attribution.
 */
export function PriceChart({ bars = EMPTY_BARS, lines = EMPTY_LINES, mode = 'area', volume = false, height = 300, intraday, timeZone = 'Asia/Seoul', baseline, label, formatPrice, marks, pane, readout }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const publish = useRef<(time?: string) => void>(() => {})
  const main = useRef<ISeriesApi<SeriesType>>(null)
  // Bumped whenever the chart is rebuilt, so the emphasised levels are drawn again on the new series.
  const [built, setBuilt] = useState(0)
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
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: colors.text, fontFamily: colors.font, fontSize: 12, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: colors.grid } },
      // 5% of the visible price range above and below (more below when volume bars share the pane).
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .05, bottom: volume ? .24 : .05 } },
      timeScale: { borderVisible: false, timeVisible: !!intraday, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true, ...zoned },
      crosshair: { mode: CrosshairMode.Magnet, vertLine: { color: colors.line, labelBackgroundColor: colors.line }, horzLine: { color: colors.line, labelBackgroundColor: colors.line } },
      localization: { locale: 'ko-KR', dateFormat: 'yyyy-MM-dd', ...(formatPrice ? { priceFormatter: formatPrice } : {}),
        ...(intraday ? { timeFormatter: (time: Time) => md.format(instant(time)) + ' ' + hm.format(instant(time)) } : {}) },
      // Vertical swipes scroll the page; a long press starts the crosshair and lifting the finger ends it. Pinch zoom is the default.
      handleScroll: { vertTouchDrag: false },
      trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd },
    })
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
      // The axis follows the drawn prices only; reference and average lines never stretch it.
      series.main.applyOptions({ autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original()
        return info?.priceRange ? { ...info, priceRange: paddedRange(info.priceRange.minValue, info.priceRange.maxValue) } : info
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
        : { color: resolveColor(line.color), lineWidth: 1, priceLineVisible: false, lastValueVisible: false,
          // Overlays leave the price axis alone; a chart made only of lines is scaled by them.
          ...(bars.length && { autoscaleInfoProvider: () => null }) })
      item.setData(line.points.map(point => ({ time: toTime(point.time, intraday), value: point.value })))
      series.lines.set(line.id, item)
    }
    if (pane) {
      const format = { type: 'custom' as const, minMove: 10 ** -pane.digits, formatter: (value: number) => financialNumber(value, pane.digits) }
      let first: ISeriesApi<SeriesType> | undefined
      if (pane.histogram) {
        const item = api.addSeries(HistogramSeries, { color: colors.text + '80', priceFormat: format, lastValueVisible: false, priceLineVisible: false }, 1)
        item.setData(pane.histogram.points.map(point => ({ time: toTime(point.time, intraday), value: point.value })))
        first = item
      }
      for (const line of pane.lines) {
        const item = api.addSeries(LineSeries, { color: resolveColor(line.color), lineWidth: 1, priceFormat: format, lastValueVisible: false, priceLineVisible: false }, 1)
        item.setData(line.points.map(point => ({ time: toTime(point.time, intraday), value: point.value })))
        first ??= item
      }
      for (const price of pane.levels ?? []) first?.createPriceLine({ price, color: colors.text, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true })
      api.panes()[1]?.setHeight(PANE_HEIGHT)
    }
    api.timeScale().fitContent()
    main.current = series.main ?? null
    setBuilt(value => value + 1)

    const times = new Map(bars.map(bar => [fromTime(toTime(bar.time, intraday)), bar.time]))
    const move = (event: MouseEventParams) => publish.current(event.time && event.point ? times.get(fromTime(event.time)) : undefined)
    api.subscribeCrosshairMove(move)
    return () => {
      api.unsubscribeCrosshairMove(move)
      publish.current(undefined)
      main.current = null
      api.remove()
    }
  }, [bars, lines, mode, volume, intraday, timeZone, baseline, formatPrice, pane, paletteVersion])

  // Emphasised levels are added to the existing series: hovering them never rebuilds the chart.
  useEffect(() => {
    const series = main.current
    if (!series || !marks?.length) return
    const drawn: IPriceLine[] = marks.map(mark => series.createPriceLine({ price: mark.price, title: mark.label, color: css('--accent'), lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true }))
    return () => { if (main.current === series) for (const line of drawn) series.removePriceLine(line) }
  }, [marks, built])

  return <figure className="price-chart">
    <CrosshairHeader bars={bars} intraday={intraday} timeZone={timeZone} formatPrice={formatPrice} readout={readout} publish={publish} pane={pane} />
    <div ref={host} className="price-chart-canvas" role="img" aria-label={pane ? label + ' · 보조 지표 ' + pane.lines.map(line => line.label).join(', ') : label} style={{ height: height + (pane ? PANE_HEIGHT : 0) }} />
    {(lines.length > 0 || !!pane?.lines.length) && <ul className="chart-legend" aria-label="차트 범례">
      {[...lines, ...(pane?.lines ?? [])].map(line => <li key={line.id}><i className="chart-legend-swatch" data-dashed={line.scale === 'volume' || undefined} style={{ color: line.color }} aria-hidden="true" />{line.label}</li>)}
    </ul>}
    <figcaption className="chart-credit">
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">Charting by TradingView</a>
    </figcaption>
  </figure>
}
