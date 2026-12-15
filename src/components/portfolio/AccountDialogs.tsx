import { useRef, useState } from 'react'
import { portfolioMessage, topupAmounts } from '../../services/portfolioApi'
import { formatMoney } from '../../services/money'

const won = (value: number) => formatMoney(value, 'KRW')

/** Choose, confirm, then wait for the server: nothing is shown as added before it answers. */
export function TopupForm({ onTopup, onCancel }: { onTopup: (requestId: string, amount: number) => Promise<void>; onCancel: () => void }) {
  const [amount, setAmount] = useState<number>()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  // One id per chosen amount: a retry after a lost answer cannot add the money twice.
  const request = useRef<{ amount: number; id: string }>(undefined)
  const busy = useRef(false)
  const confirm = () => {
    if (amount === undefined || busy.current) return
    busy.current = true
    if (request.current?.amount !== amount) request.current = { amount, id: crypto.randomUUID() }
    setSaving(true)
    setMessage('')
    onTopup(request.current.id, amount).catch(error => { busy.current = false; setSaving(false); setMessage(portfolioMessage(error)) })
  }
  return <div className="account-dialog">
    <p>모의 투자에만 쓰는 가상 자금입니다. 실제 결제나 입금은 발생하지 않습니다.</p>
    <div className="topup-amounts" role="group" aria-label="충전 금액">
      {topupAmounts.map(value => <button key={value} type="button" className="button num" aria-pressed={amount === value} disabled={saving}
        onClick={() => { setAmount(value); setMessage('') }}>{won(value)}</button>)}
    </div>
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={onCancel}>취소</button>
      <button type="button" className="button button-primary" disabled={amount === undefined || saving} onClick={confirm}>
        {saving ? '처리 중…' : amount === undefined ? '금액 선택' : won(amount) + ' 충전'}</button>
    </div>
  </div>
}

/** A destructive step: what goes away, an explicit button, and the server's answer before the sheet closes. */
export function ConfirmForm({ children, action, acknowledge, onConfirm, onCancel, messageOf = portfolioMessage }: {
  children: React.ReactNode; action: string; acknowledge?: string; onConfirm: () => Promise<void>; onCancel: () => void; messageOf?: (error: unknown) => string
}) {
  const [agreed, setAgreed] = useState(!acknowledge)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const busy = useRef(false)
  const confirm = () => {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setMessage('')
    onConfirm().catch(error => { busy.current = false; setSaving(false); setMessage(messageOf(error)) })
  }
  return <div className="account-dialog">
    {children}
    {acknowledge && <label className="acknowledge"><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} /> {acknowledge}</label>}
    <div className="sheet-footer">
      {message && <p role="alert" className="data-message" data-state="error">{message}</p>}
      <button type="button" className="button" onClick={onCancel}>취소</button>
      <button type="button" className="button button-primary" disabled={!agreed || saving} onClick={confirm}>{saving ? '처리 중…' : action}</button>
    </div>
  </div>
}
