import { useEffect, useRef } from 'react'

type Candle = { open: number; close: number; high: number; low: number }
const step = 22
const frameGap = 1000 / 30

function nextCandle(last: number): Candle {
  const open = last
  const close = Math.max(0.12, Math.min(0.88, open + (Math.random() - 0.5) * 0.16))
  return { open, close, high: Math.max(open, close) + Math.random() * 0.04, low: Math.min(open, close) - Math.random() * 0.04 }
}

/** Login-screen only: a slow candlestick field that leans toward the pointer. Invented shapes, no market data, no requests.
 *  It stops while the tab is hidden or the screen is off, and draws one still frame under prefers-reduced-motion. */
export function GateBackdrop() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const style = getComputedStyle(element)
    const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
    let width = 0, height = 0, offset = 0, last = 0, frame = 0, running = false, visible = true
    let candles: Candle[] = []
    const pointer = { x: -999, y: -999 }
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      width = element.clientWidth; height = element.clientHeight
      element.width = Math.round(width * ratio); element.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const count = Math.ceil(width / step) + 3
      let level = 0.5
      candles = Array.from({ length: count }, () => { const candle = nextCandle(level); level = candle.close; return candle })
      draw()
    }
    const draw = () => {
      const up = color('--accent', '#3b82f6'), muted = color('--muted', '#8892a6')
      context.clearRect(0, 0, width, height)
      const top = height * 0.18, span = height * 0.64
      candles.forEach((candle, index) => {
        const x = index * step - offset
        const y = (value: number) => top + (1 - value) * span
        const near = Math.max(0, 1 - Math.hypot(x - pointer.x, y((candle.open + candle.close) / 2) - pointer.y) / 160)
        const lift = near * 10
        context.globalAlpha = 0.24 + near * 0.5
        context.strokeStyle = context.fillStyle = candle.close >= candle.open ? up : muted
        context.lineWidth = 1
        context.beginPath(); context.moveTo(x, y(candle.high) - lift); context.lineTo(x, y(candle.low) - lift); context.stroke()
        const bodyTop = y(Math.max(candle.open, candle.close)) - lift
        context.fillRect(x - 5, bodyTop, 10, Math.max(2, Math.abs(y(candle.open) - y(candle.close))))
      })
      context.globalAlpha = 1
    }
    const tick = (now: number) => {
      if (!running) return
      frame = requestAnimationFrame(tick)
      if (now - last < frameGap) return
      const dt = last ? Math.min(100, now - last) : frameGap
      last = now
      offset += dt * 0.012
      if (offset >= step) { offset -= step; candles.shift(); candles.push(nextCandle(candles[candles.length - 1].close)) }
      draw()
    }
    const sync = () => {
      const should = visible && !document.hidden && !reduced.matches
      if (should && !running) { running = true; last = 0; frame = requestAnimationFrame(tick) }
      if (!should && running) { running = false; cancelAnimationFrame(frame) }
    }
    const move = (event: PointerEvent) => { const box = element.getBoundingClientRect(); pointer.x = event.clientX - box.left; pointer.y = event.clientY - box.top; if (!running) draw() }
    const leave = () => { pointer.x = pointer.y = -999; if (!running) draw() }
    const observer = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; sync() })
    observer.observe(element)
    const observed = new ResizeObserver(resize)
    observed.observe(element)
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('pointerleave', leave)
    document.addEventListener('visibilitychange', sync)
    reduced.addEventListener('change', sync)
    resize(); sync()
    return () => {
      running = false; cancelAnimationFrame(frame); observer.disconnect(); observed.disconnect()
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerleave', leave)
      document.removeEventListener('visibilitychange', sync); reduced.removeEventListener('change', sync)
    }
  }, [])
  return <canvas ref={canvas} className="gate-canvas" aria-hidden="true" />
}
