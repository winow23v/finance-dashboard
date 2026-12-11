import { financialNumber, financialPercent } from '../services/financialNumbers'
import { InfoTip } from './InfoTip'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { useEffect, useState } from 'react'
import { ChartNoAxesCombined } from 'lucide-react'
import { FinanceApiError, getEconomyIndicators } from '../services/apiFinanceService'
import type { EconomyIndicators, Indicator } from '../types/finance'


const frequencyLabels = { daily: '일별', 'daily-7-day': '일별 · 주 7일', monthly: '월별' }

type EconomyResult =
  | { status: 'loaded'; data: EconomyIndicators | null }
  | { status: 'error'; message: string; rateLimited: boolean }

export function Economics({ api, demo, detailed, revision, onRefreshReady, onRefreshResult, onData, onState }: {
  onState?: (state: 'loading' | 'error' | 'off' | 'ready') => void
  onData?: (rows: EconomyIndicators['indicators'] | undefined) => void; api: boolean; demo?: Indicator[]; detailed: boolean; revision: number; onRefreshReady: (ready: boolean) => void; onRefreshResult?: (key: string, failed: boolean) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ revision: number; attempt: number; result: EconomyResult }>()
  const current = result?.revision === revision && result.attempt === attempt ? result.result : undefined

  const ready = current !== undefined
  useEffect(() => { onRefreshReady(ready) }, [onRefreshReady, ready])

  useEffect(() => {
    if (!api) return
    const controller = new AbortController()
    function finish(result: EconomyResult) {
      if (!controller.signal.aborted) setResult({ revision, attempt, result })
    }
    // Watchdog: whatever happens to the request, the card leaves the loading state after 20 s.
    const watchdog = window.setTimeout(() => {
      finish({ status: 'error', message: '경제지표 응답이 지연되고 있습니다.', rateLimited: false })
      controller.abort()
    }, 20_000)
    getEconomyIndicators(controller.signal).finally(() => window.clearTimeout(watchdog)).then(
      data => finish({ status: 'loaded', data }),
      error => {
        const code = error instanceof FinanceApiError ? error.code : undefined
        const rateLimited = code === 'FRED_RATE_LIMITED' || (error instanceof FinanceApiError && error.status === 429)
        const message = code === 'FRED_CONFIGURATION_MISSING' ? '서버의 FRED 연결 설정을 확인하지 못했습니다.'
          : code === 'FRED_AUTH_REJECTED' || code === 'FRED_ACCESS_DENIED' ? 'FRED 공급자가 조회를 허용하지 않았습니다.'
          : rateLimited ? 'FRED 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.'
          : '경제지표를 불러오지 못했습니다.'
        finish({ status: 'error', message, rateLimited })
      },
    )
    return () => { window.clearTimeout(watchdog); controller.abort() }
  }, [api, revision, attempt])

  const live = current?.status === 'loaded' ? current.data : undefined
  const refreshFailed = current?.status === 'error'
  useEffect(() => { onData?.(live?.indicators) }, [live, onData])
  const state = !current ? 'loading' : current.status === 'error' ? 'error' : current.data === null ? 'off' : 'ready'
  useEffect(() => { onState?.(state) }, [state, onState])
  useEffect(() => { if (ready) onRefreshResult?.('fred', refreshFailed) }, [ready, refreshFailed, revision, onRefreshResult])
  const rows = api ? live?.indicators : demo
  return <section className="panel economy-panel">
    <div className="panel-heading">
      <div><h2><ChartNoAxesCombined size={17} aria-hidden="true" /> 주요 경제지표</h2><p>미국 거시경제 지표</p></div>
      {(!api || live) && <span className="badge">{api ? '공표 관측값' : 'DEMO · 샘플 데이터'}</span>}
    </div>
    {api && !current && <div className="indicator-grid indicator-skeleton" role="status" aria-label="경제지표를 불러오는 중입니다">
      {Array.from({ length: 6 }, (_, index) => <div key={index} className="indicator-card skeleton-card" aria-hidden="true"><i /><i /><i /></div>)}
    </div>}
    {api && current?.status === 'error' && <div className="state data-message" data-state={current.rateLimited ? 'rate-limited' : 'error'}>
      <p role="alert">{current.message}</p>
      <button className="button" onClick={() => setAttempt(value => value + 1)}>다시 시도</button>
    </div>}
    {api && live === null && <p className="state data-message" data-state="unavailable" role="status">FRED 실데이터 연동이 꺼져 있습니다.</p>}
    {(!api && !rows?.length) && <p className="state data-message" data-state="empty" role="status">표시할 경제지표가 없습니다.</p>}
    {!!rows?.length && <ul className="indicator-grid">
      {rows.map((item: Indicator | EconomyIndicators['indicators'][number]) => <li key={item.id} className="indicator-card">
        <header className="indicator-card-head">
          <h3>{item.name}</h3>
          <InfoTip label={item.name + ' 관측 정보'}>
            <dl className="info-list">
              {item.unit === 'index' && <div><dt>기준</dt><dd>지수 (1982–84=100)</dd></div>}
              {'frequency' in item && item.frequency && <div><dt>주기</dt><dd>{frequencyLabels[item.frequency]}</dd></div>}
              {'previousObservationDate' in item && item.previousObservationDate && <div><dt>비교 관측일</dt><dd>{item.previousObservationDate}</dd></div>}
              {item.releaseDate && <div><dt>발표일</dt><dd>{item.releaseDate}</dd></div>}
              {'source' in item && item.source && <div><dt>출처</dt><dd><a className="text-link" href={item.source.url}>{item.source.name}</a></dd></div>}
            </dl>
          </InfoTip>
        </header>
        {'stale' in item && item.stale && <small className="status-dot" data-tone="delayed"><i aria-hidden="true" />오래된 관측값</small>}
        <strong className="economic-value" data-state={item.value === null ? 'unpublished' : 'stale' in item && item.stale ? 'stale' : undefined}>{item.value === null
          ? (item.id === 'CPIAUCSL_YOY' && (!('missingReason' in item) || item.missingReason !== 'CURRENT_MISSING')
            ? '전년 동월 관측값 없음' : '미발표 / 관측값 없음') : item.unit === 'index'
          ? financialNumber(item.value) : financialPercent(item.value)}</strong>
        <small className="basis-line">{item.observationDate ? <><time dateTime={item.observationDate}>{item.observationDate}</time> 관측</> : '관측일 미확인'}</small>

        <dl className="economic-change">
          {'change' in item && item.change != null && item.previousObservationDate && <div>
            <dt>{item.frequency === 'monthly' ? '전월 대비' : '직전 관측 대비'}</dt>
            <dd>{financialNumber(item.change, 2, true)}{item.unit === '%' ? '%p' : 'pt'}</dd>
          </div>}
          {'comparisonPeriod' in item && item.comparisonPeriod && <div><dt>전년 동월 기준</dt>
            <dd><time dateTime={item.comparisonPeriod}>{item.comparisonPeriod.slice(0, 7)}</time></dd></div>}
        </dl>
      </li>)}
    </ul>}
    {live && detailed && <div className="indicator-notice">
      <p>공식 발표일 확인에는 원 제공기관의 별도 발표 자료가 필요합니다.</p>
    </div>}
  </section>
}
