import { useCallback, useState } from 'react'
import { Dialog } from '../Dialog'

type Options = { title?: string; confirmLabel?: string; danger?: boolean }
type Request = Required<Options> & { message: string; resolve: (ok: boolean) => void }

/**
 * Replaces window.confirm: the shared Dialog (centered on desktop, bottom sheet on phones).
 * `confirm(message)` resolves true only when the confirm button is pressed; ESC, backdrop, X and 취소 resolve false.
 */
export function useConfirm() {
  const [request, setRequest] = useState<Request>()
  const confirm = useCallback((message: string, { title = '확인', confirmLabel = '확인', danger = false }: Options = {}) =>
    new Promise<boolean>(resolve => setRequest({ message, title, confirmLabel, danger, resolve })), [])
  const settle = (ok: boolean) => {
    request?.resolve(ok)
    setRequest(undefined)
  }
  const element = request ? <Dialog title={request.title} onClose={() => settle(false)} compact>
    <p className="confirm-message">{request.message}</p>
    <div className="confirm-actions">
      <button type="button" className="button" onClick={() => settle(false)}>취소</button>
      <button type="button" className={'button ' + (request.danger ? 'button-danger' : 'button-primary')} onClick={() => settle(true)} autoFocus>
        {request.confirmLabel}
      </button>
    </div>
  </Dialog> : null
  return [confirm, element] as const
}
