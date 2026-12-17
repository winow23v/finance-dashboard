import { TossTechnical } from './TossTechnical'
import { ArrowLeft, Plus, RefreshCw, Star } from 'lucide-react'
import { queueTrade } from '../storage/usePortfolio'
import { registeredObservation } from '../services/watchlistMetadata'
import { cachedName, ownerName, publicName, useSymbolNames } from '../services/symbolNames'
import { useOwnerUsNames } from '../services/usOwnerData'
import type { MarketSymbol } from '../types/marketSymbol'
import { UsAnalysis } from './UsAnalysis'
import { KrxAnalysis } from './KrxAnalysis'
import { StockFundamentals } from './StockFundamentals'
import type { FundamentalAccess } from '../services/fundamentals'
import { StockNotes } from './StockNotes'
import { href } from '../services/routes'

export function StockDetail({ listing, saved, onToggle, liveQuote, usQuote, favoriteDisabled, revision, onRefresh, refreshDisabled, refreshing, refreshLabel, onRefreshResult, fundamentalAccess = 'guest', userId }: {
  listing: MarketSymbol; saved: boolean; onToggle: () => void; liveQuote?: boolean; usQuote?: boolean; favoriteDisabled?: boolean
  revision: number; onRefresh: () => void; refreshDisabled: boolean; refreshing: boolean; refreshLabel: string; onRefreshResult: (key: string, failed: boolean) => void
  fundamentalAccess?: FundamentalAccess; userId?: string
}) {
  const { name, segment, currency } = registeredObservation(listing)
  const market = listing.market === 'KR' ? '국내시장' : '해외시장'
  // Registered list first, then the shared KRX/DART name cache (ETF/ETN included); the code only as a last resort.
  useSymbolNames()
  useOwnerUsNames([listing])
  const label = ownerName(listing) ?? name ?? cachedName(listing) ?? listing.symbol
  const meta = [listing.symbol === label ? null : listing.symbol, listing.market === 'US' ? '미국시장' : '국내시장',
    segment ?? (listing.exchange === 'US' ? '개별 거래소 미확인' : listing.exchange), currency ?? (usQuote ? 'USD' : null)]
    .filter(Boolean).join(' · ')
  const back = <a className="icon-button back-link" href={href(listing.market === 'KR' ? 'domestic' : 'global')} aria-label={market + '으로 돌아가기'} title={market + '으로 돌아가기'}><ArrowLeft size={18} aria-hidden="true" /></a>
  const actions = <div className="stock-toolbar" role="group" aria-label="종목 작업">
    <button type="button" className="button stock-favorite" aria-pressed={saved} disabled={favoriteDisabled} onClick={onToggle}>
      <Star size={16} aria-hidden="true" fill={saved ? 'currentColor' : 'none'} /> {saved ? '관심 해제' : '관심 추가'}
    </button>
    <a className="button button-primary" href={href('portfolio')} onClick={() => queueTrade({ market: listing.market, exchange: listing.exchange, symbol: listing.symbol,
      name: name ?? publicName(listing) ?? listing.symbol, currency: listing.market === 'KR' ? 'KRW' : 'USD' })}><Plus size={16} aria-hidden="true" /> 거래 기록</a>
    {(liveQuote || usQuote) && <button type="button" className="button" onClick={onRefresh} disabled={refreshDisabled} aria-label={refreshLabel} title={refreshLabel}>
      <RefreshCw className={refreshing ? "refresh-spin" : undefined} size={16} aria-hidden="true" /> 새로고침
    </button>}
  </div>
  const notes = <StockNotes key={'notes' + listing.market + listing.symbol} listing={listing} userId={userId} />
  // Owner-only Toss panels are not rendered (and make no request) for other accounts; the server checks the role as well.
  const owner = fundamentalAccess === 'admin'
  const fundamentals = <StockFundamentals key={listing.market + listing.symbol} symbol={listing.symbol} market={listing.market} access={fundamentalAccess} revision={revision} />
  // Only when the name is not watched yet and there is no data to show for it (KRX collects every listing either way).
  const invite = saved ? undefined : <p className="detail-invite">관심종목에 추가해 두면 자료가 수집된 뒤 목록에서 바로 확인할 수 있습니다.
    <button type="button" className="button button-primary" disabled={favoriteDisabled} onClick={onToggle}>관심 추가</button></p>
  if (liveQuote) return <>{back}<KrxAnalysis key={listing.symbol} symbol={listing.symbol} actions={actions} refresh={revision} onRefreshResult={onRefreshResult} evidence={fundamentals}
    notes={notes} invite={invite} owner={owner} chartExtra={owner ? <TossTechnical key={'tt' + listing.symbol} symbol={listing.symbol} /> : undefined} /></>
  if (usQuote) return <>{back}<UsAnalysis key={listing.symbol} symbol={listing.symbol} stock={{ name: label, meta, actions }} refresh={revision} onRefreshResult={onRefreshResult} evidence={fundamentals}
    notes={notes} owner={owner} watch={{ saved, add: onToggle, disabled: favoriteDisabled }} /></>
  return <>{back}<section className="panel stock-detail terminal-detail" aria-label="종목 정보">
    <header className="stock-identity"><h1>{label}</h1><small>{meta}</small>{actions}</header>
    <p className="state" role="status">실제 일봉 데이터가 연결되면 기술적 분석을 표시합니다.</p>
  </section></>
}
