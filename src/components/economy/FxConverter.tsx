import { useId, useState } from 'react'
import { ArrowLeftRight, Calculator, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { currencies, latestRate, useFxLatest, type Currency } from '../../services/fxRates'
import { Flag } from '../ui/Flag'

const quickAmounts = [100, 1_000, 10_000, 100_000]
const kstToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())
// ECB publishes around 16:00 CET, i.e. after midnight KST, so the latest rate is normally the previous KST day's.
function basisBadge(observationDate: string | null | undefined) {
  if (!observationDate) return 'ECB 고시 기준환율'
  const yesterday = new Date(Date.parse(kstToday() + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
  return `${observationDate === yesterday ? '전일' : observationDate >= kstToday() ? '당일' : '최근'} · ECB 기준일 ${observationDate.slice(5)}`
}

const parseAmount = (text: string) => {
  const value = Number(text.replace(/,/g, ''))
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Converts with the published ECB reference rate (not a dealing rate); refuses when the pair is not published. */
export function FxConverter({ revision }: { revision: number }) {
  const latest = useFxLatest(revision)
  const [amount, setAmount] = useState('1000')
  const [from, setFrom] = useState<Currency>('USD')
  const [to, setTo] = useState<Currency>('KRW')
  const id = useId()
  const value = parseAmount(amount)
  const rate = from === to ? { rate: 1, observationDate: null as string | null } : latestRate(latest?.data, from, to)
  const result = value !== null && rate?.rate != null ? value * rate.rate : null
  const format = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: to === 'KRW' || to === 'JPY' ? 0 : 2 })
  const copy = async (text: string) => {
    try {
      // Clipboard needs a secure context and permission; either can be missing (http, iframe, denied).
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(text)
      toast.success('계산 결과를 복사했습니다.', { id: 'fx-copy' })
    } catch {
      toast.error('클립보드에 복사하지 못했습니다. 결과를 길게 눌러 직접 복사해 주세요.', { id: 'fx-copy', duration: 8000 })
    }
  }
  const select = (label: string, current: Currency, set: (next: Currency) => void) =>
    <label className="field"><span>{label}</span>
      <span className="flag-select"><Flag code={current} size={18} />
        <select value={current} onChange={event => set(event.target.value as Currency)}>
          {currencies.map(code => <option key={code} value={code}>{code}</option>)}
        </select></span>
    </label>
  return <section className="panel fx-converter" aria-labelledby={id}>
    <header className="panel-heading"><h2 id={id}><Calculator size={17} strokeWidth={1.75} aria-hidden="true" /> 환율 계산기</h2>
      {latest !== undefined && from !== to && rate && <span className="badge" title="실시간 환율이 아닌 ECB 고시 기준환율입니다">{basisBadge(rate.observationDate)}</span>}</header>
    <div className="fx-converter-row">
      <label className="field"><span>금액</span>
        <input inputMode="decimal" autoComplete="off" value={amount} onChange={event => setAmount(event.target.value)} aria-invalid={value === null} />
      </label>
      {select('보유 통화', from, setFrom)}
      <button type="button" className="icon-button" aria-label="통화 바꾸기" onClick={() => { setFrom(to); setTo(from) }}>
        <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {select('바꿀 통화', to, setTo)}
    </div>
    <div className="periods fx-quick" role="group" aria-label="빠른 금액 입력">
      {quickAmounts.map(preset => <button key={preset} type="button" aria-pressed={value === preset}
        onClick={() => setAmount(String(preset))}>{preset.toLocaleString('ko-KR')}</button>)}
    </div>
    <p className="fx-converter-result" role="status">
      {value === null ? '금액을 숫자로 입력하세요.'
        : latest === undefined ? '기준환율을 불러오는 중입니다.'
        : result === null ? `${from}/${to} 기준환율 미제공`
        : <><span className="fx-result-line"><Flag code={from} size={16} /> <span className="num">{value.toLocaleString('ko-KR')} {from}</span> = <Flag code={to} size={18} />
          <strong className="num">{format.format(result)} {to}</strong>
          <button type="button" className="icon-button fx-copy" aria-label="계산 결과 복사" title="계산 결과 복사"
            onClick={() => void copy(`${value.toLocaleString('ko-KR')} ${from} = ${format.format(result)} ${to}${rate?.observationDate ? ` (ECB 기준환율 ${rate.observationDate})` : ''}`)}>
            <Copy size={15} strokeWidth={1.75} aria-hidden="true" />
          </button></span>
          <small>실제 환전 시 은행 우대·수수료에 따라 달라집니다.</small></>}
    </p>
  </section>
}
