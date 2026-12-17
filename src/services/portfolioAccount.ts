import type { AccountKind } from './portfolioApi'

// Which account tab a member used last, in this browser. Only the tab's name is stored: ledgers and balances stay in the database.
const keyOf = (userId: string) => 'finance.portfolio.account.' + userId

export function rememberedAccount(userId: string): AccountKind | undefined {
  try {
    const value = localStorage.getItem(keyOf(userId))
    return value === 'real' || value === 'paper' ? value : undefined
  } catch { return undefined }
}
export function rememberAccount(userId: string, account: AccountKind) {
  try { localStorage.setItem(keyOf(userId), account) } catch { /* private mode: the default applies next time */ }
}
/** For a member who has never chosen a tab: the practice account until there is a real trade to show. */
export const firstAccount = (realTrades: number): AccountKind => realTrades > 0 ? 'real' : 'paper'
