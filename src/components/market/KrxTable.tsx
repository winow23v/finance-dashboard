import { useMemo, useState } from 'react'
import { createColumnHelper, createSortedRowModel, rowSortingFeature, sortFn_text, tableFeatures, useTable } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, Star } from 'lucide-react'
import { financialNumber } from '../../services/financialNumbers'
import { formatWon } from '../../services/formatWon'
import { stockHref } from '../../services/marketListings'
import type { KrxOverview, KrxMarketRow } from '../../types/finance'
import { marketSymbolKey, type MarketSymbol } from '../../types/marketSymbol'
import { cn } from '../../lib/cn'
import { Chip } from '../ui/Chip'

const filters = [
  { id: 'all', label: '전체' }, { id: 'KOSPI', label: 'KOSPI' }, { id: 'KOSDAQ', label: 'KOSDAQ' },
  { id: 'up', label: '상승' }, { id: 'down', label: '하락' }, { id: 'saved', label: '관심' },
] as const
type Filter = typeof filters[number]['id']
const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel(), sortFns: { text: sortFn_text } })
const column = createColumnHelper<typeof features, KrxMarketRow>()
const tone = (value: number | null) => value === null || value === 0 ? 'flat' : value > 0 ? 'up' : 'down'

/** Sortable table of the KRX market-cap leaders already loaded for the heatmap (no extra request). */
export function KrxTable({ data, selected, onToggle, blocked }: {
  data?: KrxOverview | null; selected: MarketSymbol[]; onToggle: (listing: MarketSymbol) => void; blocked?: boolean
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const saved = useMemo(() => new Set(selected.map(marketSymbolKey)), [selected])
  const listing = (row: KrxMarketRow) => ({ market: 'KR', exchange: 'XKRX', symbol: row.symbol }) as const
  const rows = useMemo(() => (data?.tiles ?? []).filter(row =>
    filter === 'all' ? true : filter === 'KOSPI' || filter === 'KOSDAQ' ? row.market === filter
      : filter === 'up' ? (row.changePercent ?? 0) > 0 : filter === 'down' ? (row.changePercent ?? 0) < 0
      : saved.has(marketSymbolKey(listing(row)))), [data, filter, saved])
  const columns = useMemo(() => column.columns([
    column.accessor('name', { header: '종목', sortFn: 'text', cell: info => <a className="table-stock" href={stockHref(listing(info.row.original))}>
      <b>{info.getValue()}</b><small>{info.row.original.symbol} · {info.row.original.market}</small></a> }),
    column.accessor('price', { header: '종가', cell: info => financialNumber(info.getValue(), 0) + '원' }),
    column.accessor(row => row.changePercent ?? undefined, { id: 'changePercent', header: '등락률', sortUndefined: 'last', cell: info => {
      const value = info.getValue()
      return value === undefined ? '—' : <span className="change-text" data-tone={tone(value)}>{value > 0 ? '+' : ''}{value.toFixed(2)}%</span>
    } }),
    column.accessor(row => row.turnover ?? undefined, { id: 'turnover', header: '거래대금', sortUndefined: 'last', cell: info => info.getValue() == null ? '미제공' : formatWon(info.getValue()!) }),
    column.accessor(row => row.marketCap ?? undefined, { id: 'marketCap', header: '시가총액', sortUndefined: 'last', cell: info => info.getValue() == null ? '미제공' : formatWon(info.getValue()!) }),
    column.display({ id: 'saved', header: () => <span className="sr-only">관심종목</span>, cell: info => {
      const item = listing(info.row.original); const on = saved.has(marketSymbolKey(item))
      return <button type="button" className="favorite-button" disabled={blocked} aria-pressed={on} aria-label={info.row.original.name + ' 관심종목'}
        onClick={() => onToggle(item)}><Star size={18} strokeWidth={1.75} fill={on ? 'currentColor' : 'none'} aria-hidden="true" /></button>
    } }),
  ]), [blocked, onToggle, saved])
  const table = useTable({ features, columns, data: rows })

  if (data === undefined) return <p className="state" role="status">종목 목록을 불러오는 중입니다.</p>
  if (!data?.tiles.length) return <p className="state" role="status">표시할 종목 목록 없음</p>
  return <section className="panel krx-table" aria-label="국내 종목 테이블">
    <div className="chip-row" role="group" aria-label="종목 필터">
      {filters.map(item => <Chip key={item.id} pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</Chip>)}
      <small className="chip-row-note">{data.tradingDate} 종가 · 시가총액 상위 {data.tiles.length}종목</small>
    </div>
    <div className="table-scroll" role="region" aria-label="국내 종목 테이블" tabIndex={0}>
      <table className="data-grid">
        <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header => {
          const sorted = header.column.getIsSorted()
          return <th key={header.id} scope="col" aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
            className={cn(header.column.id !== 'name' && 'num-col')}>
            {header.column.getCanSort() ? <button type="button" className="sort-button" onClick={header.column.getToggleSortingHandler()}>
              <table.FlexRender header={header} />
              {sorted === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : sorted === 'desc' ? <ArrowDown size={12} aria-hidden="true" />
                : <ArrowUpDown size={12} aria-hidden="true" className="sort-idle" />}
            </button> : <table.FlexRender header={header} />}
          </th>
        })}</tr>)}</thead>
        <tbody>{table.getRowModel().rows.map(row => <tr key={row.id}>{row.getAllCells().map(cell =>
          <td key={cell.id} className={cn(cell.column.id !== 'name' && 'num-col')}><table.FlexRender cell={cell} /></td>)}</tr>)}
        </tbody>
      </table>
      {!rows.length && <p className="state" role="status">조건에 맞는 종목 없음</p>}
    </div>
  </section>
}
