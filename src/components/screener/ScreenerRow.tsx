import { useContext } from 'react'
import { stockHref } from '../../services/marketListings'
import { confirmText, listingOf, marketName, metricText, rowName, signalById, stateNames, type ScreenRow } from '../../services/screener'
import { WatchContext, WatchStar } from '../watch/WatchStar'

/** One stock row. The star sits outside the link, so adding to the watchlist never leaves the page. */
export function ScreenerRow({ row, extra = 0 }: { row: ScreenRow; extra?: number }) {
  const watch = useContext(WatchContext)
  const listing = listingOf(row, watch?.selected ?? [])
  const name = rowName(row)
  return <li className="screen-row">
    <WatchStar item={listing} name={name} />
    <a href={stockHref(listing)}>
      <span className="screen-avatar" aria-hidden="true">{[...name][0]}</span>
      <span className="screen-name">
        <strong>{name}</strong>
        <small>{marketName[row.m]} · {row.s}</small>
      </span>
      <span className="screen-signal">
        <b>{signalById(row.sig)?.name ?? row.sig}{extra > 0 && <span className="screen-extra"> 외 {extra}개</span>}</b>
        <small><span className="screen-state" data-state={row.st}>{stateNames[row.st]}</span> {confirmText(row)}</small>
      </span>
      <span className="screen-metric num">{metricText(row)}</span>
    </a>
  </li>
}
