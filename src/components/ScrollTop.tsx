import { useEffect, useState } from 'react'
import { ArrowUp } from 'lucide-react'

const threshold = 700
const idleMs = 2500

/**
 * Appears only well past the first screen, when the reader scrolls back up, and leaves again after a short pause,
 * so it does not sit over the right-hand figures while they are being read.
 */
export function ScrollTop() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    let last = window.scrollY
    let timer: number | undefined
    const check = () => {
      const top = window.scrollY
      const delta = top - last
      last = top
      if (top <= threshold) setShown(false)
      else if (delta < -4) {
        setShown(true)
        window.clearTimeout(timer)
        timer = window.setTimeout(() => setShown(false), idleMs)
      } else if (delta > 4) setShown(false)
    }
    window.addEventListener('scroll', check, { passive: true })
    return () => { window.removeEventListener('scroll', check); window.clearTimeout(timer) }
  }, [])
  if (!shown) return null
  return <button type="button" className="icon-button scroll-top" aria-label="맨 위로" title="맨 위로"
    onClick={() => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}>
    <ArrowUp size={16} aria-hidden="true" /></button>
}
