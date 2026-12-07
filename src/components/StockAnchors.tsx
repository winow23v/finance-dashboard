import { useEffect, useState } from 'react'

const sections = [
  { label: '시세', selector: '.stock-identity' },
  { label: '차트', selector: '.stock-history' },
  { label: '기술적 분석', selector: '.technical-summary' },
  { label: '재무 분석', selector: '.stock-fundamentals, .stock-insights' },
  { label: '수급·공시', selector: '.stock-insights' },
] as const

// Scrolls to sections of the stock detail without touching the hash router.
export function StockAnchors() {
  const [present, setPresent] = useState<string[]>([])
  useEffect(() => {
    const main = document.getElementById('main-content')
    if (!main) return
    const scan = () => {
      const found = sections.filter(({ selector }) => main.querySelector(selector)).map(({ label }) => label)
      setPresent(previous => previous.join() === found.join() ? previous : found)
    }
    scan()
    const observer = new MutationObserver(scan)
    observer.observe(main, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  if (present.length < 2) return null
  return <nav className="stock-anchors" aria-label="종목 상세 섹션">
    {sections.filter(({ label }) => present.includes(label)).map(({ label, selector }) =>
      <button key={label} type="button" onClick={() => {
        const target = document.getElementById('main-content')?.querySelector(selector)
        target?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
      }}>{label}</button>)}
  </nav>
}
