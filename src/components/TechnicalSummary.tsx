import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { LevelsContext, noSelection, pruneSelection, shownMarks, togglePin, zoneKey, zoneMarks, type CalculatorField, type Levels, type ZoneGroup } from './detail/levels'
import { InfoTip } from './InfoTip'
import { ChevronDown, Info } from 'lucide-react'
import type { PriceZone } from '../services/technicalAssessment'
import type { TechnicalAnalysis } from '../services/technicalAnalysis'
import type { MarketDailyHistory } from '../types/marketDataProvider'
import { TechnicalScenarios, scenarioEntryLabel } from './TechnicalScenarios'
import { calculateRewardRisk } from '../services/technicalScenarios'
import { KeyFigures, type Company } from './KeyFigures'
import { StockBriefing, useNarrow } from './StockBriefing'
import { PriceGauges } from './PriceGauges'
import { indicatorCoverage } from '../services/indicatorCoverage'
import { technicalRisk } from '../services/technicalRisk'
import { technicalQualityMessage } from '../services/technicalIndicators'
import { displayScenarioPrices, formatAnalysisPrice, formatMetric as format, formatPercent, formatThreshold, formatVolume, formatZone, pricePolicy, type PriceDisplay } from '../services/analysisPrices'

const trendLabel = {
  up: '상승 추세', down: '하락 추세', sideways: '횡보 · 방향 미확인',
  'turn-up': '상승 전환 후보', 'turn-down': '하락 전환 주의', unavailable: '분석 불가',
}
const strengthLabel = { single: '단일 또는 보조 근거', repeated: '반복 반응', 'recent-repeated': '최근 반복 반응' }

const zoneLabel: Record<ZoneGroup, string> = { support: '지지', resistance: '저항', testing: '종가 위치' }

function ZoneList({ zones, group, display, condition, calculator }: {
  zones: PriceZone[]; group: ZoneGroup; display: PriceDisplay; condition: string; calculator?: boolean
}) {
  const label = zoneLabel[group]
  const levels = useContext(LevelsContext)
  const outside = (zone: PriceZone) => !!levels?.range && (zone.low > levels.range.max || zone.high < levels.range.min)
  return <div>
    <h4>{label}</h4>
    {!zones.length ? <p className="heatmap-meta">확인할 구간 부족</p> : <ol className="technical-zones">
      {zones.map((zone, i) => {
        // The calculator receives the same tick-rounded prices the screen shows (entry up, stop and target down).
        const { entry, stop } = displayScenarioPrices({ entry: zone.high, stop: zone.low, target: null }, display)
        const { target } = displayScenarioPrices({ entry: null, stop: null, target: zone.low }, display)
        const put = (field: CalculatorField, value: number, text: string) => <button type="button" className="button button-sm" onClick={() => levels?.apply(field, value)}>{text}</button>
        const key = zoneKey(group, zone)
        const pinned = levels?.pinned === key
        // Touch has no hover: a tap only pins.
        return <li key={zone.low} onPointerEnter={event => { if (event.pointerType === 'mouse') levels?.setPreview(key) }}
          onPointerLeave={event => { if (event.pointerType === 'mouse') levels?.setPreview(null) }}>
          <details>
            <summary><span>{i + 1}차 {label}</span><strong>{formatZone(zone, display)}</strong></summary>
            <small>{strengthLabel[zone.strength]}, 확정 피벗 {zone.reactions}회{zone.volumeReactions > 0 && `, 거래량 급증 ${zone.volumeReactions}회`}</small>
            <small>{zone.evidence.join(', ')}, 근거일 <time dateTime={zone.date}>{zone.date}</time></small>
            {zone.pivots.map(pivot => <small key={pivot.date + pivot.confirmedDate}>
              피벗 {pivot.date}, 확인 {pivot.confirmedDate}
            </small>)}
            <small>{condition}</small>
          </details>
          {levels && <div className="zone-actions">
            <button type="button" className="button button-sm" aria-pressed={pinned} onClick={() => levels.pin(key)}>차트에 표시</button>
            {calculator && group === 'support' && <>{entry !== null && put('entry', entry, '진입가에 적용')}{stop !== null && put('stop', stop, '손절가에 적용')}</>}
            {calculator && group === 'resistance' && target !== null && put('target', target, '목표가에 적용')}
            {pinned && outside(zone) && <small className="detail-attention" role="status">차트 범위 밖</small>}
          </div>}
        </li>
      })}
    </ol>}
  </div>
}

function IndicatorCoverage({ analysis }: { analysis: TechnicalAnalysis }) {
  const { available, rows, readyCount } = indicatorCoverage(analysis)
  return <details className="indicator-coverage" open>
    <summary>지표 산출 현황 · 확보 {available}봉 · {readyCount}/{rows.length}개 산출</summary>
    <ul>{rows.map(row => <li key={row.label} data-ready={row.ready} data-state={row.state}>
      <span>{row.label}</span>
      <span>{row.state === 'not-applicable' ? '미적용 · ' + row.unavailable : row.state === 'insufficient' ? '데이터 부족 · ' + row.unavailable
        : (row.state === 'neutral' ? '중립' : '산출') + (row.result && row.result !== '산출' ? ' · ' + row.result : '')}</span>
    </li>)}</ul>
  </details>
}

const direction = (value: number) => value > 0 ? '상승' : value < 0 ? '하락' : '보합'

const kstFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
// Server timestamps are UTC instants; show them converted to KST instead of labelling the UTC text with a zone name.
const kstText = (value: string) => Number.isFinite(Date.parse(value)) ? kstFormat.format(new Date(value)) + ' KST' : '시각 확인 불가'

/**
 * One order for every stock and index: price chart, position gauges, three badges, then everything else in one closed
 * section, and the data basis last. `more` and `footer` are the caller's extra panels for those two places.
 */
export function TechnicalSummary({ analysis, history, index, tick, chart, live, more, footer, company }: {
  analysis: TechnicalAnalysis; history: MarketDailyHistory; index?: boolean; tick?: PriceDisplay['tick']
  chart?: ReactNode; live?: ReactNode; more?: ReactNode; footer?: ReactNode
  /** A stock page passes this to lead with its key figures; an index page has none. */
  company?: Company
}) {
  const zones = analysis.assessment?.zones
  const markMap = useMemo(() => zoneMarks(zones ? (['support', 'resistance', 'testing'] as const)
    .map(group => ({ group, label: zoneLabel[group], zones: zones[group] })) : []), [zones])
  const [selection, setSelection] = useState(noSelection)
  const narrow = useNarrow()
  useEffect(() => setSelection(current => pruneSelection(markMap, current)), [markMap])
  const marks = useMemo(() => shownMarks(markMap, selection), [markMap, selection])
  const pin = useCallback((key: string) => setSelection(current => togglePin(current, key)), [])
  const setPreview = useCallback((preview: string | null) => setSelection(current => current.preview === preview ? current : { ...current, preview }), [])
  const [range, setRange] = useState<Levels['range']>(null)
  const [pick, setPick] = useState<Levels['pick']>(null)
  const levels = useMemo<Levels>(() => ({ marks, pinned: selection.pinned, pin, setPreview, range, setRange, pick,
    apply: (field, value) => setPick(previous => ({ field, value, seq: (previous?.seq ?? 0) + 1 })) }), [marks, selection.pinned, pin, setPreview, range, pick])
  const { assessment, indicators, plan, quality, source, divergence } = analysis
  const { stale, collectedAt } = source
  const risk = technicalRisk(assessment, indicators, stale, source.volumeAvailable)
  const briefing = company && <StockBriefing analysis={analysis} company={company} stale={stale}
    display={{ unit: history.currency, tick }} tradingDate={analysis.basis?.tradingDate ?? null} close={analysis.basis?.close ?? null} />
  if (!assessment || !zones || !indicators || !plan) return <LevelsContext.Provider value={levels}>
    {briefing}
    {company && <KeyFigures {...company} trend="산출 불가" rewardRisk={null} />}
    {chart}
    <PriceGauges bars={history.bars} rsi={indicators?.rsi14 ?? null} display={{ unit: index ? 'pt' : history.currency, tick }} stale={stale} />
    {live}
    <section className="technical-summary" aria-label="기술적 분석">
      <h2>기술적 분석</h2>
      <dl className="technical-status">
        <div><dt>추세</dt><dd>산출 불가</dd></div><div><dt>진입 관점</dt><dd>산출 불가</dd></div><div><dt>위험</dt><dd>{risk.status}</dd></div>
      </dl>
      <p className="detail-attention" role="status">{!source.aligned ? '확정 시세와 일봉 기준일 불일치 · 분석 N/A' : technicalQualityMessage(quality)}</p>
    </section>
    <details className="technical-advanced"><summary>상세 기술 지표 · 산출 현황 <ChevronDown size={16} aria-hidden="true" /></summary>
      <p className="heatmap-meta" role="status">분석 불가 · {risk.status} · {quality.issues.includes('missing-sessions') ? '거래일 데이터 누락'
        : quality.issues.includes('duplicate-session') ? '거래일 중복'
        : quality.issues.includes('missing-volume') ? '거래량 자료 누락'
        : quality.issues.length ? 'OHLCV 품질 검사 실패' : quality.priceBreaks.length ? '불연속 경계 이후 분석 자료 부족'
          : '기준일에 맞는 유효한 연속 확정 일봉이 필요합니다.'}</p>
      <IndicatorCoverage analysis={analysis} />
      {more}
    </details>
    {footer && <details className="basis-guide"><summary><Info size={15} strokeWidth={1.75} aria-hidden="true" />데이터 기준 및 출처</summary>{footer}</details>}
  </LevelsContext.Provider>
  const { trend, reasons, invalidation, breakVolumeConfirmed, tradingDate, priceStructure } = assessment
  const { dmi, bands, volume, atr14, cross, sma, sma20Slope, rsi14, rsiDirection, priceDirection, macd, macdCross } = indicators
  const display: PriceDisplay = { unit: index ? 'pt' : history.currency, tick }
  const basis = history.adjustment === 'total-return-adjusted' ? '배당·분할 조정 가격'
    : history.adjustment === 'split-adjusted' ? '분할 조정 가격' : '미수정 가격'
  const upward = trend === 'up' || trend === 'turn-up'
  const entryLabel = scenarioEntryLabel(plan.entry)
  const rsiNote = rsiDirection !== null && priceDirection !== null ? `직전 봉 대비 RSI ${direction(rsiDirection)} · 종가 ${direction(priceDirection)}` : undefined
  const shownPrices = displayScenarioPrices({ entry: plan.entry.entryPrice, stop: plan.entry.stop, target: plan.entry.targetZone?.low ?? null }, display).prices
  const rewardRisk = shownPrices && calculateRewardRisk(shownPrices)
  const warning = quality.discontinuities.length ? '가격 연속성 확인 필요' : quality.signalStatus !== 'normal' ? technicalQualityMessage(quality).split('.')[0] : null
  return <LevelsContext.Provider value={levels}>
    {/* Mobile reads the briefing before the figures and the chart; on a wide screen it sits with the technical summary. */}
    {narrow && briefing}
    {company && <KeyFigures {...company} trend={trendLabel[trend]} rewardRisk={rewardRisk ? rewardRisk.ratio : null} />}
    {chart}
    <PriceGauges bars={history.bars} rsi={rsi14} rsiNote={rsiNote} display={display} stale={stale} />
    {!narrow && briefing}
    <section className="technical-summary" aria-label="종합 기술적 판단">
      <div className="analysis-heading">
        <h2>기술적 분석 요약 <InfoTip label="분석 기준">
          <p><time dateTime={tradingDate}>{tradingDate}</time> 확정 일봉 · {basis}{history.adjustment !== 'unadjusted' && history.adjustmentVerification !== 'verified' && ' (공급자 표기·검증 미완료)'}</p>
          <p>{index ? '지수 시계열 기준입니다.' : '기술 지표는 과거 확정 일봉을 해석하는 참고 자료이며 매매 신호가 아닙니다.'}</p>
        </InfoTip></h2>
        <small><time dateTime={tradingDate}>{tradingDate}</time> 기준{source.simulated && ' · 테스트 자료'}{stale && ' · 갱신 지연'}</small>
      </div>
      <dl className="technical-status">
        {!company && <div><dt>추세</dt><dd>{trendLabel[trend]}</dd></div>}
        <div><dt>진입 관점</dt><dd>{entryLabel}</dd></div>
        <div><dt>위험</dt><dd><span className={stale || risk.signals.length ? "technical-risk-attention" : undefined}>{risk.status}</span></dd></div>
      </dl>
      {warning && <p className="detail-attention" role="status">{warning}</p>}
    </section>
    {live}
    {/* Always mounted, so opening or closing it requests nothing. */}
    <details className="technical-advanced">
      <summary>상세 기술 지표 · 지지·저항 · 시나리오 <ChevronDown size={16} aria-hidden="true" /></summary>
      <section className="technical-summary" aria-label="기술적 지표 수치">
        <IndicatorCoverage analysis={analysis} />
      <dl className="technical-key-metrics">
        {!index && <div><dt>SMA 20</dt><dd>{formatAnalysisPrice(sma[20], display.unit)}</dd></div>}
        <div><dt>MACD 12·26</dt><dd>{format(macd.line)}
          {macd.line !== null && <small>{macd.histogram === null ? '시그널 자료 부족'
            : macd.histogram > 0 ? '시그널 위' : macd.histogram < 0 ? '시그널 아래' : '시그널과 같음'}</small>}
          {macdCross && <small>당일 시그널 {macdCross === 'up' ? '상향' : '하향'} 교차</small>}</dd></div>
        <div><dt>ADX 14</dt><dd>{format(dmi.adx, 1)}</dd></div>
        <div><dt>직전 20봉 대비 거래량</dt><dd>{volume.ratio === null ? '비교 불가' : format(volume.ratio) + '배'}</dd></div>
        <div><dt>확정 원본 거래량</dt><dd>{formatVolume(volume.reported)}<small>원본 관측값 · 조정 검증 및 비교 가능 여부와 별개</small></dd></div>
        <div><dt>변동성</dt><dd>{stale ? '최신 상태 미확인' : atr14 === null ? '자료 부족' : risk.signals.includes('변동성 확대') ? '확대' : 'ATR ' + formatAnalysisPrice(atr14, display.unit)}</dd></div>
      </dl>
      <details className="technical-risk-checks">
        <summary>확인한 위험 조건 <ChevronDown size={16} aria-hidden="true" /></summary>
        {stale && <p>아래 결과는 마지막 확인 일봉 기준입니다.</p>}
        {risk.incomplete && <p>일부 위험 조건은 자료가 부족합니다.</p>}
        {risk.volumeEvidence === 'unverified' && <p>거래량 근거 부족은 확인 제한으로 표시하며 감지된 위험 신호에 포함하지 않습니다.</p>}
        <ul>{risk.checks.map(check => <li key={check.label}>{check.label} · {check.value === null ? '확인 자료 부족'
          : check.value ? '조건 감지' : '조건 미충족'}</li>)}</ul>
        <p className="heatmap-meta">기준에 잡히지 않는 위험도 있습니다. 거래량 미확인은 방향 판단과 별개입니다.</p>
      </details>
      <details className="technical-risk-checks">
        <summary>추세 판단 근거 <ChevronDown size={16} aria-hidden="true" /></summary>
        <ul className="technical-evidence">{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
      </details>
      {invalidation !== undefined && <p className="heatmap-meta">
        추세 가설 재검토 · 확정 종가가 {formatThreshold(invalidation, display, upward ? 'down' : 'up')} {upward ? '아래' : '위'}로 이동할 때
      </p>}
      {trend === 'unavailable' && <p className="heatmap-meta">장기 추세 분류에는 유효한 일봉 200개가 필요합니다.</p>}
      </section>
    <section className="technical-price-zones" aria-label="지지 · 저항 구간">
      <div className="analysis-heading"><h3>지지 · 저항 구간</h3><small>{pricePolicy(display)}</small></div>
      <div className="technical-zone-grid">
        <ZoneList zones={zones.support} group="support" calculator={!index} display={display} condition="도달 시 종가 회복을 확인하고, 하단 이탈 시 지지 가설을 재검토합니다." />
        <ZoneList zones={zones.resistance} group="resistance" calculator={!index} display={display} condition="상단 돌파 시 확정 종가와 거래량 동반 여부를 확인합니다." />
        {!!zones.testing.length && <ZoneList zones={zones.testing} group="testing" display={display} condition="종가가 구간 어느 쪽으로 벗어나는지 확인합니다." />}
      </div>
      {zones.structureAvailable && (zones.breakUp || zones.breakDown) && <p className="heatmap-meta">
        {zones.breakUp ? '종가가 직전 구간 상단 돌파' : '종가가 직전 구간 하단 이탈'}
        {' · '}{breakVolumeConfirmed == null ? '거래량 비교 불가' : breakVolumeConfirmed ? '거래량 급증 동반' : '거래량 급증 기준 미달'}
      </p>}
      <details className="technical-risk-checks">
        <summary>추세선 후보 및 산출 근거 <ChevronDown size={16} aria-hidden="true" /></summary>
        {priceStructure.channel && <p>채널 후보 · {formatAnalysisPrice(priceStructure.channel.lower, display.unit)} ~ {formatAnalysisPrice(priceStructure.channel.upper, display.unit)}</p>}
        {([['고점 추세선', priceStructure.upper], ['저점 추세선', priceStructure.lower]] as const).map(([label, line]) => line && line.latest > 0 &&
          <p key={label}>{label} · {formatAnalysisPrice(line.latest, display.unit)} <small>확정 스윙 {line.from.date} ~ {line.to.date}, 확인 {line.to.confirmedDate}, 접촉 {line.touches}회, 봉당 기울기 {format(line.slope)}, 최대 이탈 {format(line.deviation)}</small></p>)}
        <p className="heatmap-meta">좌우 2봉으로 확정된 스윙, 직전 20·60·120거래일 극값과 이동평균을 직전 ATR로 묶습니다. 화면 범위는 하단을 내리고 상단을 올려 표시합니다. 돌파와 이탈 판정에는 이전 봉까지 확정된 원시 계산 구간을 사용합니다.</p>
      </details>
    </section>
    {!index && <TechnicalScenarios plan={plan} tradingDate={tradingDate} display={display} stale={stale} />}
    <details className="technical-risk-checks">
      <summary>RSI·MACD 다이버전스 <ChevronDown size={16} aria-hidden="true" /></summary>
      {divergence.value?.length ? <ul>{divergence.value.slice(-5).reverse().map(event =>
        <li key={event.indicator + event.type + event.to}>{event.indicator} {event.type === 'bullish' ? '상승' : '하락'} 후보: {event.from} → {event.to}, 확인 {event.confirmedDate}</li>
      )}</ul> : <p>{divergence.value ? '확정된 후보 없음' : '확정 피벗을 비교할 자료 부족'}</p>}
    </details>
    <details className="technical-detail-group"><summary>추세 강도·변동성·거래량 상세</summary>
    <div className="analysis-details">
      <details>
        <summary>추세 강도 · 이동평균 교차 <ChevronDown size={16} aria-hidden="true" /></summary>
        <p className="heatmap-meta">ADX는 추세의 강도를 나타냅니다. 방향은 +DI(상승 압력)와 −DI(하락 압력)를 비교합니다. ADX는 14기간 Wilder 방식으로 계산합니다. 장기·중기 추세가 일치하고 ADX가 25 이상이면 추세로, 중기 방향 전환과 모멘텀이 일치하고 ADX가 20 이상이면 전환 후보로 평가합니다.</p>
        <dl className="stock-detail-fields">
          <div><dt>ADX 14</dt><dd>{format(dmi.adx, 1)}</dd></div>
          <div><dt>+DI 14</dt><dd>{format(dmi.plus, 1)}</dd></div>
          <div><dt>−DI 14</dt><dd>{format(dmi.minus, 1)}</dd></div>
          <div><dt>20일 이동평균 변화</dt><dd>{sma20Slope === null ? '자료 부족' : sma20Slope === 0 ? '직전 거래일과 같음'
            : `직전 거래일보다 약 ${display.unit === 'KRW' ? formatAnalysisPrice(Math.round(Math.abs(sma20Slope)), 'KRW')
              : formatAnalysisPrice(Math.abs(sma20Slope), display.unit)} ${sma20Slope > 0 ? '상승' : '하락'}`}
            <small>현재 SMA20에서 직전 확정 봉의 SMA20을 뺀 값</small></dd></div>
          <div><dt>SMA 50/200 배열</dt><dd>{sma[50] === null || sma[200] === null ? '자료 부족' : sma[50] > sma[200] ? '50 > 200' : sma[50] < sma[200] ? '50 < 200' : '같음'}</dd></div>
          <div><dt>최근 실제 교차</dt><dd>{cross.lastEvent
            ? <>{cross.lastEvent.type === 'golden' ? '골든크로스' : '데드크로스'} · <time dateTime={cross.lastEvent.tradingDate}>{cross.lastEvent.tradingDate}</time></>
            : '확인된 교차 없음'}</dd></div>
        </dl>
      </details>
      <details>
        <summary>변동성 · 거래량 <ChevronDown size={16} aria-hidden="true" /></summary>
        <p className="heatmap-meta">ATR은 최근 가격이 얼마나 크게 움직였는지 보여 줍니다. 값이 커지면 가격 변동 위험도 커질 수 있으며 위험 관리 후보에 활용합니다. 14개 진폭의 평균으로 시작해 Wilder 방식으로 갱신합니다. 볼린저밴드는 20개 종가의 모표준편차에 2를 곱합니다. 5일·20일 이동평균에는 기준일 봉을 포함합니다. 상대 거래량의 기준 평균은 당일을 제외한 직전 20개 확정 봉입니다.</p>
        <dl className="stock-detail-fields">
          <div><dt>ATR 14</dt><dd>{formatAnalysisPrice(atr14, display.unit)}<small>종가 대비 {indicators.atrPercent === null ? '자료 부족' : formatPercent(indicators.atrPercent)}</small></dd></div>
          <div><dt>볼린저 상단</dt><dd>{formatAnalysisPrice(bands?.upper, display.unit)}</dd></div>
          <div><dt>볼린저 중심</dt><dd>{formatAnalysisPrice(bands?.middle, display.unit)}</dd></div>
          <div><dt>볼린저 하단</dt><dd>{formatAnalysisPrice(bands?.lower, display.unit)}</dd></div>
          <div><dt>%B</dt><dd>{bands?.percentB == null ? '산출 불가' : formatPercent(bands.percentB)}</dd></div>
          <div><dt>밴드 폭</dt><dd>{bands?.bandwidth == null ? '자료 부족' : formatPercent(bands.bandwidth)}</dd></div>
          {volume.direction !== null && priceDirection !== null && <div><dt>직전 봉 대비</dt><dd>종가 {direction(priceDirection)} · 거래량 {volume.direction > 0 ? '증가' : volume.direction < 0 ? '감소' : '동일'}</dd></div>}
          <div><dt>거래량 평균 5 / 20 / 50</dt><dd>{!source.volumeAvailable ? '미제공' : [formatVolume(volume.sma5), formatVolume(indicators.volumeSma20), formatVolume(indicators.volumeSma50)].join(' / ')}</dd></div>
          <div><dt>직전 20거래일 대비</dt><dd>{volume.ratio === null ? '비교 불가' : format(volume.ratio) + '배'}<small>급증 기준 {format(volume.spikeThreshold)}배</small></dd></div>
        </dl>
      </details>
    </div>
    </details>
      {more}
    </details>
    <details className="basis-guide">
      <summary><Info size={15} strokeWidth={1.75} aria-hidden="true" />데이터 기준 및 출처</summary>
      <p>{technicalQualityMessage(quality)}</p>
      {!!quality.discontinuities.length && <p>가격 연속성 확인 필요 · {quality.discontinuities.join(', ')} · 이동평균, 모멘텀, 변동성 및 가격 구간에 영향을 줄 수 있습니다.</p>}
      {analysis.period.from && <p>지표 입력 구간 <time dateTime={analysis.period.from}>{analysis.period.from}</time>부터 연속 {analysis.period.observations}봉 · 각 지표의 필요 기간을 충족해야 표시됩니다.</p>}
      {collectedAt && <p>수집 시각 <time dateTime={collectedAt} title={'UTC ' + collectedAt}>{kstText(collectedAt)}</time></p>}
      {footer}
    </details>
  </LevelsContext.Provider>
}
