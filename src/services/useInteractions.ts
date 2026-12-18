import { useEffect, useLayoutEffect } from 'react'

const finePointer = '(hover: hover) and (pointer: fine)'
const calm = '(prefers-reduced-motion: reduce)'

/** Cards marked data-tilt lean a few degrees toward a mouse pointer. One delegated listener, no state, no re-render;
 *  touch screens and reduced-motion users never get it. */
export function useCardTilt() {
  useEffect(() => {
    if (!window.matchMedia(finePointer).matches || window.matchMedia(calm).matches) return
    let card: HTMLElement | null = null
    let frame = 0
    const reset = () => { if (card) { card.style.removeProperty('--tilt-x'); card.style.removeProperty('--tilt-y') } }
    const move = (event: PointerEvent) => {
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-tilt]') ?? null
      if (target !== card) { reset(); card = target }
      if (!card) return
      const box = card.getBoundingClientRect()
      const x = (event.clientX - box.left) / box.width - 0.5, y = (event.clientY - box.top) / box.height - 0.5
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { card?.style.setProperty('--tilt-x', (-y * 4).toFixed(2) + 'deg'); card?.style.setProperty('--tilt-y', (x * 4).toFixed(2) + 'deg') })
    }
    const leave = () => { cancelAnimationFrame(frame); reset(); card = null }
    document.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerleave', leave)
    window.addEventListener('blur', leave)
    return () => { cancelAnimationFrame(frame); reset(); document.removeEventListener('pointermove', move); document.removeEventListener('pointerleave', leave); window.removeEventListener('blur', leave) }
  }, [])
}

/** Measures the current menu entry of each side menu so a CSS highlight can slide to it. The first placement does not animate. */
export function useNavIndicator(key: string) {
  useLayoutEffect(() => {
    const place = () => document.querySelectorAll<HTMLElement>('.side-navigation').forEach(nav => {
      const current = nav.querySelector<HTMLElement>('a[aria-current]')
      if (!current) { nav.removeAttribute('data-indicator'); return }
      nav.style.setProperty('--nav-y', current.offsetTop + 'px')
      nav.style.setProperty('--nav-h', current.offsetHeight + 'px')
      if (!nav.hasAttribute('data-indicator')) { nav.setAttribute('data-indicator', 'still'); requestAnimationFrame(() => requestAnimationFrame(() => nav.setAttribute('data-indicator', 'on'))) }
    })
    place()
    const nav = document.querySelector('.side-navigation')
    const observer = nav ? new ResizeObserver(place) : null
    if (nav) observer?.observe(nav)
    return () => observer?.disconnect()
  }, [key])
}
