// BozorTJ · переключатель «день / ночь» для панелей продавца и Парвиза.
//
// Тема одна на все программы (src/lib/theme.ts): выбор хранится в
// localStorage `bozortj.theme`, CSS читает `document.documentElement.dataset.theme`.
// Кнопка просто переключает её и показывает, что включится дальше.
import { useTheme } from '../lib/use-theme'

export default function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const dark = theme === 'dark'
  return (
    <button
      className="theme-btn"
      onClick={toggle}
      title={dark ? 'Включить дневной режим' : 'Включить ночной режим'}
      aria-label={dark ? 'Включить дневной режим' : 'Включить ночной режим'}
    >
      <span className="tb-ic" aria-hidden="true">{dark ? '☀️' : '🌙'}</span>
      <span className="tb-text">{dark ? 'День' : 'Ночь'}</span>
    </button>
  )
}
