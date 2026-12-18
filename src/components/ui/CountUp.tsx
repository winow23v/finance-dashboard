import { useEffect, useRef, useState } from 'react'

const duration = 220

/** Shows a number and eases from the previous value to a new one. The first value is shown at once; reduced-motion users get no animation. */
export function CountUp({ value, format }: { value: number; format: (value: number) => string }) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const start = from.current
    if (start === value) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { from.current = value; setShown(value); return }
    const began = performance.now()
    let frame = 0
    const step = (now: number) => {
      const progress = Math.min(1, (now - began) / duration)
      const next = progress >= 1 ? value : start + (value - start) * (1 - (1 - progress) ** 3)
      from.current = next
      setShown(next)
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <>{format(shown)}</>
}
