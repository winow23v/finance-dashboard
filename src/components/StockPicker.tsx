import { useEffect, useId, useMemo, useState } from 'react'
import { getKrxStocks } from '../services/apiFinanceService'
import { marketListings } from '../services/marketListings'
import { ownerName, useSymbolNames } from '../services/symbolNames'
import { searchUsListings, useOwnerUsNames, usListingDetail, usSearchNote, type UsSearchResult } from '../services/usOwnerData'

export type PickedStock = { market: 'KR' | 'US'; exchange: string; symbol: string; name: string; currency: 'KRW' | 'USD' }
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// Searchable combobox (name / code / ticker) with a market filter. Local listings answer instantly; with a live API,
// Korean names and codes are also searched through the KRX listing catalogue. No hard-coded dropdown, no order features.
export function StockPicker({ value, onPick, live }: { value: PickedStock | null; onPick: (stock: PickedStock) => void; live: boolean }) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [market, setMarket] = useState<'ALL' | 'KR' | 'US'>('ALL')
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState<PickedStock[]>([])
  const [active, setActive] = useState(0)
  const q = normalize(query)
  const nameVersion = useSymbolNames()
  useOwnerUsNames(open ? marketListings.map(entry => entry.listing) : [])
  useEffect(() => {
    setRemote([])
    if (!live || q.length < 2 || market === 'US') return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void Promise.all((['KOSPI', 'KOSDAQ', 'ETF', 'ETN'] as const).map(m => getKrxStocks(m, { q: query.trim() }, controller.signal).catch(() => null))).then(results => {
        if (controller.signal.aborted) return
        setRemote(results.flatMap(result => result?.items ?? []).slice(0, 20)
          .map(item => ({ market: 'KR' as const, exchange: 'XKRX', symbol: item.symbol, name: item.name, currency: 'KRW' as const })))
      })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [q, query, market, live])
  const [us, setUs] = useState<{ query: string; result: UsSearchResult | null }>()
  useEffect(() => {
    if (!live || !q || market === 'KR') return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void searchUsListings(query, controller.signal).catch((): UsSearchResult => ({ status: 'unavailable', total: 0, items: [] }))
        .then(result => { if (!controller.signal.aborted) setUs({ query, result }) })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [q, query, market, live])
  const usResult = us?.query === query ? us.result : null
  const options = useMemo(() => {
    const local = marketListings.map(entry => ({ market: entry.listing.market, exchange: entry.listing.exchange, symbol: entry.listing.symbol, name: ownerName(entry.listing) ?? entry.name, currency: entry.currency }) as PickedStock)
    const all = [...local, ...remote.filter(item => !local.some(entry => entry.symbol === item.symbol && entry.market === item.market))]
    // Master results already matched the query on the server (English names included), so they are not filtered again.
    // Deduplicated against what is actually shown: a built-in listing hidden by the text filter must not hide its master match.
    const shown = all.filter(item => (market === 'ALL' || item.market === market) && (!q || normalize(item.name + item.symbol + (marketListings.find(entry => entry.listing.symbol === item.symbol)?.name ?? '')).includes(q)))
    const listed = market === 'KR' ? [] : (usResult?.items ?? []).filter(item => !shown.some(entry => entry.market === 'US' && entry.symbol === item.symbol))
      .map(item => ({ market: 'US' as const, exchange: 'US', symbol: item.symbol, name: item.name, currency: 'USD' as const, detail: usListingDetail(item) }))
    return [...shown, ...listed].slice(0, 30) as (PickedStock & { detail?: string })[]
  }, [q, market, remote, usResult, nameVersion])
  const choose = ({ market, exchange, symbol, name, currency }: PickedStock) => { onPick({ market, exchange, symbol, name, currency }); setQuery(''); setOpen(false) }
  return <div className="stock-picker">
    <div className="periods" role="group" aria-label="시장 필터">
      {([['ALL', '전체'], ['KR', '국내'], ['US', '미국']] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={market === key} onClick={() => setMarket(key)}>{label}</button>)}
    </div>
    <label className="stock-picker-field"><span>종목 검색 (이름·코드·티커)</span>
      <input role="combobox" aria-expanded={open} aria-controls={id + '-list'} aria-autocomplete="list" aria-activedescendant={open && options[active] ? id + '-' + active : undefined}
        value={query} placeholder={value ? `${value.name} (${value.symbol})` : '예: 삼성전자, 005930, AAPL'} autoComplete="off"
        onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0) }} onFocus={() => setOpen(true)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(index => Math.min(options.length - 1, index + 1)) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, index - 1)) }
          else if (event.key === 'Enter' && open && options[active]) { event.preventDefault(); choose(options[active]) }
          else if (event.key === 'Escape') setOpen(false)
        }} /></label>
    {value && <p className="stock-picker-selected" role="status">선택: <strong>{value.name}</strong> <small>{value.market === 'KR' ? '국내' : '미국'} · {value.symbol} · {value.currency}</small></p>}
    {open && <ul id={id + '-list'} role="listbox" className="stock-picker-list" aria-label="종목 검색 결과">
      {options.length === 0 ? <li role="presentation" className="stock-picker-empty">{q ? '검색 결과가 없습니다.' : '검색어를 입력하세요.'}</li>
        : options.map((item, index) => <li key={item.market + item.symbol} id={id + '-' + index} role="option" aria-selected={index === active}
          onMouseDown={event => { event.preventDefault(); choose(item) }}>
          <span>{item.name}</span><small>{item.market === 'KR' ? '국내' : '미국'} · {item.detail ?? item.symbol + ' · ' + item.currency}</small></li>)}
      {usSearchNote(usResult) && <li role="presentation" className="stock-picker-empty">{usSearchNote(usResult)}</li>}
    </ul>}
  </div>
}
