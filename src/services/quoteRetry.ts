const waits = [3_000, 12_000]

/**
 * When to read a price again after a failed request, or null to stop. Only passing failures are retried (network,
 * time-out, 429, 5xx), twice at most, never sooner than the server's Retry-After.
 */
export function retryDelayMs(error: unknown, attempt: number, cooldownMs = 0): number | null {
  if (attempt >= waits.length) return null
  const { status, retryAfterMs, name } = (error ?? {}) as { status?: number; retryAfterMs?: number; name?: string }
  const passing = typeof status === 'number' ? status === 429 || status >= 500 : name === 'TimeoutError' || name === 'TypeError'
  return passing ? Math.max(waits[attempt], retryAfterMs ?? 0, cooldownMs) : null
}
