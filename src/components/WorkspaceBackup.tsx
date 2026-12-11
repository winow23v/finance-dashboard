import { useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { guestPreferences } from '../storage/guestStorage'
import { workspaceKey } from '../storage/useWorkspace'
import { createWorkspace, parseWorkspace } from '../storage/workspaceModel'

/** Settings: file backup of the watchlist groups/notes, which live in this browser (per account) until DB sync exists. */
export function WorkspaceBackup({ userId }: { userId?: string }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const exportFile = () => {
    const workspace = parseWorkspace(guestPreferences.load(workspaceKey(userId))) ?? createWorkspace()
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' })
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'finance-workspace.json' })
    link.click(); URL.revokeObjectURL(link.href)
    setMessage('파일로 내보냈습니다.')
  }
  const importFile = async (file: File | undefined) => {
    if (!file || file.size > 512 * 1024) { setMessage('가져올 수 없는 파일입니다.'); return }
    let parsed: unknown
    try { parsed = JSON.parse(await file.text()) } catch { setMessage('JSON 형식이 아닙니다.'); return }
    const workspace = parseWorkspace(parsed)
    if (!workspace) { setMessage('형식이 맞지 않아 가져오지 않았습니다.'); return }
    if (!window.confirm('현재 그룹·메모를 파일 내용으로 바꿀까요? 관심종목 목록 자체는 바뀌지 않습니다.')) return
    setMessage(guestPreferences.save(workspaceKey(userId), workspace) ? '그룹·메모를 가져왔습니다.' : '이 브라우저에 저장하지 못했습니다.')
  }
  return <section className="panel settings-panel" aria-labelledby="backup-title">
    <div className="panel-heading"><h2 id="backup-title">관심종목 그룹·메모 백업</h2></div>
    <p className="heatmap-meta">그룹과 메모는 이 브라우저에 계정별로 저장됩니다. 다른 기기로 옮기거나 브라우저 데이터를 지우기 전에 파일로 내보내 두세요.</p>
    <div className="member-actions">
      <button type="button" className="button" onClick={exportFile}><Download size={15} aria-hidden="true" /> 내보내기</button>
      <button type="button" className="button" onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true" /> 가져오기</button>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={event => { void importFile(event.target.files?.[0]); event.target.value = '' }} />
    </div>
    {message && <p className="heatmap-meta" role="status">{message}</p>}
  </section>
}
