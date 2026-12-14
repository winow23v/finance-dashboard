import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'

export type Caption = { key: string; node: ReactNode }

const CAPTION_MS = 5000

/**
 * One summary caption at a time, with a thin segment per caption. Why it stops is kept apart: the viewer's own pause,
 * a mouse resting on the text, keyboard focus on a link and a hidden tab. A touch never pauses (its "hover" sticks).
 */
export function SummaryCaptions({ captions }: { captions: Caption[] }) {
  // `turn` restarts the clock and the progress line, also when the same caption is picked again.
  const [{ position, turn }, setStep] = useState({ position: 0, turn: 0 })
  // With reduced motion nothing advances until the viewer presses play.
  const [calm] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [stopped, setStopped] = useState(calm)
  const [hovered, setHovered] = useState(false)
  const [reading, setReading] = useState(false)
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden')
  const count = captions.length
  const index = position % count
  const running = count > 1 && !stopped && !hovered && !reading && !hidden
  const remaining = useRef({ turn: -1, ms: CAPTION_MS })

  // A focused link that a data refresh removes sends no blur event.
  useEffect(() => {
    if (reading && !document.activeElement?.closest('.caption-body, .caption-steps')) setReading(false)
  })

  useEffect(() => {
    const update = () => setHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  // One timer at most; a pause keeps the time already spent on the caption.
  useEffect(() => {
    if (remaining.current.turn !== turn) remaining.current = { turn, ms: CAPTION_MS }
    if (!running) return
    const clock = remaining.current
    const started = performance.now()
    const timer = setTimeout(() => setStep(step => ({ position: (step.position % count + 1) % count, turn: step.turn + 1 })), clock.ms)
    return () => {
      clearTimeout(timer)
      clock.ms = Math.max(0, clock.ms - (performance.now() - started))
    }
  }, [running, turn, count])

  // Keyboard focus on a link or a segment holds the text; the play button is left out so it can resume.
  const holdFocus = {
    onFocus: (event: FocusEvent) => setReading(event.target.matches(':focus-visible')),
    onBlur: () => setReading(false),
  }
  const pick = (next: number) => {
    setStopped(calm)
    setStep(step => ({ position: next, turn: step.turn + 1 }))
  }

  return <>
    <div className="caption-body" aria-live={running ? 'off' : 'polite'}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={() => setHovered(false)} {...holdFocus}>
      {captions.map((caption, item) => <p key={caption.key} className="caption" data-active={item === index}>{caption.node}</p>)}
    </div>
    {count > 1 && <>
      <div className="caption-controls">
        <span className="caption-count num">{index + 1}/{count}</span>
        <button type="button" className="icon-button caption-toggle" aria-label={stopped ? '자막 재생' : '자막 일시정지'}
          title={stopped ? '재생' : '일시정지'} onClick={() => setStopped(value => !value)}>
          {stopped ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}</button>
      </div>
      <div className="caption-steps" role="group" aria-label="자막 선택" {...holdFocus}>
        {captions.map((caption, item) => <button key={caption.key} type="button" aria-label={`${item + 1}번째 자막`}
          aria-current={item === index || undefined} onClick={() => pick(item)}>
          <i key={item === index ? turn : 'idle'} style={item === index
            ? { animationDuration: CAPTION_MS + 'ms', animationPlayState: running ? 'running' : 'paused' } : undefined} />
        </button>)}
      </div>
    </>}
  </>
}
