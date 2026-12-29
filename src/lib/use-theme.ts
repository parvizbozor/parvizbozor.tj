// BozorTJ · React-хук темы (отдельно от lib/theme.ts, чтобы чистые функции
// можно было проверять обычным Node без React).
import { useEffect, useState } from 'react'
import { currentTheme, subscribeTheme, toggleTheme, type Theme } from './theme'

/**
 * Тема, которая уже стоит на странице (`<html data-theme>`).
 * Важнее системной: initTheme() мог поставить «светлую» по умолчанию,
 * и кнопка должна показывать именно её, а не гипотезу о системе.
 */
function domTheme(): Theme | null {
  if (typeof document === 'undefined') return null
  const t = document.documentElement?.dataset?.theme
  return t === 'dark' || t === 'light' ? t : null
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setThemeState] = useState<Theme>(() => domTheme() ?? currentTheme())

  useEffect(() => subscribeTheme(setThemeState), [])

  return {
    theme,
    toggle: () => {
      const next = toggleTheme(theme)
      setThemeState(next)
    },
  }
}
