import { Command } from 'cmdk'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { krxSearchScopes, type KrxSearchEntry, type KrxSearchScope } from '../services/krxSearch'
import { navigate, pageOfPath } from '../services/routes'
import { track } from '../services/analytics'

export type PaletteEntry = { label: string; detail: string; href: string; keywords?: string; group: string }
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
  const known = new Set(entries.map(entry => entry.href))
  const current = remote?.key === remoteKey ? remote : undefined
  // Server results already matched the query; the query is added to their keywords so the local ranking keeps them.
  const listings = (current?.entries ?? []).filter(entry => !known.has(entry.href)).map(entry => ({ ...entry, keywords: entry.keywords + ' ' + term }))
  const all = [...entries, ...listings]
  const groups = [...new Set(all.map(entry => entry.group))]
  const open = () => {
    const element = dialog.current
    if (!element || element.open || document.querySelector('dialog:modal')) return
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setRemote(undefined)
    element.showModal()
    document.documentElement.classList.add('sheet-open')
    input.current?.focus()
  }
  const choose = (href: string) => {
    dialog.current?.close()
    if (pageOfPath(href)?.startsWith('stock/')) track('stock_search', { feature_name: 'command_palette' })
    if (location.pathname === href) window.scrollTo(0, 0)
    else navigate(href)
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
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
    <button type="button" className="command-trigger" aria-label="통합 검색" title="통합 검색 (⌘K / Ctrl+K)" aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K" onClick={open}>
      <Search size={16} strokeWidth={1.75} aria-hidden="true" />
      <span className="command-trigger-label">검색</span><kbd>⌘K</kbd>
    </button>
    <dialog className="command-dialog" ref={dialog} aria-label="통합 검색"
      onClose={() => {
        document.documentElement.classList.remove('sheet-open')
        previousFocus.current?.focus({ preventScroll: true })
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <Command label="통합 검색" filter={rank} loop>
        <div className="command-field">
          <Search size={18} strokeWidth={1.75} aria-hidden="true" />
          <Command.Input ref={input} value={query} onValueChange={setQuery} placeholder="종목·지수·환율·메뉴 검색" aria-label="종목, 지수, 환율 또는 메뉴 검색" />
          <button type="button" className="icon-button" aria-label="검색 닫기" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        {searchListings && <div className="periods command-scopes" role="group" aria-label="KRX 종목 검색 범위">
          {krxSearchScopes.map(([value, label]) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); input.current?.focus() }}>{label}</button>)}
        </div>}
        <Command.List className="command-list">
          {remoteKey && !current && <Command.Loading>KRX 종목 검색 중…</Command.Loading>}
          {current?.failed && <p className="heatmap-meta command-note" role="status">일부 KRX 종목 검색에 실패했습니다.</p>}
          <Command.Empty className="command-empty">{remoteKey && !current ? 'KRX 종목 검색 중…' : '검색 결과가 없습니다.'}</Command.Empty>
          {groups.map(group => <Command.Group key={group} heading={group}>
            {all.filter(entry => entry.group === group).map(entry =>
              <Command.Item key={entry.href} value={entry.href} keywords={[entry.label, entry.keywords ?? '', entry.detail]} onSelect={() => choose(entry.href)}>
                <span className="command-item-label">{entry.label}</span>
                <small>{entry.detail}</small>
                <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </Command.Item>)}
          </Command.Group>)}
        </Command.List>
      </Command>
    </dialog>
  </>
}
