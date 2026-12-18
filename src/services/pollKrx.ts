export function pollKrx(refresh: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController()
  let timer: number | undefined
  const run = async () => {
    try {
      await refresh(controller.signal)
    } finally {
      if (!controller.signal.aborted) timer = window.setTimeout(run, 60_000)
    }
  }
  void run()
  return () => {
    controller.abort()
    window.clearTimeout(timer)
  }
}
