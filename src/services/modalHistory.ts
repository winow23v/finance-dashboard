// The browser's back closes the open sheet instead of leaving the page. One history entry is held for as long as any
// modal <dialog> is open, however many are stacked; every showModal() in the app is covered, so callers do nothing.
// A dialog whose address already is a history entry (the #privacy layers) opts out with data-own-history.
export const closeRequest = 'finance:close-request'

const marker = 'financeModal'
const holding = () => !!(history.state as Record<string, unknown> | null)?.[marker]
const hold = () => history.pushState({ ...(history.state as object | null), [marker]: true }, '', location.href)

export function installModalHistory() {
  // Open sheets in the order they were opened, which is their top-layer order (DOM order is not).
  let stack: Element[] = []
  // True from our own history.back() until its popstate arrives: nothing is pushed in between.
  let releasing = false
  let timer = 0
  const settle = () => {
    window.clearTimeout(timer)
    // Deferred, so one sheet replacing another keeps the entry, and a link followed from a sheet replaces it first.
    timer = window.setTimeout(() => {
      if (releasing) return
      if (stack.length && !holding()) hold()
      else if (!stack.length && holding()) { releasing = true; history.back() }
    })
  }
  const scan = () => {
    const open = [...document.querySelectorAll('dialog:modal:not([data-own-history])')]
    const kept = stack.filter(dialog => open.includes(dialog))
    const next = [...kept, ...open.filter(dialog => !kept.includes(dialog))]
    if (next.length === stack.length && next.every((dialog, index) => dialog === stack[index])) return
    stack = next
    settle()
  }
  // A reload keeps history.state, but not the sheet that owned it.
  if (holding()) history.replaceState({ ...(history.state as object), [marker]: false }, '', location.href)
  new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  window.addEventListener('popstate', event => {
    // Route changes made by the app announce themselves with a synthetic event.
    if (!event.isTrusted) return
    if (releasing) { releasing = false; if (stack.length) settle(); return }
    scan()
    if (holding()) {
      // Arrived on an entry left behind by a sheet that is gone: it shows nothing of its own.
      if (!stack.length) settle()
      return
    }
    const top = stack.at(-1)
    if (!top) return
    const request = new Event(closeRequest, { cancelable: true })
    if (top.dispatchEvent(request)) (top as HTMLDialogElement).close()
    scan()
    settle()
  })
}
