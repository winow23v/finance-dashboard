import { useId, useState } from 'react'
import { ArrowLeftRight, Calculator } from 'lucide-react'
import { currencies, latestRate, useFxLatest, type Currency } from '../../services/fxRates'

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
  const select = (label: string, current: Currency, set: (next: Currency) => void) =>
    <label className="field"><span>{label}</span>
      <select value={current} onChange={event => set(event.target.value as Currency)}>
        {currencies.map(code => <option key={code} value={code}>{code}</option>)}
      </select>
    </label>
  return <section className="panel fx-converter" aria-labelledby={id}>
    <header className="panel-heading"><h2 id={id}><Calculator size={17} strokeWidth={1.75} aria-hidden="true" /> 환율 계산기</h2></header>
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
    <p className="fx-converter-result" role="status">
      {value === null ? '금액을 숫자로 입력하세요.'
        : latest === undefined ? '기준환율을 불러오는 중입니다.'
        : result === null ? `${from}/${to} 기준환율 미제공`
        : <><strong className="num">{format.format(result)} {to}</strong>
          <small>{rate?.observationDate ? `ECB 기준환율 ${rate.observationDate} · ` : ''}실제 환전 시 은행 우대·수수료에 따라 달라집니다.</small></>}
    </p>
  </section>
}
