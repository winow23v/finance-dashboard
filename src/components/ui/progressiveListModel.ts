export const listPreviewSize = 6

export function listPreview<T>(rows: readonly T[], expanded: boolean) {
  const remaining = Math.max(0, rows.length - listPreviewSize)
  const open = expanded && remaining > 0
  return { remaining, open, visible: open ? rows : rows.slice(0, listPreviewSize) }
}
