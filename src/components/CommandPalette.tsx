import { Command } from 'cmdk'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { krxSearchScopes, type KrxSearchEntry, type KrxSearchScope } from '../services/krxSearch'
import { searchUsListings, usListingDetail, usSearchNote, type UsSearchResult } from '../services/usOwnerData'
import { href, navigate, pageOfPath } from '../services/routes'
import { parseStockPage, stockHref } from '../services/marketListings'
import { queueTrade } from '../storage/usePortfolio'
import { followViewport } from '../services/viewport'
import { WatchStar } from './watch/WatchStar'
import type { MarketSymbol } from '../types/marketSymbol'
import { track } from '../services/analytics'

/** `id` separates entries that open the same address (indicator names that share one screen). */
export type PaletteEntry = { id?: string; label: string; detail: string; href: string; keywords?: string; group: string }
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// Prefix and substring matches rank first; scattered character matches (초성-free fuzzy) rank last.
function rank(value: string, search: string, keywords?: string[]) {
  const query = normalize(search)
  if (!query) return 1
  // value is the unique href; keywords[0] is the visible label.
  const label = normalize(keywords?.[0] ?? value)
  const searchable = normalize((keywords ?? []).join(''))
  if (label === query) return 1
  if (label.startsWith(query)) return .9
  if (searchable.includes(query)) return .7
  let position = 0
  for (const character of query) {
    const match = searchable.indexOf(character, position)
    if (match === -1) return 0
    position = match + 1
  }
  return .3 / position
}

type RemoteSearch = (query: string, scope: KrxSearchScope, signal: AbortSignal) => Promise<{ entries: KrxSearchEntry[]; failed: boolean }>
type RemoteState = { key: string; entries: KrxSearchEntry[]; failed: boolean } | undefined

/**
 * ⌘K / Ctrl+K palette: menus, indices, FX and stocks. cmdk renders inside a native <dialog> (no runtime <style>).
 * With `searchListings`, a query of 2+ characters also searches every KRX listing (stocks, ETF, ETN) after a short pause;
 * the previous request is aborted on every change, so typing never queues requests.
 */
export function CommandPalette({ entries, searchListings }: { entries: PaletteEntry[]; searchListings?: RemoteSearch }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<KrxSearchScope>('ALL')
  const [remote, setRemote] = useState<RemoteState>()
  const term = query.trim()
  const remoteKey = searchListings && term.length >= 2 ? scope + ':' + term : ''
  useEffect(() => {
    if (!remoteKey || !searchListings) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchListings(term, scope, controller.signal).then(
        result => { if (!controller.signal.aborted) setRemote({ key: remoteKey, ...result }) },
        () => { if (!controller.signal.aborted) setRemote({ key: remoteKey, entries: [], failed: true }) })
    }, 350)
    return () => { clearTimeout(timer); controller.abort() }
  }, [remoteKey, scope, searchListings, term])
  // Owner-only US master search; it resolves to null for every other account, without a request.
  const usKey = term && scope === 'ALL' ? term : ''
  const [us, setUs] = useState<{ key: string; result: UsSearchResult | null }>()
  useEffect(() => {
    if (!usKey) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchUsListings(usKey, controller.signal).then(
        result => { if (!controller.signal.aborted) setUs({ key: usKey, result }) },
        () => { if (!controller.signal.aborted) setUs({ key: usKey, result: { status: 'unavailable', total: 0, items: [] } }) })
    }, 350)
    return () => { clearTimeout(timer); controller.abort() }
  }, [usKey])
  const usCurrent = usKey && us?.key === usKey ? us.result : null
  const listedSymbols = new Set(entries.map(entry => parseStockPage(pageOfPath(entry.href) ?? '')).filter(stock => stock?.market === 'US').map(stock => stock!.symbol))
  const usEntries: PaletteEntry[] = (usCurrent?.items ?? []).filter(item => !listedSymbols.has(item.symbol))
    .map(item => ({ label: item.name, detail: usListingDetail(item), href: stockHref({ market: 'US', exchange: 'US', symbol: item.symbol }),
      keywords: [item.symbol, item.englishName, term].filter(Boolean).join(' '), group: '미국 종목' }))
  const known = new Set(entries.map(entry => entry.href))
  const current = remote?.key === remoteKey ? remote : undefined
  // Server results already matched the query; the query is added to their keywords so the local ranking keeps them.
  const listings = (current?.entries ?? []).filter(entry => !known.has(entry.href)).map(entry => ({ ...entry, keywords: entry.keywords + ' ' + term }))
  // A US ticker outside the built-in list can still be opened, starred and traded by typing it.
  const ticker = term.toUpperCase().replace('.', '-')
  const typed: PaletteEntry[] = /^[A-Z][A-Z-]{0,5}$/.test(ticker) && !usCurrent?.items.some(item => item.symbol === ticker) && !entries.some(entry => entry.group === '종목' && (entry.keywords?.split(' ')[0] === ticker || entry.label.toUpperCase() === ticker))
    ? [{ label: ticker, detail: '미국 · 티커로 열기', href: stockHref({ market: 'US', exchange: 'US', symbol: ticker }), keywords: ticker + ' ' + term, group: '미국 티커' }] : []
  // A built-in US entry that the master matched keeps the query in its keywords, or the local ranking would hide it.
  const matched = new Set(usCurrent?.items.map(item => item.symbol))
  const local = entries.map(entry => {
    const stock = matched.size ? parseStockPage(pageOfPath(entry.href) ?? '') : null
    return stock?.market === 'US' && matched.has(stock.symbol) ? { ...entry, keywords: (entry.keywords ?? '') + ' ' + term } : entry
  })
  const all: PaletteEntry[] = [...local, ...listings, ...usEntries, ...typed]
  const unfollow = useRef<() => void>(undefined)
  const groups = [...new Set(all.map(entry => entry.group))]
  const open = () => {
    const element = dialog.current
    if (!element || element.open || document.querySelector('dialog:modal')) return
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setRemote(undefined)
    element.showModal()
    document.documentElement.classList.add('sheet-open')
    unfollow.current = followViewport(element)
    input.current?.focus()
  }
  const choose = (href: string) => {
    dialog.current?.close()
    if (pageOfPath(href)?.startsWith('stock/')) track('stock_search', { feature_name: 'command_palette' })
    if (location.pathname === href) window.scrollTo(0, 0)
    else navigate(href)
  }
  const trade = (stock: MarketSymbol, name: string, side: 'buy' | 'sell') => {
    dialog.current?.close()
    queueTrade({ market: stock.market, exchange: stock.exchange, symbol: stock.symbol, name,
      currency: stock.market === 'KR' ? 'KRW' : 'USD', account: 'paper', side })
    navigate(href('portfolio'))
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      // `/` only outside text entry, so it can still be typed into any field (IME composition included).
      const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing
        && !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
      if (slash || (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener('keydown', shortcut)
      document.documentElement.classList.remove('sheet-open')
    }
  }, [])
  return <>
    <button type="button" className="command-trigger" aria-label="통합 검색" title="통합 검색 (/ · ⌘K / Ctrl+K)" aria-haspopup="dialog"
      aria-keyshortcuts="/ Meta+K Control+K" onClick={open}>
      <Search size={16} strokeWidth={1.75} aria-hidden="true" />
      <span className="command-trigger-label">검색</span><kbd>⌘K</kbd>
    </button>
    <dialog className="command-dialog" ref={dialog} aria-label="통합 검색"
      onClose={() => {
        document.documentElement.classList.remove('sheet-open')
        unfollow.current?.()
        previousFocus.current?.focus({ preventScroll: true })
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <Command label="통합 검색" filter={rank} loop>
        <div className="command-field">
          <Search size={18} strokeWidth={1.75} aria-hidden="true" />
          <Command.Input ref={input} value={query} onValueChange={setQuery} placeholder="종목·지수·경제지표·메뉴 검색" aria-label="종목, 지수, 환율, 경제지표 또는 메뉴 검색" />
          <button type="button" className="icon-button" aria-label="검색 닫기" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        {searchListings && <div className="periods command-scopes" role="group" aria-label="KRX 종목 검색 범위">
          {krxSearchScopes.map(([value, label]) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); input.current?.focus() }}>{label}</button>)}
        </div>}
        <Command.List className="command-list">
          {remoteKey && !current && <Command.Loading>KRX 종목 검색 중…</Command.Loading>}
          {usSearchNote(usCurrent) && <p className="heatmap-meta command-note" role="status">{usSearchNote(usCurrent)}</p>}
          {current?.failed && <p className="heatmap-meta command-note" role="status">일부 KRX 종목 검색에 실패했습니다.</p>}
          <Command.Empty className="command-empty">{remoteKey && !current ? 'KRX 종목 검색 중…' : '검색 결과가 없습니다.'}</Command.Empty>
          {groups.map(group => <Command.Group key={group} heading={group}>
            {all.filter(entry => entry.group === group).map(entry => {
              const stock = parseStockPage(pageOfPath(entry.href) ?? '')
              return <Command.Item key={entry.id ?? entry.href} value={entry.id ?? entry.href} keywords={[entry.label, entry.keywords ?? '', entry.detail]} onSelect={() => choose(entry.href)}
                data-stock={stock ? true : undefined}>
                <span className="command-item-label">{entry.label}</span>
                <small>{entry.detail}</small>
                <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
                {/* These act on their own: neither the click nor Enter may also open the stock. */}
                {stock && <span className="command-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                  <WatchStar item={stock} name={entry.label} />
                  <button type="button" className="button button-sm" aria-label={entry.label + ' 모의 매수'} onClick={() => trade(stock, entry.label, 'buy')}>모의 매수</button>
                  <button type="button" className="button button-sm" aria-label={entry.label + ' 모의 매도'} onClick={() => trade(stock, entry.label, 'sell')}>모의 매도</button>
                </span>}
              </Command.Item>
            })}
          </Command.Group>)}
        </Command.List>
      </Command>
    </dialog>
  </>
}
