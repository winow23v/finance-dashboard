import { useState } from 'react'
import { favoriteKey } from '../services/watchlist'
import type { MarketSymbol } from '../types/marketSymbol'
import { useWorkspace } from '../storage/useWorkspace'
import { groupsOf, setNote } from '../storage/workspaceModel'
import { useConfirm } from './ui/ConfirmDialog'
import { href } from '../services/routes'

// The private note and personal groups on the stock detail page. Same browser store as the watchlist workspace;
// kept apart from company data, so no company refresh can change it.
export function StockNotes({ listing, userId }: { listing: MarketSymbol; userId?: string }) {
  const key = favoriteKey(listing)
  const { workspace, update } = useWorkspace(userId, [], false)
  const note = workspace.notes[key]
  const [draft, setDraft] = useState<string>()
  const [confirm, confirmDialog] = useConfirm()
  const groups = groupsOf(workspace, key).map(id => workspace.groups.find(group => group.id === id)?.name).filter(Boolean)
  return <details className="technical-detail-group stock-notes" open={!!note}>
    <summary>개인 메모 · 관심 그룹 {note && <small>메모 있음</small>}</summary>
    <p className="heatmap-meta">관심 그룹(개인 분류): {groups.length ? groups.join(', ') : '없음'} · <a href={href('watchlist')}>관심종목에서 편집</a></p>
    <textarea rows={3} maxLength={2000} aria-label="개인 메모" value={draft ?? note?.text ?? ''} onChange={event => setDraft(event.target.value)} />
    <div className="ws-note-actions">
      <button type="button" className="button" disabled={draft === undefined || draft === (note?.text ?? '')}
        onClick={() => { update((current, now) => setNote(current, key, draft ?? '', now)); setDraft(undefined) }}>저장</button>
      {note && <button type="button" className="button" onClick={async () => { if (await confirm('메모를 삭제할까요?', { title: '메모 삭제', confirmLabel: '삭제', danger: true })) { update((current, now) => setNote(current, key, '', now)); setDraft(undefined) } }}>삭제</button>}
      <small>{note ? '수정 ' + new Date(note.updatedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '이 브라우저에 저장됩니다'}</small>
    </div>
    {confirmDialog}
  </details>
}
