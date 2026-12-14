import { EtpProductInfo } from './EtpProductInfo'
import { financialNumber } from '../services/financialNumbers'
import { invalidateStockHistory, readKrxStockHistory } from '../services/stockHistoryCache'
import { StockInsights } from './StockInsights'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { SegmentTabs } from "./SegmentTabs"
import { SubTabs } from './SubTabs'
import { CandlestickChart, Landmark, NotebookPen } from 'lucide-react'
import { Clock } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useMemo, useState, type ReactNode } from 'react'
import { FinanceApiError, getKrxAnalysis, getKrxStocks, marketRequestMessage } from '../services/apiFinanceService'
import { calculatePriceReturns, emaWindows, smaWindows } from '../services/technicalIndicators'
import type { KrxAnalysis as Analysis } from '../types/finance'
import { Change } from './QuoteDisplay'
import { krxStateLabels } from './KrxStocks'
import { KrxAfterHoursStatus } from './KrxAfterHoursStatus'
import { StockDisclosures } from './Disclosures'
import { analyzeDailyHistory } from '../services/technicalAnalysis'
import { TechnicalSummary } from './TechnicalSummary'
import { confirmedKrxTick, formatAnalysisPrice, formatPercent } from '../services/analysisPrices'
import type { KrxStocks } from '../types/finance'
import { selectDailyProvider } from '../services/priceBasis'
import { useTossDaily } from '../services/useTossOwner'
import { cachedName, useSymbolNames } from '../services/symbolNames'
import { LiveTossQuote } from './LiveTossQuote'
import { InfoTip } from './InfoTip'

const StockHistoryChart = lazy(() => import('./StockHistoryChart'))

const format = financialNumber

const historyStop = {
  'not-collected': '시장 일봉 미수집',
  'missing-observation': '종목 유효 관측 없음',
}

const historyShortfall = {
  'listed-recently': '신규 상장으로 이력 부족',
  'listing-date-unavailable': '상장일 미확인',
  'no-trade': '거래량 0 (거래정지 여부 미확인)',
  'missing-observation': '종목 유효 관측 없음',
  'not-collected': '시장 일봉 미수집',
}

const historyFreshness = {
  current: '',
  'provider-timeout': '공급자 응답 시간 초과',
  'cache-write-failed': '시세 저장 실패',
  'provider-error': '공급자 응답 오류',
  stale: '이전 시세 사용 중',
  unavailable: '최신 시세 확인 불가',
}

export function KrxAnalysis({ symbol, actions, refresh = 0, onRefreshResult, evidence, notes, chartExtra, invite, owner = false }: { invite?: ReactNode; evidence?: ReactNode; notes?: ReactNode; chartExtra?: ReactNode; owner?: boolean; symbol: string; actions: ReactNode; refresh?: number; onRefreshResult?: (key: string, failed: boolean) => void }) {
  const [result, setResult] = useState<{ data: Analysis } | { message: string }>()
  const [listing, setListing] = useState<{ symbol: string; data: KrxStocks }>()
  const [revision, retry] = useState(0)
  const previousLoad = useRef<{ refresh: number; revision: number } | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    const force = previousLoad.current !== undefined
      && (refresh !== previousLoad.current.refresh || revision !== previousLoad.current.revision)
    previousLoad.current = { refresh, revision }
    if (force) invalidateStockHistory('KR', symbol)
    const load = force ? getKrxAnalysis(symbol, controller.signal) : readKrxStockHistory(symbol)
    void load.then(data => {
      if (controller.signal.aborted) return
      setResult({ data })
      onRefreshResult?.("stock", !data.latestDate || data.reason === 'provider-error')
    }, error => {
      if (controller.signal.aborted) return
      onRefreshResult?.("stock", true)
      const code = error instanceof FinanceApiError ? error.code : undefined
      setResult({ message: code === 'KRX_LISTING_NOT_FOUND' ? 'KRX 수집 목록에 아직 없는 종목입니다. 신규 상장 종목은 첫 거래일 자료가 수집된 뒤 표시됩니다.'
        : marketRequestMessage(error, 'KRX 일별 시계열 조회 실패') })
    })
    return () => controller.abort()
  }, [symbol, revision, refresh])

  const data = result && 'data' in result ? result.data : undefined
  const market = data?.market
  const date = data?.latestDate
  useEffect(() => {
    if (!market || !date) return
    const controller = new AbortController()
    void getKrxStocks(market, { symbol }, controller.signal).then(value => {
      if (!controller.signal.aborted) setListing({ symbol, data: value })
    }, () => { /* Analysis remains available with approximate prices. */ })
    return () => controller.abort()
  }, [market, date, symbol])
  const tick = listing?.symbol === symbol && market && date ? confirmedKrxTick(listing.data, market, symbol, date) : undefined
  const quote = data?.quote
  const toss = useTossDaily(symbol)
  useSymbolNames()
  const knownName = cachedName({ market: 'KR', symbol })
  // One provider's series feeds the whole analysis (never blended). Toss replaces KRX only when it is longer and current;
  // an in-progress Toss daily bar is excluded. Non-owners and failures fall back to KRX.
  const selection = useMemo(() => selectDailyProvider({ krx: data?.history, toss: toss.result?.history }), [data?.history, toss.result])
  const history = selection.history ?? undefined
  const viaToss = selection.provider === 'toss' && !!history
  const krxAligned = data?.history && quote && data.history.bars.at(-1)?.tradingDate === quote.tradingDate && quote.tradingDate === data?.latestDate
  const aligned = viaToss ? true : krxAligned
  const stale = !viaToss && (data?.usingPreviousClose === true || data?.coverage?.isLatest === false
    || data?.reason === 'provider-error' || data?.reason === 'provider-not-configured' || data?.reason === 'not-published')
  const collectedAt = data?.collectedAt ?? null
  const analysis = useMemo(() => history ? analyzeDailyHistory(history, {
    market: 'KR', symbol, collectedAt, simulated: false, stale, aligned: !!aligned, volumeAvailable: true,
  }) : null, [history, symbol, collectedAt, stale, aligned])
  const indicator = analysis?.indicators ?? null
  const returns = useMemo(() => indicator && history ? calculatePriceReturns(history) : {}, [indicator, history])
  const bars = history?.bars ?? []
  const lastClose = bars.at(-1)?.close
  const macd = indicator?.macd

  const relative = (average: number | null | undefined) => average == null || lastClose == null ? ''
    : lastClose > average ? '종가가 평균 위' : lastClose < average ? '종가가 평균 아래' : '종가와 같음'

  const histogram = macd?.histogram

  return <section className="panel stock-detail krx-analysis terminal-detail" aria-label="종목 상세">
    {!data && <header className="stock-identity"><h1>{knownName ?? symbol}</h1><small>{knownName ? symbol + ', ' : ''}국내시장 (XKRX), KRW</small>{actions}</header>}
    {!result ? <LoadingSkeleton message="KRX 시세를 불러오는 중입니다." shape="detail" />
      // Without KRX daily bars the rest of the page still works: live price, owner chart and notes do not depend on them.
      : 'message' in result || !data ? <><div className="detail-state"><p role="alert">{'message' in result ? result.message : '자료 없음'}</p>
        <p>최신 위험 상태 확인 불가</p>
        <button className="button" onClick={() => { setResult(undefined); retry(value => value + 1) }}>다시 조회</button></div>
        {invite}<LiveTossQuote symbol={symbol} />{chartExtra}{notes}</>
        : <>
          <header className="analysis-quote">
            <div className="stock-identity">
              <h1>{data.name}</h1>
              {/* "삼성전자보통주" under "삼성전자" only repeats the title; the share class is in the line below. */}
              {data.fullName && data.fullName !== data.name && data.fullName.replace(/\s*보통주$/, '') !== data.name && <small>{data.fullName}</small>}
              <small>{data.symbol}, {data.market} (XKRX), KRW{data.shareClass && ' / ' + data.shareClass}</small>
            </div>
            {quote ? <div className="analysis-price">
              <small>KRX 정규장 종가</small>
              <strong>{formatAnalysisPrice(quote.price, 'KRW')}</strong>
              {quote.change !== null && quote.changePercent !== null &&
                <Change market="KR" quote={{ change: quote.change, percent: quote.changePercent }} detailed />}
            </div> : <p className="state">최신 공식 종가 없음</p>}
            {actions}
            <div className="analysis-meta">
              {quote && <span><Clock size={14} aria-hidden="true" /> 거래일 <time dateTime={quote.tradingDate}>{quote.tradingDate}</time></span>}
              {(data.usingPreviousClose || (data.reason && data.reason !== 'before-collection' && data.reason !== 'weekend')) && <span className="detail-attention">{data.usingPreviousClose ? "이전 정상 종가 사용" : data.reason && krxStateLabels[data.reason]}</span>}
            </div>
          </header>
          <SubTabs label="종목 상세 보기" items={[
            { id: 'chart', label: '차트 · 시세', icon: CandlestickChart, content: <>
          <TechnicalSummary analysis={analysis!} history={history ?? data.history} tick={tick}
            company={{ symbol, market: 'KR', fund: data.market === 'ETF' || data.market === 'ETN',
              marketCap: listing?.symbol === symbol ? listing.data.items.find(item => item.symbol === symbol)?.quote?.marketCap ?? null : date ? undefined : null }}
            chart={<Suspense fallback={<LoadingSkeleton message="가격 차트를 준비하는 중입니다." shape="chart" />}>
              <StockHistoryChart history={history ?? data.history} symbol={symbol} minute={owner} />
            </Suspense>}
            live={<LiveTossQuote symbol={symbol} reference={quote ? { price: quote.price, change: quote.change, tradingDate: quote.tradingDate } : null} />}
            more={<>
          <section className="technical-detail-group technical-tabs" aria-label="기술적 지표 상세">
            <h3>기술적 지표 상세</h3>
            <SegmentTabs label="기술적 지표" items={[
              { label: '추세 · 이동평균', content: <>
              <p className="heatmap-meta">SMA · EMA <InfoTip label="이동평균 설명"><p>SMA는 최근 종가의 단순 평균, EMA는 최근 값에 더 큰 비중을 두는 평균입니다. EMA는 첫 전체 구간의 SMA에서 시작합니다.</p></InfoTip></p>
              <dl className="stock-detail-fields">
                {(['sma', 'ema'] as const).flatMap(kind => (kind === 'sma' ? smaWindows : emaWindows)
                  .filter(period => period !== 365 || indicator?.sma[365] != null).map(period => {
                  const value = indicator?.[kind][period]
                  return <div key={kind + period}><dt>{kind.toUpperCase()} {period}</dt><dd>{formatAnalysisPrice(value, 'KRW')}
                    {value != null && <small>{relative(value)}</small>}</dd></div>
                }))}
              </dl>
              </> },
              { label: '모멘텀 · MACD', content: <>
              <p className="heatmap-meta">MACD <InfoTip label="MACD 설명"><p>단기(12)·장기(26) 이동평균의 차이입니다. 히스토그램은 MACD선과 시그널선의 차이이며, 추세·거래량과 함께 봅니다.</p></InfoTip></p>
              <dl className="stock-detail-fields">
                <div><dt>MACD 12·26</dt><dd>{format(macd?.line)}</dd></div>
                <div><dt>시그널 9</dt><dd>{format(macd?.signal)}</dd></div>
                <div><dt>히스토그램</dt><dd>{format(histogram)}</dd></div>
              </dl>
              </> },
              { label: '기간별 성과 · 1 / 3 / 6개월', content: <>
              <p className="heatmap-meta">{viaToss ? '토스 수정주가(분할 조정) 종가 수익률입니다. 배당 조정 여부는 공급자 표기만 확인됩니다.' : '미수정 종가 수익률입니다. 분할 등 기업행위에 따른 가격 변동이 반영될 수 있습니다.'}</p>
              <dl className="stock-detail-fields">
                {[1, 3, 6].map(months => <div key={months}><dt>{months}개월</dt>
                  <dd>{returns[months] ? <>{returns[months].percent > 0 ? '+' : ''}{formatPercent(returns[months].percent)}
                    <small>비교 거래일 <time dateTime={returns[months].tradingDate}>{returns[months].tradingDate}</time></small></> : '자료 부족'}</dd></div>)}
              </dl>
              </> },
            ]} />
          </section>
          {chartExtra}
            </>}
            footer={<>
          {toss.result && <p className="heatmap-meta provider-basis" data-provider={selection.provider}>
            분석 기준 자료: {viaToss ? `토스증권 수정주가 일봉 ${history!.bars.length}개 · 기준일 ${history!.bars.at(-1)?.tradingDate}` : `KRX 일봉 ${data.history.bars.length}개 · 토스 일봉은 ${selection.reason === 'toss-shorter-than-krx' ? '표본이 더 짧아' : selection.reason === 'toss-older-than-krx' ? '기준일이 더 오래되어' : '사용할 수 없어'} 대체하지 않음`}
            {selection.excludedUnconfirmed && ` · 미확정 일봉(${selection.excludedUnconfirmed}) 제외`} · 두 공급자의 가격 계열은 섞지 않습니다.
          </p>}
          {viaToss ? <p className="heatmap-meta">일봉 {bars.length}거래일 · 토스증권 수정주가 · 기준일 {bars.at(-1)?.tradingDate}</p>
          : data.coverage ? <p className="heatmap-meta">
            KRX 일봉 {data.coverage.availableSessions} / {data.coverage.requestedSessions}거래일
            {data.coverage.shortfallReason && ' · ' + historyShortfall[data.coverage.shortfallReason]}
            {data.stoppedAt && ' · 중단일 ' + data.stoppedAt}
            {!data.coverage.isLatest && ' · ' + historyFreshness[data.coverage.latestStatus]}
          </p> : data.stoppedAt && data.stoppedReason &&
            <small>{data.stoppedAt} 및 이전 제외 · {historyStop[data.stoppedReason]}</small>}
          <KrxAfterHoursStatus details={data.afterHours} />
            </>} />
            </> },
            data.market === 'ETF' || data.market === 'ETN'
              ? { id: 'product', label: '상품 정보', icon: Landmark, content: <EtpProductInfo data={data} /> }
              : { id: 'finance', label: '재무 · 밸류', icon: Landmark, content: <>
          <StockInsights key={'insights' + symbol} symbol={symbol} market="KR" evidence={evidence} owner={owner} />
          <StockDisclosures key={symbol} symbol={symbol} />
            </> },
            ...(notes ? [{ id: 'notes', label: '내 메모', icon: NotebookPen, content: notes }] : []),
          ]} />
        </>}
  </section>
}
