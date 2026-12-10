import { FinancialTooltip } from './FinancialTooltip'
import { financialPercent, financialRate } from '../services/financialNumbers'
import { memberDataEpoch } from '../services/memberTransport'
import { CompactMarketQuote } from './CompactMarketQuote'
import { IndexCarousel } from './IndexCarousel'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { useEffect, useRef, useId, useState } from 'react'
import { Info, Settings2, X } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { guestPreferences } from '../storage/guestStorage'
import { usePublicData } from '../services/usePublicData'
import { basisLabel, currencies, detailFormat, fxKey, historyCache, historyPath, isCurrency, latestRate, pairs, refreshError, loadPreferences, maxCurrencies,
  parseHistory, periods, useFxLatest, type Currency } from '../services/fxRates'
export default function FxDashboard({ revision, detailed, requestedPair, onRefreshReady, onRefreshResult }: {
  revision: number; detailed: boolean; requestedPair?: string; onRefreshReady: (ready: boolean) => void; onRefreshResult?: (key: string, failed: boolean) => void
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
  const infoId = useId()
  const tooltipTrigger = matchMedia('(hover: none)').matches ? 'click' : 'hover'
  const pair = directPair ?? selection
  const availablePairs = [...new Set([...pairs, pair, ...selected.map(code => `${code}/${reference}`)])]
  const [base, quote] = pair.split('/')
  const chartResult = usePublicData(detailed ? historyPath(pair, period) : undefined, revision, parseHistory, undefined, true, historyCache)
  const history = chartResult?.data
  const mismatchedHistory = !!history && ((history.base !== undefined && history.base !== base)
    || (history.quote !== undefined && history.quote !== quote)
    || (history.period !== undefined && history.period !== period))
  const chart = history === null || mismatchedHistory ? null : history?.points
  const lastChartDate = chart?.reduce((last, point) => point.observationDate > last ? point.observationDate : last, '')
  const ready = latestResult?.revision === revision && (!detailed || chartResult?.revision === revision)
  useEffect(() => { onRefreshReady(ready) }, [onRefreshReady, ready])
  const refreshFailed = !latest || !!latest.refreshError || !!latestResult?.refreshFailed
    || (detailed && (!chart || !!chartResult?.refreshFailed || !!chartResult?.data?.refreshError))
  useEffect(() => { if (ready) onRefreshResult?.('fx', refreshFailed) }, [ready, refreshFailed, revision, onRefreshResult])
  const chartMultiplier = base === 'JPY' && yen100 ? 100 : 1

  return <section className={detailed ? "market-sections" : "market-sections overview-fx"} aria-label="환율">
    {!detailed && <div className="section-heading"><h2>환율</h2></div>}
    {detailed && <p className="fx-settings-link"><a className="text-link" href="#settings/fx"><Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />환율 표시 설정</a></p>}
    {!detailed && <div className="compact-fx-rates">
      <IndexCarousel label="환율" slides={selected.map(code => {
        const name = `${code}/${reference}`
        const row = latestRate(latest, code, reference)
        const multiplier = code === 'JPY' && yen100 ? 100 : 1
        const details = infoId + '-' + code
        const rate = row?.rate
        const unit = reference === 'KRW' ? '원' : reference
        const status = latest?.refreshError ? (rate != null ? '갱신 실패 · 이전 공표값' : '갱신 실패 · ' + latest.refreshError)
          : latestResult?.refreshFailed && latestResult.revision === revision ? '갱신 실패 · 이전 값'
          : refreshError(latestResult?.errorCode)
        // Compare only the same pair in the existing chart feed, after matching
        // its latest observation and unscaled value to the reference card.
        const observationDate = row?.observationDate
        const history = historyCache.read(JSON.stringify([memberDataEpoch(), historyPath(name, period), revision]))
        const points = history?.points
        const previous = rate != null && observationDate && !history?.refreshError
          && (history?.base === undefined || history.base === code)
          && (history?.quote === undefined || history.quote === reference)
          && (history?.period === undefined || history.period === period)
          && points?.some(point => point.observationDate === observationDate && Math.abs(point.rate / rate - 1) < 1e-8)
          ? points.filter(point => point.observationDate < observationDate).sort((a, b) => b.observationDate.localeCompare(a.observationDate))[0] : undefined
        return { label: name, content: <CompactMarketQuote market="FX" title={<><a href={'#economy/fx/' + name}>{name}</a>{multiplier === 100 && <small>{basisLabel(code, multiplier)}</small>}</>}
          action={<button type="button" className="fx-info-button" popoverTarget={details} aria-controls={details}
            aria-label={name + ' 환율 정보'}><Info size={17} aria-hidden="true" /></button>}
          footer={<>
          <div className="panel fx-info-popover" id={details} popover="auto" role="group" aria-labelledby={details + '-title'}>
            <div className="section-heading">
              <h4 id={details + '-title'}>{name} 환율 정보</h4>
              <button type="button" className="fx-info-button" popoverTarget={details} popoverTargetAction="hide"
                aria-label="환율 정보 닫기"><X size={17} aria-hidden="true" /></button>
            </div>
            <dl className="observation-dates">
              <div><dt>관측일</dt><dd>{row?.observationDate ? <time dateTime={row.observationDate}>{row.observationDate}</time> : '확인 불가'}</dd></div>
              <div><dt>공표 상태</dt><dd>{row ? row.status === 'previous_publication' ? '이전 공표 기준환율' : '최근 공표 기준환율' : '확인 불가'}</dd></div>
              {latest?.refreshError && <div><dt>갱신 실패 원인</dt><dd>{latest.refreshError}</dd></div>}
              <div><dt>계산 방식</dt><dd>{rate == null ? '확인 불가' : row?.calculated ? '같은 관측일의 교차환율' : '공표 기준환율'}</dd></div>
              {rate != null && <div><dt>상세 수치</dt><dd>1 {code} = {detailFormat.format(rate)} {unit}
                {multiplier === 100 && <><br />100 {code} = {detailFormat.format(rate * multiplier)} {unit}</>}</dd></div>}
            </dl>
          </div>
          </>}>
          <strong className="economic-value">
            {rate != null ? <>{financialRate(rate * multiplier, reference)} <span>{unit}</span></>
              : latest === undefined ? <LoadingSkeleton message="환율을 불러오는 중입니다." shape="value" /> : latest === null ? '조회 불가' : '공표 관측값 없음'}
          </strong>
          {rate != null && previous && <small className="change">{financialRate((rate - previous.rate) * multiplier, reference, true)} {unit}
              {' ('}{financialPercent((rate / previous.rate - 1) * 100, true)})</small>}
          {rate != null && row?.observationDate && <small className="quote-basis"><time dateTime={row.observationDate}>{row.observationDate}</time> {row.calculated ? '교차 계산' : '공표'} · Frankfurter</small>}
          {status && <small className="fx-quote-state" role="status">{status}</small>}
        </CompactMarketQuote> }
      })} />
    </div>}
    {detailed && <div className="panel chart-panel">
      <div className="panel-heading">
        <div><h2>환율 추이</h2><p>{pair} · {basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</p></div>
        <div className="chart-selects"><select aria-label="통화쌍 선택" value={pair} onChange={event => {
          if (directPair) location.hash = 'economy/fx/' + event.target.value
          else setPair(event.target.value)
        }}>
          {availablePairs.map(name => <option key={name}>{name}</option>)}
        </select></div>
      </div>
      <details className="chart-note">
        <summary>환율 데이터 기준</summary>
        <dl className="observation-dates">
          <div><dt>단위</dt><dd>{basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</dd></div>
          <div><dt>산출 방식</dt><dd>{!lastChartDate || history?.calculated === undefined ? '미확인'
            : history.calculated ? '같은 관측일의 교차환율' : '공표 기준환율'}</dd></div>
          {lastChartDate && history?.source && <div><dt>출처</dt><dd>{history.source}</dd></div>}
          {lastChartDate && <div><dt>이력 마지막 관측일</dt><dd><time dateTime={lastChartDate}>{lastChartDate}</time></dd></div>}
        </dl>
      </details>
      <div className="chart-toolbar"><div className="periods" role="group" aria-label="환율 기간">
        {(Object.keys(periods) as (keyof typeof periods)[]).map(value =>
          <button key={value} aria-pressed={value === period} onClick={() => setPeriod(value)}>{periods[value]}</button>)}
      </div></div>
      {(chartResult?.data?.refreshError || chartResult?.refreshFailed) && <p className="chart-note data-message" data-state="stale" role="status">
        갱신 실패 · 이전 공표 이력{chartResult?.data?.refreshError && ` (${chartResult.data.refreshError})`}
      </p>}
      <div className="chart-body">
        {chart === undefined ? <LoadingSkeleton message="환율 추이를 불러오는 중입니다." shape="chart" contained />
          : !chart?.length ? <p className="state data-message" data-state={chart === null ? 'error' : 'empty'} role="status">{chart === null ? refreshError(chartResult?.errorCode) ?? '조회 불가' : '표시할 관측값 없음'}</p>
          : <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart accessibilityLayer title="공표 기준환율 추이" data={chart.map(point => ({ ...point, rate: point.rate * chartMultiplier, dateTime: Date.parse(point.observationDate) }))} margin={{ top: 10, right: 12, left: 12, bottom: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 5" />
              <XAxis dataKey="dateTime" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={date => new Date(date).toISOString().slice(5, 10)} minTickGap={28} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <YAxis orientation="right" width={65} domain={['auto', 'auto']} tickFormatter={value => financialRate(value, quote)} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <Tooltip trigger={tooltipTrigger} isAnimationActive={false} wrapperClassName="terminal-chart-tooltip" allowEscapeViewBox={{ x: false, y: false }} content={props => <FinancialTooltip {...props}
                formatDate={date => new Date(Number(date)).toISOString().slice(0, 10)}
                formatValue={value => typeof value === 'number' ? financialRate(value, quote) + ' ' + (quote === 'KRW' ? '원' : quote) : '자료 부족'} />} />
              <Area name={pair} dataKey="rate" stroke="var(--accent)" fill="var(--accent)" fillOpacity={0.09} isAnimationActive={false} dot={chart.length === 1} />
            </AreaChart>
          </ResponsiveContainer>}
      </div>
      {!!chart?.length && <details className="chart-note chart-data">
        <summary>환율 관측값 표</summary>
        <div className="chart-data-scroll" tabIndex={0} role="region" aria-label={pair + ' 환율 관측값 표'}>
          <table>
            <caption className="sr-only">{pair} · {basisLabel(base, chartMultiplier)} 공표 기준환율</caption>
            <thead><tr><th scope="col">관측일</th><th scope="col">기준환율 ({quote === 'KRW' ? '원' : quote})</th></tr></thead>
            <tbody>{chart.map(point => <tr key={point.observationDate}>
              <th scope="row"><time dateTime={point.observationDate}>{point.observationDate}</time></th>
              <td>{financialRate(point.rate * chartMultiplier, quote)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </div>}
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
