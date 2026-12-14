/**
 * iOS Safari draws the keyboard over the layout viewport. These variables let a bottom sheet or the search box follow the
 * part of the screen that is still visible. Returns the cleanup.
 */
export function followViewport(element: HTMLElement) {
  const viewport = window.visualViewport
  if (!viewport) return () => {}
  const fit = () => {
    element.style.setProperty('--sheet-viewport', viewport.height + 'px')
    element.style.setProperty('--sheet-keyboard', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
  }
  fit()
  viewport.addEventListener('resize', fit)
  viewport.addEventListener('scroll', fit)
  return () => { viewport.removeEventListener('resize', fit); viewport.removeEventListener('scroll', fit) }
}
