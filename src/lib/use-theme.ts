// BozorTJ · React-хук темы (отдельно от lib/theme.ts, чтобы чистые функции
// можно было проверять обычным Node без React).
import { useEffect, useState } from 'react'
import { currentTheme, subscribeTheme, toggleTheme, type Theme } from './theme'

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setThemeState] = useState<Theme>(() => currentTheme())

  useEffect(() => subscribeTheme(setThemeState), [])

  return {
    theme,
    toggle: () => {
      const next = toggleTheme(theme)
      setThemeState(next)
    },
  }
}
