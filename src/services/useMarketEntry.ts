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
  data: T | null
  valid: T | null
  failed: boolean
  incomplete: boolean
  check: Exclude<MarketCheck, 'checking'>
  message?: string
}

export function useMarketEntry<T>(
  page: string | undefined,
  revision: number,
  load: (signal: AbortSignal) => Promise<T>,
  assess: (value: T) => MarketAssessment,
  failureText: string,
  key: string,
  onResult: (key: string, incomplete: boolean) => void,
  preserve?: (value: T, previous: T) => T,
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
      const prior = lastEntry.current?.valid ?? null
      const value = response !== null && prior !== null && preserve ? preserve(response, prior) : response
      const hasValue = value !== null && (usable || value !== response)
      const valid = hasValue ? value : prior
      const fallback = !hasValue && valid !== null && (failed || incomplete)
      const data = hasValue || !fallback ? value : valid
      const retained = failed && (fallback || hasValue && previous)
      const check = retained ? 'retained' : incomplete ? 'partial' : unconfigured ? 'unconfigured'
        : failed ? 'failed' : publication === 'unpublished' && value !== response ? 'unpublished-previous' : publication
      const message = failed
        ? (reason ?? failureText) + (retained ? ' · 이전 조회값 표시' : hasValue ? ' · 유효한 조회값 표시' : '')
        : fallback && reason ? reason + ' · 이전 조회값 표시' : undefined
      const next: Entry<T> = { revision, checkedAt: Date.now(), data, valid, failed, incomplete, check, message }
      lastEntry.current = next
      setEntry(next)
      setLoading(false)
      onResult(key, failed || incomplete)
    }
    void load(controller.signal).then(value => finish(value, assess(value)), error => finish(null, {
      outcome: 'failure', completeness: 'missing', publication: 'confirmed', usable: false,
      reason: marketRequestMessage(error, failureText),
    }))
  }, [page, revision, load, assess, failureText, key, onResult, preserve])

  const checking = !!page && (loading || !entry)
  return { entry, loading: checking, check: checking ? 'checking' as const : entry?.check }
}
