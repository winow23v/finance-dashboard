import { useEffect, useState } from 'react'
import { ArrowUp } from 'lucide-react'

/** Appears only after scrolling well past the first screen. */
export function ScrollTop() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const check = () => setShown(window.scrollY > 700)
    window.addEventListener('scroll', check, { passive: true })
    check()
    return () => window.removeEventListener('scroll', check)
  }, [])
  if (!shown) return null
  return <button type="button" className="icon-button scroll-top" aria-label="맨 위로" title="맨 위로"
    onClick={() => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}>
    <ArrowUp size={18} aria-hidden="true" /></button>
}
