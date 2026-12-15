/**
 * Home rows from the ranked rises and risks: one row per stock, at most `shown`, with one place kept for a risk even
 * when every stock with a risk also has a rise.
 */
export function pickSignalRows<T>(rising: readonly T[], falling: readonly T[], key: (row: T) => string, shown: number): T[] {
  const reserved = falling[0]
  const used = new Set(reserved === undefined ? [] : [key(reserved)])
  const unique = (rows: readonly T[]) => rows.filter(row => !used.has(key(row)) && used.add(key(row)))
  const rises = unique(rising).slice(0, shown - (reserved === undefined ? 0 : 1))
  const taken = new Set([...rises, ...(reserved === undefined ? [] : [reserved])].map(key))
  const more = falling.slice(1).filter(row => !taken.has(key(row)) && taken.add(key(row)))
  return [...rises, ...(reserved === undefined ? [] : [reserved]), ...more].slice(0, shown)
}
