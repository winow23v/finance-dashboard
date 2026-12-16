import { track } from '../services/analytics'
import { href, navigate } from '../services/routes'
import { PriceChart } from './charts/PriceChart'
import { InfoTip } from './InfoTip'
import { financialRate } from '../services/financialNumbers'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { useEffect, useMemo, useRef, useState } from 'react'
import { Settings2 } from 'lucide-react'
import { guestPreferences } from '../storage/guestStorage'
import { usePublicData } from '../services/usePublicData'
import { basisLabel, currencies, fxKey, historyCache, historyPath, isCurrency, pairs, refreshError, loadPreferences, maxCurrencies,
  parseHistory, periods, useFxLatest, type Currency } from '../services/fxRates'
export default function FxDashboard({ revision, requestedPair, onRefreshReady, onRefreshResult }: {
  revision: number; requestedPair?: string; onRefreshReady: (ready: boolean) => void; onRefreshResult?: (key: string, failed: boolean) => void
}) {
  // Display preferences are edited in 설정 only; this view just reads them.
  const [preferences] = useState(loadPreferences)
  const { reference, selected, yen100 } = preferences
  const [selection, setPair] = useState(pairs[0])
  const [requestedBase, requestedQuote] = requestedPair?.split('/') ?? []
  const directPair = isCurrency(requestedBase) && isCurrency(requestedQuote) && requestedBase !== requestedQuote
    ? requestedPair : undefined
  const [period, setPeriod] = useState<keyof typeof periods>('1M')
  const latestResult = useFxLatest(revision)
  const latest = latestResult?.data
  const pair = directPair ?? selection
  const availablePairs = [...new Set([...pairs, pair, ...selected.map(code => `${code}/${reference}`)])]
  const [base, quote] = pair.split('/')
  const chartResult = usePublicData(historyPath(pair, period), revision, parseHistory, undefined, true, historyCache)
  const history = chartResult?.data
  const mismatchedHistory = !!history && ((history.base !== undefined && history.base !== base)
    || (history.quote !== undefined && history.quote !== quote)
    || (history.period !== undefined && history.period !== period))
  const chart = history === null || mismatchedHistory ? null : history?.points
  const lastChartDate = chart?.reduce((last, point) => point.observationDate > last ? point.observationDate : last, '')
  const ready = latestResult?.revision === revision && chartResult?.revision === revision
  useEffect(() => { onRefreshReady(ready) }, [onRefreshReady, ready])
  const refreshFailed = !latest || !!latest.refreshError || !!latestResult?.refreshFailed
    || !chart || !!chartResult?.refreshFailed || !!chartResult?.data?.refreshError
  useEffect(() => { if (ready) onRefreshResult?.('fx', refreshFailed) }, [ready, refreshFailed, revision, onRefreshResult])
  const chartMultiplier = base === 'JPY' && yen100 ? 100 : 1
  // Same references between renders, so an unrelated update does not rebuild the chart.
  const chartBars = useMemo(() => (chart ?? []).map(point => ({ time: point.observationDate, close: point.rate * chartMultiplier })), [chart, chartMultiplier])
  const formatRate = useMemo(() => (value: number) => financialRate(value, quote), [quote])

  return <section className="market-sections" aria-label="환율">
    <p className="fx-settings-link"><a className="text-link" href={href('settings/fx')}><Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />환율 표시 설정</a></p>
    <div className="panel chart-panel">
      <div className="panel-heading">
        <div><div className="heading-with-tip"><h2>환율 추이</h2><InfoTip label="환율 데이터 기준">
          <dl className="info-list">
          <div><dt>단위</dt><dd>{basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</dd></div>
          <div><dt>산출 방식</dt><dd>{!lastChartDate || history?.calculated === undefined ? '미확인'
            : history.calculated ? '같은 ECB 기준일의 교차환율' : '공표 기준환율'}</dd></div>
          {lastChartDate && history?.source && <div><dt>출처</dt><dd>{history.source}</dd></div>}
          {lastChartDate && <div><dt>이력 마지막 ECB 기준일</dt><dd><time dateTime={lastChartDate}>{lastChartDate}</time></dd></div>}
        </dl>
        </InfoTip></div><p>{pair} · {basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</p></div>
        <div className="chart-selects"><select aria-label="통화쌍 선택" value={pair} onChange={event => {
          if (directPair) navigate(href('economy/fx/' + event.target.value))
          else setPair(event.target.value)
        }}>
          {availablePairs.map(name => <option key={name}>{name}</option>)}
        </select></div>
      </div>
      <div className="chart-toolbar"><div className="periods" role="group" aria-label="환율 기간">
        {(Object.keys(periods) as (keyof typeof periods)[]).map(value =>
          <button key={value} type="button" aria-pressed={value === period} onClick={() => { setPeriod(value); track('chart_interaction', { feature_name: 'fx_chart', chart_period: value }) }}>{value}</button>)}
      </div></div>
      {(chartResult?.data?.refreshError || chartResult?.refreshFailed) && <p className="chart-note data-message" data-state="stale" role="status">
        갱신 실패 · 이전 공표 이력{chartResult?.data?.refreshError && ` (${chartResult.data.refreshError})`}
      </p>}
      <div className="chart-body">
        {chart === undefined ? <LoadingSkeleton message="환율 추이를 불러오는 중입니다." shape="chart" contained />
          : !chart?.length ? <p className="state data-message" data-state={chart === null ? 'error' : 'empty'} role="status">{chart === null ? refreshError(chartResult?.errorCode) ?? '조회 불가' : '표시할 관측값 없음'}</p>
          : <PriceChart readout="value" label="공표 기준환율 추이" height={320} bars={chartBars} formatPrice={formatRate} />}
      </div>
      {/* Daily values are read from the chart crosshair; only the last five observations are listed. */}
      {!!chart?.length && <ul className="fx-recent" aria-label={pair + ' 최근 5거래일 기준환율'}>
        {[...chart].sort((a, b) => b.observationDate.localeCompare(a.observationDate)).slice(0, 5).map(point =>
          <li key={point.observationDate}><time dateTime={point.observationDate}>{point.observationDate.slice(5)}</time>
            <b className="num">{financialRate(point.rate * chartMultiplier, quote)}</b></li>)}
      </ul>}
    </div>
  </section>
}

/** The single place to edit FX display preferences (rendered in 설정). */
export function FxSettings() {
  const [preferences, setPreferences] = useState(loadPreferences)
  const { reference, selected, yen100 } = preferences
  useEffect(() => { guestPreferences.save(fxKey, preferences) }, [preferences])
  return <>
      <div className="fx-preferences">
      <label>기준 통화 <select value={reference} onChange={event => {
        const value = event.target.value
        if (!isCurrency(value)) return
        setPreferences(previous => {
          const next = previous.selected.filter(code => code !== value)
          return { ...previous, reference: value, selected: next.length ? next : [previous.reference] }
        })
      }}>{currencies.map(code => <option key={code}>{code}</option>)}</select></label>
      <fieldset><legend>표시 통화 · 최대 {maxCurrencies}개</legend>
        <div className="currency-options">{currencies.filter(code => code !== reference).map(code => {
          const checked = selected.includes(code)
          return <label key={code}><input type="checkbox" checked={checked}
            disabled={checked ? selected.length === 1 : selected.length >= maxCurrencies}
            onChange={() => setPreferences(previous => ({ ...previous, selected: checked
              ? previous.selected.filter(item => item !== code) : [...previous.selected, code] }))} /> {code}</label>
        })}</div>
      </fieldset>
      <label><input type="checkbox" checked={yen100} onChange={event => setPreferences({ ...preferences, yen100: event.target.checked })} /> 일본 엔화 100엔 기준</label>
    </div>
  </>
}
