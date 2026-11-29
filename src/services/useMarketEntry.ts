import { useEffect, useRef, useState } from 'react'
import { marketRequestMessage } from './apiFinanceService'
import { canReuseMarketEntry } from './marketEntryPolicy'

type Publication = 'confirmed' | 'unpublished' | 'unpublished-previous'
export type MarketAssessment = {
  outcome: 'success' | 'failure'
  completeness: 'complete' | 'partial' | 'missing'
  publication: Publication
  usable: boolean
  previous?: boolean
  unconfigured?: boolean
  reason?: string
}
export type MarketCheck = 'checking' | 'partial' | 'failed' | 'retained' | 'unconfigured' | Publication

type Entry<T> = {
  revision: number
  checkedAt: number
  display: T | null
  lastValid: T | null
  failed: boolean
  incomplete: boolean
  lastCheck: { status: Exclude<MarketCheck, 'checking'>; message?: string }
}

export function useMarketEntry<T>(
  page: string | undefined,
  revision: number,
  load: (signal: AbortSignal) => Promise<T>,
  assess: (value: T) => MarketAssessment,
  failureText: string,
  key: string,
  onResult: (key: string, incomplete: boolean) => void,
  resolve?: (response: T | null, previous: T | null, previousDisplay: T | null) => { display: T | null; valid: T | null; restored: boolean },
) {
  const lastEntry = useRef<Entry<T>>(undefined)
  const [entry, setEntry] = useState<Entry<T>>()
  const [loading, setLoading] = useState(false)
  const inFlight = useRef<AbortController>(undefined)
  const active = !!page

  useEffect(() => () => {
    inFlight.current?.abort()
    inFlight.current = undefined
  }, [active, revision])

  useEffect(() => {
    if (!page || inFlight.current) return
    if (canReuseMarketEntry(lastEntry.current, revision, Date.now())) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    inFlight.current = controller
    setLoading(true)
    function finish(response: T | null, assessment: MarketAssessment) {
      if (controller.signal.aborted) return
      inFlight.current = undefined
      const { outcome, completeness, publication, usable, previous, unconfigured, reason } = assessment
      const failed = outcome === 'failure'
      const incomplete = completeness === 'partial'
      const prior = lastEntry.current?.lastValid ?? null
      const resolved = resolve?.(response, prior, lastEntry.current?.display ?? null)
      const value = resolved?.display ?? response
      const restored = resolved?.restored ?? false
      const hasValue = usable || restored
      const valid = resolved ? resolved.valid : usable ? response : prior
      const fallback = !resolved && !hasValue && valid !== null && (failed || incomplete)
      const data = fallback ? valid : value
      const retained = failed && (fallback || hasValue && previous || restored && !usable)
      const check = retained ? 'retained' : incomplete ? 'partial' : unconfigured ? 'unconfigured'
        : failed ? 'failed' : publication === 'unpublished' && restored ? 'unpublished-previous' : publication
      const message = failed
        ? (reason ?? failureText) + (retained ? ' · 이전 조회값 표시' : hasValue ? ' · 유효한 조회값 표시' : '')
        : fallback && reason ? reason + ' · 이전 조회값 표시' : undefined
      const next: Entry<T> = {
        revision, checkedAt: Date.now(), display: data, lastValid: valid, failed, incomplete,
        lastCheck: { status: check, message },
      }
      lastEntry.current = next
      setEntry(next)
      setLoading(false)
      onResult(key, failed || incomplete)
    }
    void load(controller.signal).then(value => finish(value, assess(value)), error => finish(null, {
      outcome: 'failure', completeness: 'missing', publication: 'confirmed', usable: false,
      reason: marketRequestMessage(error, failureText),
    }))
  }, [page, revision, load, assess, failureText, key, onResult, resolve])

  const checking = !!page && (loading || !entry)
  return { entry, loading: checking, check: checking ? 'checking' as const : entry?.lastCheck.status }
}
