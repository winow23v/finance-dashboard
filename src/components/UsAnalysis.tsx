import { LiveTossQuote, StockPrice, useStockQuote } from './LiveTossQuote'
import { financialNumber } from '../services/financialNumbers'
import { invalidateStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { StockInsights } from './StockInsights'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { SubTabs } from './SubTabs'
import { CandlestickChart, Landmark, NotebookPen } from 'lucide-react'
import { SegmentTabs } from "./SegmentTabs"
import { InfoTip } from './InfoTip'
import { lazy, Suspense, useEffect, useRef, useMemo, useState, type ReactNode } from 'react'
import { getUsAnalysis, marketRequestMessage } from '../services/apiFinanceService'
import { loadUsAnalysis } from '../services/usOwnerData'
import { calculatePriceReturns, emaWindows, smaWindows } from '../services/technicalIndicators'
import { Change } from './QuoteDisplay'
import { analyzeDailyHistory, hasAnalysisVolume } from '../services/technicalAnalysis'
import { TechnicalSummary } from './TechnicalSummary'
import { formatAnalysisPrice, formatPercent, formatVolume } from '../services/analysisPrices'

const StockHistoryChart = lazy(() => import('./StockHistoryChart'))

const format = financialNumber
const messages = {
  'provider-not-configured': '미국시장 데이터 공급자 미연결',
  'not-published': '수집 전입니다. 저장된 거래일 데이터가 없습니다.',
  collecting: '수집 대기 중입니다. 다음 수집 이후 다시 확인해 주세요.',
  'provider-error': '일시적으로 수집에 실패했습니다. 잠시 후 다시 조회해 주세요.',
  'rate-limited': '수집 요청 한도에 도달했습니다.',
  unsupported: '지원되는 미국 상장 종목을 확인할 수 없습니다.',
}

// Funds have no company financials to read.
const usFunds = /^(XL[A-Z]{1,2}|VOO|SCHD|SPY|QQQ|DIA|IWM|VTI)$/

export function UsAnalysis({ symbol, indexId, stock, refresh = 0, onRefreshResult, evidence, notes, owner = false, watch }: {
  owner?: boolean; watch?: { saved: boolean; add: () => void; disabled?: boolean }; evidence?: ReactNode; notes?: ReactNode; symbol: string; indexId?: string; stock?: { name: string; meta: string; actions: ReactNode }; refresh?: number; onRefreshResult?: (key: string, failed: boolean) => void
}) {
  const [state, setState] = useState<{ data: Awaited<ReturnType<typeof getUsAnalysis>> } | { error: string }>()
  const [requestedAt, setRequestedAt] = useState<number>()
  const requested = requestedAt === refresh
  const [revision, retry] = useState(0)
  const previousLoad = useRef<{ refresh: number; revision: number } | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    const force = previousLoad.current !== undefined
      && (refresh !== previousLoad.current.refresh || revision !== previousLoad.current.revision)
    previousLoad.current = { refresh, revision }
    if (!indexId && (force || requested)) invalidateStockHistory('US', symbol)
    const load = requested || indexId ? getUsAnalysis(symbol, controller.signal, requested, indexId)
      : force ? loadUsAnalysis(symbol, controller.signal) : readUsStockHistory(symbol)
    void load.then(data => {
      if (controller.signal.aborted) return
      setState({ data })
      onRefreshResult?.("stock", data.status === 'unavailable' || data.reason === 'provider-error' || data.reason === 'rate-limited')
    }, error => {
      if (controller.signal.aborted) return
      onRefreshResult?.("stock", true)
      setState({ error: marketRequestMessage(error, '미국시장 일봉 조회 실패') })
    })
    return () => controller.abort()
  }, [symbol, requested, indexId, revision, refresh])

  const data = state && 'data' in state ? state.data : null
  const quote = data && data.status !== 'unavailable' ? data.quote : null
  const history = data && data.status !== 'unavailable' ? data.history : null
  const unit = indexId ? 'pt' : 'USD'
  const basis = indexId ? '지수 종가' : history?.adjustment === 'split-adjusted' ? '분할 조정' : '배당·분할 조정'
  const sourceLine = data && data.status !== 'unavailable' ? <p className="heatmap-meta analysis-source">
    일봉 {data.source} · 기준일 <time dateTime={data.tradingDate}>{data.tradingDate}</time>
    <InfoTip label="일봉 데이터 기준">
      <p>{history?.adjustment === 'split-adjusted'
        ? '토스증권 수정주가(분할 조정, 공급자 표기) 일봉입니다. 배당 조정 여부는 공급자 문서로 확인되지 않았습니다.'
        : indexId ? '지수의 미수정 일봉입니다.' : 'yfinance로 수집한 배당·분할 조정 일봉입니다.'}</p>
      <p>기술적 지표는 이 일봉만으로 계산하며 다른 제공처의 일봉과 섞지 않습니다. 진행 중인 거래일과 현재가는 포함하지 않습니다.</p>
    </InfoTip>
  </p> : null
  const price = useStockQuote(owner && !indexId ? symbol : null, 'US', quote ? { price: quote.close, change: quote.change, changePercent: quote.changePercent, tradingDate: quote.tradingDate } : undefined)
  const liveLine = owner && !indexId ? <LiveTossQuote state={price} header={!!quote} /> : undefined
  const aligned = !!quote && history?.bars.at(-1)?.tradingDate === quote.tradingDate
  const stale = data?.status === 'stale'
  const collectedAt = data && data.status !== 'unavailable' ? data.collectedAt : null
  const analysis = useMemo(() => history ? analyzeDailyHistory(history, {
    market: 'US', symbol: indexId ?? symbol, collectedAt, simulated: false, stale, aligned, volumeAvailable: hasAnalysisVolume(history, !!indexId),
  }) : null, [history, symbol, indexId, collectedAt, stale, aligned])
  const indicators = analysis?.indicators ?? null
  const returns = useMemo(() => history && indicators ? calculatePriceReturns(history) : {}, [history, indicators])
  const priceChart = history ? <Suspense fallback={<LoadingSkeleton message="가격 차트를 준비하는 중입니다." shape="chart" />}>
    <StockHistoryChart history={history} symbol={symbol} minute={owner} index={!!indexId} />
  </Suspense> : null
  const recentTable = data && data.status !== 'unavailable' ? <details className="chart-data">
    <summary>최근 20거래일 시세 표</summary>
          <div className="us-history-scroll chart-data-scroll" tabIndex={0} role="region" aria-label="최근 20거래일 시세 표">
            <table className="us-history-table">
              <caption className="sr-only">최근 20거래일 OHLCV · {indexId ? '지수 종가' : basis + ' 가격'}</caption>
              <thead><tr>{['거래일', '시가', '고가', '저가', '종가', '거래량'].map(label =>
                <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>{data.history.bars.slice(-20).reverse().map(bar => <tr key={bar.tradingDate}>
                <th scope="row">{bar.tradingDate}</th>
                {[bar.open, bar.high, bar.low, bar.close, bar.volume].map((value, index) =>
                  <td key={index} title={index === 4 ? undefined : String(value)}>{index === 4 ? (indexId && value === 0 ? '미제공' : formatVolume(value)) : formatAnalysisPrice(value, unit)}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
  </details> : null
  const technicalTabs = indicators ? <section className="technical-detail-group technical-tabs" aria-label="기술적 지표 상세">
            <h3>기술적 지표 상세</h3>
            <SegmentTabs label="기술적 지표" items={[
              { label: '추세 분석', content: <>
<p>{indexId ? '지수 종가 기준' : basis + ' 종가 기준'}</p>
              <dl className="stock-detail-fields">
                {(['sma', 'ema'] as const).flatMap(kind => (kind === 'sma' ? smaWindows : emaWindows)
                  .filter(period => period !== 365 || indicators.sma[365] !== null).map(period =>
                  <div key={kind + period}><dt>{kind.toUpperCase()} {period}</dt><dd>{formatAnalysisPrice(indicators[kind][period], unit)}</dd></div>))}
              </dl>
              </> },
              { label: '모멘텀 · MACD', content: <>
              <p className="heatmap-meta">MACD <InfoTip label="MACD 설명"><p>단기(12)·장기(26) 이동평균의 차이입니다. 히스토그램은 시그널선과의 간격이며, 추세·거래량과 함께 봅니다.</p></InfoTip></p>
              <dl className="stock-detail-fields">
                <div><dt>MACD 12·26</dt><dd>{format(indicators.macd.line)}</dd></div>
                <div><dt>시그널 9</dt><dd>{format(indicators.macd.signal)}</dd></div>
                <div><dt>히스토그램</dt><dd>{format(indicators.macd.histogram)}</dd></div>
                <div><dt>20일 평균 거래량</dt><dd>{indexId && indicators.volumeSma20 === 0 ? '미제공' : formatVolume(indicators.volumeSma20)}</dd></div>
              </dl>
              </> },
              { label: '기간별 성과', content: <>
              <dl className="stock-detail-fields">
                {[1, 3, 6].map(months => <div key={months}><dt>{months}개월</dt>
                  <dd>{returns[months] ? formatPercent(returns[months].percent) + ' · ' + returns[months].tradingDate : '자료 부족'}</dd></div>)}
              </dl>
              </> },
            ]} />
          </section> : null
  // The same layout for a stock and for an index page.
  const chartTab = history ? <TechnicalSummary analysis={analysis!} history={history} index={!!indexId} chart={priceChart} live={liveLine}
    company={stock && !indexId ? { symbol, market: 'US', fund: usFunds.test(symbol) } : undefined}
    more={<>{technicalTabs}{recentTable}{sourceLine}</>} /> : <>{recentTable}{liveLine}</>
  return <section className={stock ? "panel stock-detail krx-analysis terminal-detail" : "panel stock-detail krx-analysis"}
    aria-label={stock ? "종목 상세" : "기술적 분석"}>
    {stock && !quote && <header className="stock-identity"><h1>{stock.name}</h1><small>{stock.meta}</small>{stock.actions}</header>}
    {!stock && !indexId && <h2>기술적 분석</h2>}
    {!state ? <LoadingSkeleton message="미국시장 일봉을 불러오는 중입니다." shape="detail" />
      : 'error' in state ? <div className={stock ? "detail-state" : undefined}><p role="alert">{state.error}</p><p>최신 위험 상태 확인 불가</p>
        <button className="button" onClick={() => { setState(undefined); setRequestedAt(undefined); retry(value => value + 1) }}>다시 조회</button></div>
      : !data || data.status === 'unavailable' || !quote ? <div className={stock ? "detail-state" : undefined}>
        <p role="status">{data?.reason ? messages[data.reason] : '자료 없음'}</p>
        <p>{data?.reason === 'provider-error' || data?.reason === 'provider-not-configured'
          ? '최신 위험 상태 확인 불가' : '위험 분석 자료 부족'}</p>
        {!indexId && !requested && data?.reason === 'not-published' &&
          (watch && !watch.saved ? <p className="detail-invite">관심종목에 추가하고 수집을 요청하면 다음 수집 때 채워집니다.
            <button className="button button-primary" type="button" disabled={watch.disabled} onClick={() => { watch.add(); setState(undefined); setRequestedAt(refresh) }}>관심 추가 · 수집 요청</button></p>
            : <button className="button" type="button" onClick={() => { setState(undefined); setRequestedAt(refresh) }}>수집 요청</button>)}
      </div> : <>
        <header className="analysis-quote us-analysis-quote">
          {stock ? <div className="stock-identity"><h1>{stock.name}</h1><small>{stock.meta}</small></div>
            : !indexId && <h3>{symbol} 일별 종가</h3>}
          {price.selected?.live ? <StockPrice state={price} closeLabel="최근 확인 종가" scope={symbol} /> : <div className="analysis-price"><small>최근 확인 종가</small>
          <strong className="us-quote-price" title={String(quote.close)}>{formatAnalysisPrice(quote.close, unit)}</strong>
          {quote.change !== null && quote.changePercent !== null && <Change market="US" quote={{ change: quote.change, percent: quote.changePercent }} detailed />}
          </div>}{stock?.actions}
          {!price.selected?.live && <p className="heatmap-meta analysis-meta">
            <span>거래일 <time dateTime={quote.tradingDate}>{quote.tradingDate}</time></span>
          </p>}
          {data.status === 'stale' && data.reason !== 'collecting' && <>
            <p className="detail-attention" role="status">{data.reason ? ({ 'not-published': '공표 대기', 'provider-error': '마지막 유효값', 'rate-limited': '요청 제한', 'provider-not-configured': '공급 미연결', unsupported: '지원되지 않음' })[data.reason] : '갱신 지연'}</p>
            {!indexId && !requested && data.reason === 'not-published' &&
              <button className="button" type="button" onClick={() => setRequestedAt(refresh)}>갱신 요청</button>}
          </>}
        </header>
        {stock ? <SubTabs label="종목 상세 보기" sticky items={[
          { id: 'chart', label: '차트 · 시세', icon: CandlestickChart, content: chartTab },
          { id: 'finance', label: '재무 · 밸류', icon: Landmark, content: <>
          {!indexId && <StockInsights key={'insights' + symbol} symbol={symbol} market="US" evidence={evidence} />}
          </> },
          ...(notes ? [{ id: 'notes', label: '내 메모', icon: NotebookPen, content: notes }] : []),
        ]} /> : <>
          {chartTab}
          {!indexId && <StockInsights key={'insights' + symbol} symbol={symbol} market="US" evidence={evidence} />}
        </>}
      </>}
    {/* Without stored daily bars the owner's live price and the notes still work. */}
    {!indexId && state && !quote && <>{liveLine}{notes}</>}
  </section>
}
