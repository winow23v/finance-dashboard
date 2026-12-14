import { useRef } from 'react'
import { toast } from 'sonner'
import { Download, Upload } from 'lucide-react'
import { guestPreferences } from '../storage/guestStorage'
import { workspaceKey } from '../storage/useWorkspace'
import { useConfirm } from './ui/ConfirmDialog'
import { createWorkspace, parseWorkspace } from '../storage/workspaceModel'

/** Settings: file backup of the watchlist groups/notes, which live in this browser (per account) until DB sync exists. */
export function WorkspaceBackup({ userId }: { userId?: string }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [confirm, confirmDialog] = useConfirm()
  const exportFile = () => {
    const workspace = parseWorkspace(guestPreferences.load(workspaceKey(userId))) ?? createWorkspace()
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' })
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'finance-workspace.json' })
    link.click(); URL.revokeObjectURL(link.href)
    toast.success('메모를 파일로 내보냈습니다.')
  }
  const importFile = async (file: File | undefined) => {
    if (!file || file.size > 512 * 1024) { toast.error('가져올 수 없는 파일입니다.', { duration: 8000 }); return }
    let parsed: unknown
    try { parsed = JSON.parse(await file.text()) } catch { toast.error('JSON 형식이 아닙니다.', { duration: 8000 }); return }
    const workspace = parseWorkspace(parsed)
    if (!workspace) { toast.error('형식이 맞지 않아 가져오지 않았습니다.', { duration: 8000 }); return }
    if (!await confirm('현재 메모(저장된 그룹 포함)를 파일 내용으로 바꿀까요? 관심종목 목록 자체는 바뀌지 않습니다.', { title: '메모 가져오기', confirmLabel: '바꾸기' })) return
    if (guestPreferences.save(workspaceKey(userId), workspace)) toast.success('메모를 가져왔습니다.')
    else toast.error('이 브라우저에 저장하지 못했습니다.', { duration: 8000 })
  }
  return <section className="panel settings-panel settings-backup" aria-labelledby="backup-title">
    <div className="panel-heading"><h2 id="backup-title">데이터 저장 위치 · 백업</h2></div>
    <dl className="storage-places">
      <div><dt>관심종목 목록</dt><dd>로그인한 계정 (Supabase 서버 DB) · 다른 기기에서도 같은 목록</dd></div>
      <div><dt>관심종목 메모(이전에 저장한 그룹 포함)</dt><dd>이 브라우저 (계정별) · 서버에 저장되지 않음</dd></div>
      <div><dt>포트폴리오 · 모의 계좌</dt><dd>이 브라우저 (계정별) · 서버에 저장되지 않음</dd></div>
      <div><dt>화면 설정 · 로그인 세션</dt><dd>이 브라우저</dd></div>
    </dl>
    <p className="heatmap-meta">브라우저 데이터를 지우거나 다른 기기로 옮기면 메모는 사라집니다. 아래에서 파일로 내보내 두세요.</p>
    <div className="member-actions">
      <button type="button" className="button" onClick={exportFile}><Download size={15} aria-hidden="true" /> 내보내기</button>
      <button type="button" className="button" onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true" /> 가져오기</button>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={event => { void importFile(event.target.files?.[0]); event.target.value = '' }} />
    </div>
    {confirmDialog}
  </section>
}
