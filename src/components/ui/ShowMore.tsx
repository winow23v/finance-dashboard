import { useState, type ReactNode } from 'react'

export const listPreview = 6

/** A long list opens with its first rows; the button shows all of them and folds them again. Nothing is dropped. */
export function ShowMore<T>({ items, children }: { items: readonly T[]; children: (shown: readonly T[]) => ReactNode }) {
  const [all, setAll] = useState(false)
  const rest = items.length - listPreview
  return <>
    {children(all ? items : items.slice(0, listPreview))}
    {rest > 0 && <button type="button" className="button button-sm show-more" aria-expanded={all} onClick={() => setAll(value => !value)}>
      {all ? '접기' : `더 보기 (${rest}개)`}</button>}
  </>
}
