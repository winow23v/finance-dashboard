import { financialNumber, shareVolume } from '../services/financialNumbers'
import { ClientPages } from './ClientPages'
import { formatWon } from '../services/formatWon'
import { SearchButton, useSearchComposition } from './SearchButton'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { useEffect, useState } from 'react'
import { Search, SlidersHorizontal, Star, X } from 'lucide-react'
import { getKrxStocks, marketRequestMessage } from '../services/apiFinanceService'
import { stockHref } from '../services/marketListings'
import type { KrxListingMarket, KrxReason, KrxStocks as StockResults } from '../types/finance'

// Product filter over one search: stocks (KOSPI·KOSDAQ) and ETF/ETN are separate KRX datasets queried side by side.
type Scope = 'ALL' | 'STOCK' | KrxListingMarket
const scopes: [Scope, string][] = [['ALL', '전체'], ['STOCK', '일반주 (KOSPI·KOSDAQ)'], ['KOSPI', 'KOSPI'], ['KOSDAQ', 'KOSDAQ'], ['ETF', 'ETF'], ['ETN', 'ETN']]
const allMarkets: KrxListingMarket[] = ['KOSPI', 'KOSDAQ', 'ETF', 'ETN']
const scopeMarkets = (scope: Scope): KrxListingMarket[] => scope === 'ALL' ? allMarkets : scope === 'STOCK' ? ['KOSPI', 'KOSDAQ'] : [scope]
const productLabel = (market: KrxListingMarket) => market === 'ETF' || market === 'ETN' ? market : '일반주 · ' + market
import { marketSymbolKey, type MarketSymbol } from '../types/marketSymbol'
import { Change } from './QuoteDisplay'

const marketResultLimit = 20

export const krxStateLabels: Record<KrxReason, string> = {
  'provider-not-configured': 'KRX 공급자 미연결',
  'provider-error': 'KRX 조회 실패',
  'not-published': '기준 거래일 확정 종가 미확인',
  weekend: '거래소 휴장',
  'before-collection': '종가 미확인',
}

export function KrxStocks({ selected, onToggle, symbol, blocked }: {
  selected: MarketSymbol[]
  blocked?: boolean
  onToggle: (listing: MarketSymbol) => void
  symbol?: string
}) {
  const { composing, inputEvents } = useSearchComposition()
  const [market, setMarket] = useState<Scope>('ALL')
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ market: Scope; symbol?: string; query: string; revision: number; data: StockResults[] | null; retainedSymbols: Partial<Record<KrxListingMarket, string[]>>; message?: string }>()
  const current = result?.market === market && result.symbol === symbol && result.query === query && result.revision === revision ? result : undefined

  useEffect(() => {
    if (!symbol && !query) return
    const controller = new AbortController()
    const markets: KrxListingMarket[] = symbol ? allMarkets : scopeMarkets(market)
    const filters = symbol ? { symbol } : query ? { q: query } : {}
    void Promise.allSettled(markets.map(value => getKrxStocks(value, filters, controller.signal))).then(outcomes => {
      if (controller.signal.aborted) return
      const data = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : [])
      const failure = outcomes.find(outcome => outcome.status === 'rejected')
      const listingUnavailable = data.some(dataset => dataset.listings.status === 'unavailable')
      const message = failure ? marketRequestMessage(failure.reason, data.length ? '일부 시장의 종목 조회 실패' : '국내 종목 조회 실패')
        : listingUnavailable ? 'KRX 종목 목록 조회 불가' : undefined
      setResult(previous => {
        const sameLookup = previous?.market === market && previous.symbol === symbol && previous.query === query
        const previousData = sameLookup ? previous.data ?? [] : []
        const retainedSymbols: Partial<Record<KrxListingMarket, string[]>> = {}
        const visible = outcomes.flatMap((outcome, index) => {
          const prior = previousData.find(dataset => dataset.market === markets[index])
          if (outcome.status === 'rejected') {
            if (!prior?.items.length) return []
            retainedSymbols[prior.market] = prior.items.map(item => item.symbol)
            return [prior]
          }
          const { items, listings } = outcome.value
          if (listings.status !== 'unavailable' || !prior?.items.length || items.length >= marketResultLimit) return [outcome.value]
          const freshSymbols = new Set(items.map(item => item.symbol))
          const fallback = prior.items.filter(item => !freshSymbols.has(item.symbol)).slice(0, marketResultLimit - items.length)
          if (!fallback.length) return [outcome.value]
          retainedSymbols[outcome.value.market] = fallback.map(item => item.symbol)
          return items.length ? [{ ...outcome.value, items: [...items, ...fallback] }] : [prior]
        })
        const fallbackNotice = data.some(dataset => dataset.items.length) ? ' 일부는 이전 조회 결과입니다.' : ' 이전 조회 결과를 표시합니다.'
        const notice = Object.keys(retainedSymbols).length ? (message ?? '종목 조회 실패') + fallbackNotice : message
        return { market, symbol, query, revision, data: visible.length ? visible : null, retainedSymbols, message: notice }
      })
    })
    return () => controller.abort()
  }, [market, query, revision, symbol])

  const pending = !!(symbol || query) && !current
  const retained = pending && result?.data && result.market === market && result.symbol === symbol && result.query === query ? result : current

  return <section aria-busy={pending} className="panel watch-panel krx-stock-search" aria-label="국내 종목 시세">
    <div className="panel-heading"><h2><Search size={18} aria-hidden="true" /> 전체 종목 검색</h2></div>
    {!symbol && <form className="disclosure-controls terminal-filters krx-search-controls quote-search-controls" onSubmit={event => {
      event.preventDefault()
      if (composing.current || !input.trim() || (input.trim() === query && (pending || !current?.message && current?.data !== null))) return
      setQuery(input.trim())
      setRevision(value => value + 1)
    }}>
      <label><span><SlidersHorizontal size={14} aria-hidden="true" /> 상품</span><select value={market} onChange={event => setMarket(event.target.value as Scope)}>
        {scopes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>종목명 또는 단축코드 <input {...inputEvents} type="search" placeholder="예: 삼성전자, KODEX 200 또는 069500" value={input} maxLength={64} onChange={event => setInput(event.target.value)} /></label>
      <SearchButton pending={pending} disabled={!input.trim() || pending && input.trim() === query} />
      {(input || query) && <button type="button" className="button" onClick={() => {
        setInput('')
        setQuery('')
        setMarket('ALL')
      }}><X size={16} aria-hidden="true" /> 초기화</button>}
    </form>}
    {!symbol && !query ? null : !retained ? <LoadingSkeleton message="국내 종목을 불러오는 중입니다." shape="rows" /> : retained.data === null
      ? <p className="state" role="status">{retained.message}</p>
      : <>
        {!pending && retained.message && <p className="state" role="status">{retained.message}</p>}
        {retained.data.filter((dataset, _, all) => dataset.items.length || all.length === 1 || !all.some(other => other.items.length)
          || dataset.listings.status === 'unavailable').map(dataset => {
        const previousSymbols = retained.retainedSymbols[dataset.market] ?? []
        const mixedResults = previousSymbols.length > 0 && previousSymbols.length < dataset.items.length
        const details = [...new Set([dataset.listings.reason, dataset.trades.reason].filter(reason => reason !== null && reason !== 'before-collection' && reason !== 'weekend'))]
        return <div key={dataset.market}>
          <p className="state">{productLabel(dataset.market)}
            {!previousSymbols.length && dataset.listingDate && ' · 종목 기준 ' + dataset.listingDate}
            {!previousSymbols.length && dataset.trades.tradingDate && ' · 종가 기준 ' + dataset.trades.tradingDate}
            {!previousSymbols.length && (dataset.trades.usingPreviousClose || details.length > 0) && <> <span className="muted-badge">
              {dataset.trades.usingPreviousClose ? '이전 정상 종가 사용' : krxStateLabels[details[0]]}
            </span></>}
            {mixedResults && dataset.trades.usingPreviousClose && <> <span className="muted-badge">
              이번 조회의 시세는 이전 정상 종가 기준
            </span></>}
          </p>
          {dataset.items.length >= marketResultLimit && <small>시장별 최대 {marketResultLimit}개를 표시합니다. 검색어를 좁혀 보세요.</small>}
          {dataset.items.length ? <ClientPages key={dataset.market + ':' + query} items={dataset.items} countLabel="조회된 종목" label={dataset.market + ' 종목 목록 페이지'}>{visible =>
            <ul className="stock-list">{visible.map(item => {
              const listing = { market: 'KR', exchange: 'XKRX', symbol: item.symbol } as const
              const saved = selected.some(entry => marketSymbolKey(entry) === marketSymbolKey(listing))
              const quote = item.quote
              return <li className="terminal-stock-row" key={item.symbol}>
                <div className="terminal-symbol">
                  <a className="stock-detail-link" href={stockHref(listing)} title={item.name}><span className="krx-stock-name">{item.name}</span></a>
                  {previousSymbols.includes(item.symbol) && <small>이전 조회</small>}
                  <small>{item.symbol} · {productLabel(item.market)}{item.shareClass && ' · ' + item.shareClass}</small>
                </div>
                <div className="terminal-metrics">
                  {quote ? <>
                    <strong>{financialNumber(quote.price, 0)}원</strong>
                    {quote.change !== null && quote.changePercent !== null &&
                      <Change market="KR" quote={{ change: quote.change, percent: quote.changePercent }} />}
                    <small className="watch-trading-date"><time dateTime={quote.tradingDate}>{quote.tradingDate}</time> 종가</small>
                    <small>거래량 {quote.volume === null ? '미확인' : shareVolume(quote.volume)}</small>
                    {quote.turnover != null && <small>거래대금 {formatWon(quote.turnover)}</small>}
                    {quote.marketCap != null && <small>시가총액 {formatWon(quote.marketCap)}</small>}
                  </> : <small>유효한 시세 없음</small>}
                </div>
                <button type="button" className="favorite-button" disabled={blocked} aria-pressed={saved} aria-label={item.name + ' 관심종목'}
                  onClick={() => onToggle(listing)}><Star size={19} fill={saved ? 'currentColor' : 'none'} aria-hidden="true" /></button>
              </li>
            })}
          </ul>}</ClientPages> : <p className="state">{dataset.listings.status === 'unavailable' ? '종목 목록 미확인' : '검색 결과 없음'}</p>}
        </div>
      })}</>}
  </section>
}
