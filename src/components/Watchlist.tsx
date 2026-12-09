import { financialNumber, financialPercent } from '../services/financialNumbers'
import { LoadingSkeleton } from './LoadingSkeleton'
import { SearchButton, useSearchComposition } from './SearchButton'
import { useEffect, useId, useRef, useState } from 'react'
import { Plus, Search, Star, X } from 'lucide-react'
import type { KrxMarket, KrxStock } from '../types/finance'
import { marketSymbolKey, type EquityMarket, type MarketSymbol } from '../types/marketSymbol'
import { marketListings, stockHref } from '../services/marketListings'
import { favoriteKey, isWatchlistSymbol } from '../services/watchlist'
import { regularQuoteStatus } from './KrxAfterHoursStatus'
import { integratedChange } from '../services/priceBasis'
import { useTossLive, type TossLive } from '../services/useTossOwner'
import { getKrxStocks, marketRequestMessage } from '../services/apiFinanceService'
import { krxObservation, registeredObservation, watchlistObservations, type Observation } from '../services/watchlistMetadata'

import { readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { memberDataEpoch } from '../services/memberTransport'
import { chunk, missingItems } from '../storage/watchlistMutations'
import { createRequestCache } from '../services/requestCache'
import { summarizeWatchlistHistory, storeWatchlistAnalysis, type AnalysisSummary } from '../services/watchlistAnalysis'
import { rankWatchlist, type WatchlistSort, type WatchlistTrend } from '../services/watchlistView'
import { technicalQualityMessage } from '../services/technicalIndicators'

const analysisCache = createRequestCache<AnalysisSummary | null>(64, 5 * 60_000)
const trendLabels: Record<WatchlistTrend, string> = {
  up: '상승', down: '하락', sideways: '횡보', 'turn-up': '상승 전환 후보', 'turn-down': '하락 전환 후보', unavailable: '추세 자료 부족',
}

async function loadAnalysis(listing: MarketSymbol) {
  const result = await (listing.market === 'KR' ? readKrxStockHistory(listing.symbol) : readUsStockHistory(listing.symbol))
  return summarizeWatchlistHistory(result)
}

type Props = {
  selected: MarketSymbol[]; onToggle: (symbol: MarketSymbol) => void; market?: EquityMarket
  blocked?: boolean; pending?: ReadonlySet<string>; loading?: boolean; live?: boolean; summary?: boolean
  standalone?: boolean; storage?: 'account' | 'browser'
}

type Row = { listing: MarketSymbol; observation?: Observation }

function StockList({ rows, saved, onToggle, label, blocked, pending, showQuoteStatus, analysisControls, toss }: {
  pending?: ReadonlySet<string>; toss?: TossLive | null; rows: Row[]; saved: Set<string>; onToggle: Props['onToggle']; label: string; blocked?: boolean; showQuoteStatus?: boolean; analysisControls?: (listing: MarketSymbol) => React.ReactNode
}) {
  return <ul className="stock-list" aria-label={label}>
    {rows.map(({ listing, observation }) => {
      const { name, segment, currency, quote, regular, afterHours } = { ...registeredObservation(listing), ...observation }
      const active = saved.has(favoriteKey(listing))
      const venue = segment ?? (listing.exchange === 'US' ? '거래소 미확인' : listing.exchange)
      const status = regular?.usingPreviousClose ? '이전 정상 종가 사용' : regular?.reason && !['before-collection', 'weekend'].includes(regular.reason) ? regularQuoteStatus(regular.reason)
        : afterHours?.every(entry => entry.status === 'market-closed') && afterHours.length ? '시간외 휴장' : undefined
      const price = quote && (currency === 'USD' ? '$' + financialNumber(quote.price, quote.price < 1 ? 4 : 2)
        : financialNumber(quote.price, currency === 'KRW' ? 0 : 2) + (currency === 'KRW' ? '원' : ''))
      const busy = !!pending?.has(favoriteKey(listing))
      return <li className="watch-row" key={marketSymbolKey(listing)} data-pending={busy || undefined}>
        <a className="stock-detail-link watch-identity" href={stockHref(listing)} title={name}>
          <span className="watch-name">{name ?? (listing.market === 'KR' ? listing.symbol : '종목명 미확인')}</span>
          <small className="watch-symbol"><span>{listing.symbol}</span><span>{venue}</span></small>
        </a>
        {(quote || showQuoteStatus) && <div className="watch-metrics">
          {quote ? <>
            <strong>{price}</strong>
            {quote.changePercent !== null && <span data-market={listing.market} className={quote.changePercent > 0 ? 'up' : quote.changePercent < 0 ? 'down' : 'flat'}>
              {financialPercent(quote.changePercent, true)}
            </span>}
          </> : <small>확인된 종가 없음</small>}
        </div>}
        <button type="button" className="favorite-button" disabled={blocked} aria-busy={busy || undefined} aria-pressed={active}
          aria-label={(name ?? listing.symbol) + (active ? ' 관심종목에서 삭제' : ' 관심종목에 추가')}
          onClick={() => onToggle(listing)}><Star size={19} fill={active ? 'currentColor' : 'none'} aria-hidden="true" /></button>
        {analysisControls?.(listing)}
        {(() => {
          // Owner-only integrated trade (KRX+NXT). Shown beside, never instead of, the confirmed KRX close.
          const trade = listing.market === 'KR' ? toss?.quotes.get(listing.symbol)?.trade : undefined
          if (!trade) return null
          const move = integratedChange(trade.price, trade.observedAt, quote && { price: quote.price, tradingDate: quote.tradingDate, change: quote.changePercent === null ? null : quote.price - quote.price / (1 + quote.changePercent / 100) })
          return <div className="watch-live" data-live={toss?.quotes.get(listing.symbol)?.live ? 'true' : 'false'}>
            <strong>{financialNumber(trade.price, 0)}원</strong>
            {move.percent !== null && <span data-market="KR" className={move.percent > 0 ? 'up' : move.percent < 0 ? 'down' : 'flat'}>{financialPercent(move.percent, true)}</span>}
            <small>통합 체결가 · {new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(trade.observedAt))} KST{toss?.quotes.get(listing.symbol)?.live ? '' : ' · 실시간 아님'}{move.percent === null ? ' · 등락 기준 미확인' : ''}</small>
          </div>
        })()}
        {(quote || status) && <div className="watch-basis">
          {quote && <small><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가</small>}
          {status && <small className="muted-badge">{status}</small>}
        </div>}
      </li>
    })}
  </ul>
}

export function Watchlist({ selected, onToggle, market, blocked, pending, loading, live, summary, standalone, storage }: Props) {
  const [order, setOrder] = useState<WatchlistSort>('saved')
  const [region, setRegion] = useState<'all' | EquityMarket>('all')
  const [direction, setDirection] = useState('all')
  const [trend, setTrend] = useState<'all' | WatchlistTrend>('all')
  const [analysisKey, setAnalysisKey] = useState<string>()
  const [analysisFailed, setAnalysisFailed] = useState(false)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [analysisResults, setAnalysisResults] = useState(new Map<string, AnalysisSummary | null>())
  const epoch = memberDataEpoch()
  const analysisIdentity = (listing: MarketSymbol) => JSON.stringify([epoch, marketSymbolKey(listing)])
  const analysisFor = (listing: MarketSymbol) => {
    const key = analysisIdentity(listing)
    return analysisResults.get(key) ?? analysisCache.read(key)
  }
  const showAnalysis = (listing: MarketSymbol) => {
    const key = analysisIdentity(listing)
    if (analysisKey === key) { setAnalysisKey(undefined); return }
    setAnalysisKey(key)
    setAnalysisBusy(true)
    setAnalysisFailed(false)
    void analysisCache.load(key, () => loadAnalysis(listing), storeWatchlistAnalysis)
      .then(data => setAnalysisResults(previous => new Map([...previous, [key, data]])),
        () => setAnalysisFailed(true))
      .finally(() => setAnalysisBusy(false))
  }
  const { composing, inputEvents } = useSearchComposition()
  const [composingInput, setComposingInput] = useState(false)
  const dispatchSearch = useRef<() => void>(undefined)
  const [searchAttempt, setSearchAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [observations, setObservations] = useState(new Map<string, Observation>())
  const [quoteStatus, setQuoteStatus] = useState<'loading' | 'ready' | 'error'>()
  const [search, setSearch] = useState<{ query: string; attempt: number; markets: Partial<Record<KrxMarket, KrxStock[]>>; rows: Row[]; message?: string }>()
  const titleId = useId()
  const inputId = useId()
  const editor = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const saved = new Set(selected.map(favoriteKey))
  const inMarket = (listing: MarketSymbol) => !market || market === listing.market
  const marketRows = selected.filter(inMarket)
  const toss = useTossLive([], standalone ? marketRows.filter(item => item.market === 'KR').map(item => item.symbol) : [], 5_000)
  const quoteFor = (item: MarketSymbol) => observations.get(marketSymbolKey(item))?.quote
  const matchesDirection = (item: MarketSymbol) => {
    const change = quoteFor(item)?.changePercent ?? 0
    return direction === 'all' || (direction === 'up' ? change > 0 : change < 0)
  }
  const rows = summary ? marketRows.slice(0, 3) : standalone
    ? rankWatchlist(marketRows.filter(item => (region === 'all' || item.market === region)
      && matchesDirection(item)
      && (trend === 'all' || (analysisFor(item)?.trend ?? 'unavailable') === trend)), order,
      item => observations.get(marketSymbolKey(item))?.name ?? registeredObservation(item).name ?? item.symbol,
      item => {
        const quote = quoteFor(item)
        return order === 'price' ? quote?.price : quote?.changePercent
      })
    : marketRows
  const term = query.trim().slice(0, 64)
  const domesticSearch = !composingInput && !!live && market !== 'US' && term.length > 0
  const searchResult = domesticSearch && search?.query === term ? search : undefined
  const searching = domesticSearch && searchResult?.attempt !== searchAttempt

  function resetSearch() {
    composing.current = false
    setComposingInput(false)
    setQuery('')
    setSearch(undefined)
  }

  const quoteScope = (summary ? 'summary:' : '') + (market ?? '*')
  const itemsKey = selected.filter(item => !market || item.market === market).map(marketSymbolKey).join('|')
  const requested = useRef(new Set<string>()) // symbols whose quotes are stored or on the way (never refetched on a list change)
  useEffect(() => {
    if (!live) return
    const visible = selected.filter(item => !market || item.market === market)
    const items = (summary ? visible.slice(0, 3) : visible).filter(isWatchlistSymbol)
    // Adding or removing one symbol must not reload every other row: only symbols without a stored quote are requested.
    const todo = missingItems(items, requested.current, marketSymbolKey)
    if (!todo.length) return
    const controller = new AbortController()
    const finished = new Set<string>()
    for (const item of todo) requested.current.add(marketSymbolKey(item))
    if (standalone) setQuoteStatus('loading')
    let failed = false
    const batches = chunk(todo, 20)
    async function worker() {
      for (let batch = batches.shift(); batch && !controller.signal.aborted; batch = batches.shift()) {
        try {
          const entries = await watchlistObservations(batch, controller.signal)
          if (controller.signal.aborted) return
          for (const item of batch) finished.add(marketSymbolKey(item))
          setObservations(previous => new Map([...previous, ...entries]))
        } catch {
          if (controller.signal.aborted) return
          failed = true
          for (const item of batch) requested.current.delete(marketSymbolKey(item)) // a later list change may retry them
        }
      }
    }
    // At most three requests at a time: the server limits each member to 60 requests per minute.
    void Promise.all([worker(), worker(), worker()]).then(() => {
      if (standalone && !controller.signal.aborted) setQuoteStatus(failed ? 'error' : 'ready')
    })
    return () => {
      controller.abort()
      for (const item of todo) if (!finished.has(marketSymbolKey(item))) requested.current.delete(marketSymbolKey(item))
    }
    // The list is compared by its content (itemsKey), not by array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, quoteScope, live, standalone])

  useEffect(() => {
    if (!domesticSearch) return
    const controller = new AbortController()
    const searchNow = async () => {
      if (dispatchSearch.current !== searchNow) return
      dispatchSearch.current = undefined
      const filters = /^(?=[0-9A-Z]*[0-9])[0-9A-Z]{6}$/i.test(term) ? { symbol: term.toUpperCase() } : { q: term }
      const markets = ['KOSPI', 'KOSDAQ'] as const
      const results = await Promise.allSettled(markets.map(segment => getKrxStocks(segment, filters, controller.signal)))
      if (controller.signal.aborted) return
      const failures = results.filter(result => result.status === 'rejected' || result.value.listings.status === 'unavailable')
      const timedOut = failures.some(result => result.status === 'rejected'
        && marketRequestMessage(result.reason, '') === '응답 시간 초과')
      const freshSymbols = new Set(results.flatMap(result => result.status === 'fulfilled'
        ? result.value.items.map(item => item.symbol) : []))
      setSearch(previous => {
        const retained = previous?.query === term ? previous.markets : {}
        const marketItems: Partial<Record<KrxMarket, KrxStock[]>> = {}
        results.forEach((result, index) => {
          const market = markets[index]
          const items = result.status === 'fulfilled' ? result.value.items : []
          const incomplete = result.status === 'rejected' || result.value.listings.status === 'unavailable'
          const fallback = incomplete ? (retained[market] ?? []).filter(item => !freshSymbols.has(item.symbol)) : []
          marketItems[market] = [...items, ...fallback]
        })
        const items = Object.values(marketItems).flat().filter(item => !filters.symbol || item.symbol === filters.symbol)
        const counts = new Map<string, number>()
        for (const item of items) counts.set(item.symbol, (counts.get(item.symbol) ?? 0) + 1)
        const rows = items.filter(item => counts.get(item.symbol) === 1).map(item => ({
          listing: { market: 'KR', exchange: 'XKRX', symbol: item.symbol } as const, observation: krxObservation(item),
        }))
        const hasFreshRows = rows.some(row => freshSymbols.has(row.listing.symbol))
        const failed = failures.length === results.length && !hasFreshRows
        const message = failed
          ? (timedOut ? '응답 시간 초과' : 'KRX 종목을 조회할 수 없습니다.')
            + (rows.length ? ' 이전 조회 결과를 표시합니다.' : '')
          : failures.length ? timedOut ? '일부 KRX 시장의 응답 시간 초과' : '일부 KRX 종목 정보를 확인할 수 없습니다.' : undefined
        return { query: term, attempt: searchAttempt, markets: marketItems, rows, message }
      })
    }
    dispatchSearch.current = searchNow
    const timer = window.setTimeout(searchNow, 350)
    return () => {
      window.clearTimeout(timer)
      if (dispatchSearch.current === searchNow) dispatchSearch.current = undefined
      controller.abort()
    }
  }, [domesticSearch, term, searchAttempt])

  const words = term.toLocaleLowerCase('ko-KR').split(/\s+/).filter(Boolean)
  const matches = marketListings.filter(({ listing, name, currency }) => {
    const fields = [name, listing.symbol, listing.exchange, currency].join(' ').toLocaleLowerCase('ko-KR')
    return inMarket(listing) && words.every(word => fields.includes(word))
  })
  const results = new Map<string, Row>(matches.map(({ listing }) => [favoriteKey(listing), { listing }]))
  for (const row of searchResult?.rows ?? []) results.set(favoriteKey(row.listing), row)
  const ticker = term.toUpperCase().replace('.', '-')
  const candidate: MarketSymbol = { market: 'US', exchange: 'US', symbol: ticker }
  if (market !== 'KR' && isWatchlistSymbol(candidate) && !results.has(favoriteKey(candidate))
    && !marketListings.some(({ listing }) => favoriteKey(listing) === favoriteKey(candidate))) {
    results.set(favoriteKey(candidate), { listing: candidate })
  }
  const title = market === 'KR' ? '국내 관심종목' : market === 'US' ? '해외 관심종목' : '관심종목'

  const renderRows = (items: MarketSymbol[], label: string) => <StockList
    rows={items.map(listing => ({ listing, observation: observations.get(marketSymbolKey(listing)) }))}
    saved={saved} onToggle={onToggle} label={label} blocked={blocked} pending={pending} toss={toss}
    showQuoteStatus={standalone && live && quoteStatus === 'ready'}
    analysisControls={standalone && live ? listing => {
      const expanded = analysisKey === analysisIdentity(listing)
      const data = analysisFor(listing)
      return <div className="watch-analysis">
        <button type="button" className="button" aria-expanded={expanded} disabled={analysisBusy}
          onClick={() => showAnalysis(listing)}>기술 요약</button>
        {expanded && <small role="status">{analysisBusy ? '확정 일봉을 확인하는 중입니다.' : analysisFailed ? '기술 요약을 조회하지 못했습니다.' : !data ? '분석 자료 부족'
          : <>분석 기준일 <time dateTime={data.date}>{data.date}</time> · {technicalQualityMessage(data.quality)} · {trendLabels[data.trend]} · RSI {data.rsi === null ? 'N/A'
            : data.rsi >= 70 ? '과매수 구간' : data.rsi <= 30 ? '과매도 구간' : '중립 구간'}
            {data.aboveEma20 !== null && ' · EMA 20 ' + (data.aboveEma20 ? '위' : '이하')}
            {data.refreshFailure === 'provider-error' && ' · 최신 일봉 수집 실패, 이전 일봉 사용'}
            {data.refreshFailure === 'rate-limited' && ' · 최신 일봉 수집 요청 한도 도달, 이전 일봉 사용'}</>}</small>}
      </div>
    } : undefined} />

  return <section className={summary ? 'panel watch-panel overview-watch' : standalone ? 'panel watch-panel watch-workspace' : 'panel watch-panel'}>
    <div className="panel-heading">
      <div><h2><Star size={17} aria-hidden="true" /> {standalone ? '저장한 종목' : title}</h2>
        {!loading && <p>{marketRows.length}개 종목{storage && (storage === 'account' ? ' · 회원 계정에 저장' : ' · 이 브라우저에 저장')}</p>}</div>
      <button type="button" className="button" onClick={() => {
        resetSearch()
        editor.current?.showModal()
        input.current?.focus()
      }}><Plus size={16} aria-hidden="true" /> 종목 검색</button>
    </div>
    {standalone && marketRows.length > 0 && <div className="watch-view-controls terminal-filters">
      <label>시장 <select value={region} onChange={event => setRegion(event.target.value as typeof region)}>
        <option value="all">전체</option><option value="KR">국내</option><option value="US">해외</option>
      </select></label>
      <label>정렬 <select value={order} onChange={event => setOrder(event.target.value as WatchlistSort)}>
        <option value="saved">등록 순서</option><option value="name">종목명</option><option value="price">가격</option><option value="change">등락률</option>
      </select></label>
      {live && <label>등락 <select value={direction} onChange={event => setDirection(event.target.value)}>
        <option value="all">전체</option><option value="up">상승</option><option value="down">하락</option>
      </select></label>}
      {live && <label>확인한 추세 <select value={trend} onChange={event => setTrend(event.target.value as typeof trend)}>
        <option value="all">전체</option>{Object.entries(trendLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>}
    </div>}
    {standalone && rows.length > 0 && (quoteStatus === 'loading' || quoteStatus === 'error') &&
      <p className="data-message watch-quote-message" data-state={quoteStatus} role="status">
        {quoteStatus === 'loading' ? '종가 정보를 불러오는 중입니다.' : '일부 종가를 조회하지 못했습니다. 기존 조회값은 계속 표시합니다.'}
      </p>}
    {rows.length ? standalone ? (['KR', 'US'] as const).map(region => {
      const items = rows.filter(item => item.market === region)
      if (!items.length) return null
      const label = region === 'KR' ? '국내 관심종목' : '해외 관심종목'
      return <section className="watch-market-group" key={region} aria-label={label}>
        <h3>{label} <small>{items.length}개</small></h3>
        {renderRows(items, label)}
      </section>
    }) : renderRows(rows, title)
      : !loading && <div className="state watch-empty" data-state="empty">
        <strong>{marketRows.length ? '조건에 맞는 종목이 없습니다.' : '등록된 관심종목이 없습니다.'}</strong>
        {standalone && <p>종목 검색에서 이름이나 코드를 입력하고 별 버튼으로 추가하세요.</p>}
      </div>}
    {summary && <a className="text-link overview-watch-link" href="#watchlist">관심종목 전체 보기</a>}
    <dialog className="stock-search-dialog" ref={editor} aria-labelledby={titleId} onClose={resetSearch} onClick={event => {
      if (event.target instanceof Element && event.target.closest('a')) editor.current?.close()
    }}>
      <div className="panel-heading"><h2 id={titleId}>종목 검색</h2><button type="button" className="icon-button" aria-label="닫기"
        onClick={() => editor.current?.close()}><X size={20} /></button></div>
      <label className="sr-only" htmlFor={inputId}>기업명 또는 종목 코드</label>
      <form className="search quote-search-controls" aria-busy={searching} onSubmit={event => {
        event.preventDefault()
        if (composing.current) return
        if (dispatchSearch.current) dispatchSearch.current()
        else if (!searching && searchResult?.message) {
          setSearchAttempt(attempt => attempt + 1)
        }
      }}>
        <Search size={18} aria-hidden="true" />
        <input id={inputId} ref={input} type="search" value={query} maxLength={64} onChange={event => setQuery(event.target.value)}
          onCompositionStart={() => { inputEvents.onCompositionStart(); setComposingInput(true) }}
          onCompositionEnd={() => { inputEvents.onCompositionEnd(); setComposingInput(false) }}
          placeholder={market === 'US' ? '예: Apple 또는 AAPL' : '기업명 또는 종목 코드'} />
        {query && <button type="button" className="icon-button search-clear" aria-label="검색어 초기화" onClick={() => {
          resetSearch()
          input.current?.focus()
        }}><X size={18} aria-hidden="true" /></button>}
        {live && market !== 'US' && <SearchButton pending={searching} disabled={!term || composingInput} />}
      </form>
      {searching && !searchResult?.rows.length && <LoadingSkeleton message="KRX 종목 검색 중입니다." shape="rows" />}
      {!searching && searchResult?.message && <p className="state data-message" data-state="error" role="status">{searchResult.message} 다시 검색할 수 있습니다.</p>}
      {results.size > 0 ? <StockList rows={[...results.values()]} saved={saved} onToggle={onToggle} label="종목 검색 결과" blocked={blocked} pending={pending} />
        : (!domesticSearch || !searching && !searchResult?.message) && <p className="state" role="status">검색 결과가 없습니다.</p>}
    </dialog>
  </section>
}
