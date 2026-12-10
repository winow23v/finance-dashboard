import { useSyncExternalStore } from 'react'
import type { SettingsState, ThemePreference } from '../storage/guestStorage'

const darkQuery = '(prefers-color-scheme: dark)'
export type ResolvedTheme = 'dark' | 'light'

const systemTheme = (): ResolvedTheme => window.matchMedia?.(darkQuery).matches === false ? 'light' : 'dark'
export const resolveTheme = (preference: ThemePreference): ResolvedTheme =>
  preference === 'system' ? systemTheme() : preference

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(darkQuery)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

/** The applied theme, following live OS changes while the preference is "system". */
export function useResolvedTheme(preference: ThemePreference): ResolvedTheme {
  const system = useSyncExternalStore(subscribe, systemTheme, () => 'dark' as const)
  return preference === 'system' ? system : preference
}

/** Writes the applied (never "system") theme and display preferences on <html>. */
export function applyDocumentPreferences(settings: Pick<SettingsState, 'theme' | 'fontSize'> & Partial<Pick<SettingsState, 'colors'>>,
  resolved: ResolvedTheme = resolveTheme(settings.theme)) {
  const root = document.documentElement
  root.dataset.theme = resolved
  root.dataset.themePreference = settings.theme
  root.dataset.fontSize = settings.fontSize
  if (settings.colors) root.dataset.colors = settings.colors
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0a0c10' : '#f6f7f9')
}

export const themeCycle: Record<ThemePreference, ThemePreference> = { system: 'dark', dark: 'light', light: 'system' }
export const themeLabels: Record<ThemePreference, string> = { system: '시스템 설정', dark: '다크', light: '라이트' }
