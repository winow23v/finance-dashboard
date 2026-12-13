import { ArrowLeftRight, ArrowUpRight } from 'lucide-react'
import { latestRate, useFxLatest } from '../../services/fxRates'
import { financialRate } from '../../services/financialNumbers'
import { InfoTip } from '../InfoTip'
import { href } from '../../services/routes'

const pairs = [
  { base: 'USD', quote: 'KRW', label: 'USD/KRW', scale: 1 },
  { base: 'JPY', quote: 'KRW', label: 'JPY/KRW', scale: 100, note: '100엔' },
  { base: 'EUR', quote: 'KRW', label: 'EUR/KRW', scale: 1 },
] as const

/** Three reference rates; the full FX dashboard lives under 경제지표. */
export function FxMini({ revision }: { revision: number }) {
  const latest = useFxLatest(revision)
  const rows = pairs.map(pair => ({ ...pair, rate: latestRate(latest?.data, pair.base, pair.quote) }))
  const date = rows.find(row => row.rate?.observationDate)?.rate?.observationDate
  return <section className="panel side-card" aria-labelledby="fx-mini-title">
    <header className="side-card-head">
      <h2 id="fx-mini-title"><ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />주요 환율</h2>
      <InfoTip label="환율 기준">ECB 기준환율(Frankfurter) 교차 계산값입니다. 실시간 체결 환율이 아닙니다.</InfoTip>
    </header>
    <p className="basis-line">{date ? <>ECB 기준일 <time dateTime={date}>{date}</time> · 실시간 아님</> : latest === undefined ? '기준일 확인 중' : '기준일 미확인'}</p>
    <ul className="side-rows">
      {rows.map(row => <li key={row.label}>
        <a href={href(`economy/fx/${row.base}/${row.quote}`)}>
          <span>{row.label}{'note' in row && <small>{row.note}</small>}</span>
          <strong className="num">{row.rate?.rate != null ? financialRate(row.rate.rate * row.scale, row.quote) : latest ? '—' : '…'}</strong>
        </a>
      </li>)}
    </ul>
    <a className="text-link side-card-more" href={href('economy')}>환율 전체<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
  </section>
}
