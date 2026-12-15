// Portfolio records kept in the browser before the database ledger (v3.19). They are not imported: once the accounts have
// been read from the database, exactly these keys are removed. Guest keys and the signed-in member's own keys only.
const bases = ['finance.portfolio', 'finance.portfolio.paper', 'finance.portfolio.paper.seed',
  'finance.portfolio.tradefx.real', 'finance.portfolio.tradefx.paper',
  'finance.portfolio.snapshots.real', 'finance.portfolio.snapshots.paper']

export const legacyPortfolioKeys = (userId: string) => bases.flatMap(base => [base, base + '.' + userId])

/** Safe to repeat: nothing written since v3.19 uses these names. */
export function removeLegacyPortfolioKeys(userId: string, storage?: Pick<Storage, 'removeItem'>) {
  try {
    const target = storage ?? window.localStorage
    for (const key of legacyPortfolioKeys(userId)) target.removeItem(key)
  } catch { /* A browser that refuses storage access has nothing to clean. */ }
}
