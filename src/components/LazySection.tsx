import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Mounts its content when it comes near the screen, so sections further down do not fetch before they are wanted.
 * Until then it holds a heading and a button, so it can still be found and opened without scrolling. */
export function LazySection({ title, children, onShow }: { title: string; children: ReactNode; onShow?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  const show = useRef(onShow)
  show.current = onShow
  const open = () => {
    setShown(true)
    show.current?.()
  }
  useEffect(() => {
    if (shown || !ref.current) return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      open()
    }, { rootMargin: '160px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [shown])
  return <div ref={ref} tabIndex={-1} className={shown ? 'lazy-section' : 'lazy-section waiting'}>{shown ? children : <>
    <h2 className="sr-only">{title}</h2>
    <button type="button" className="button" onClick={() => { open(); ref.current?.focus({ preventScroll: true }) }}>{title} 보기</button>
  </>}</div>
}
