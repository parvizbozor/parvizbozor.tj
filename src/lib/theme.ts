// BozorTJ · тема оформления.
//
// Одна тема на все три программы (покупатель, продавец, админка):
// выбор хранится в localStorage под ключом `bozortj.theme` («light» / «dark»),
// а если человек ничего не выбирал — берём системную настройку.
//
// CSS читает тему из `document.documentElement.dataset.theme`
// (см. блок `:root[data-theme="dark"]` в src/index.css).
//
// Модуль без зависимостей и без обращений к DOM на этапе импорта — его
// проверяет обычный Node (scripts/test-registration.mjs).

export type Theme = 'light' | 'dark'

export const THEME_KEY = 'bozortj.theme'

type Listener = (theme: Theme) => void

let listeners: Listener[] = []
/** Текущая тема в памяти (если DOM недоступен — например, в тестах). */
let memoryTheme: Theme = 'light'

function hasDom(): boolean {
  return typeof document !== 'undefined' && typeof window !== 'undefined'
}

/** Что сохранено пользователем (null — не выбирал). */
export function storedTheme(): Theme | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(THEME_KEY)
    return raw === 'dark' || raw === 'light' ? raw : null
  } catch {
    return null
  }
}

/** Системная тема: тёмная, если ОС просит тёмную. */
export function systemTheme(): Theme {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
  } catch {
    /* нет matchMedia — считаем светлой */
  }
  return 'light'
}

/** Итоговая тема: выбор пользователя важнее системной. */
export function currentTheme(): Theme {
  return storedTheme() ?? (hasDom() ? systemTheme() : memoryTheme)
}

/** Применяет тему к документу и запоминает выбор. */
export function setTheme(theme: Theme): Theme {
  memoryTheme = theme
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* приватный режим — просто не запоминаем */
  }
  if (hasDom()) {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }
  for (const fn of listeners) fn(theme)
  return theme
}

/**
 * Ставит тему при запуске программы (не записывая выбор пользователя).
 * `systemDefault: false` — тёмная тема включается только если человек выбрал её
 * сам (нужно админке и кабинету продавца, пока они не перерисованы под тёмную).
 */
export function initTheme(options: { systemDefault?: boolean } = {}): Theme {
  const systemDefault = options.systemDefault !== false
  const theme = storedTheme() ?? (systemDefault ? currentTheme() : 'light')
  memoryTheme = theme
  if (hasDom()) {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }
  // Если человек не выбирал вручную — следуем за системой на ходу.
  if (systemDefault && hasDom() && !storedTheme()) {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      const onChange = (e: { matches: boolean }) => {
        if (storedTheme()) return
        const next: Theme = e.matches ? 'dark' : 'light'
        memoryTheme = next
        document.documentElement.dataset.theme = next
        document.documentElement.style.colorScheme = next
        for (const fn of listeners) fn(next)
      }
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange as never)
      else if (typeof mq.addListener === 'function') mq.addListener(onChange as never)
    } catch {
      /* старый браузер — тема останется как есть */
    }
  }
  return theme
}

/** Переключает светлую/тёмную и возвращает новую. */
export function toggleTheme(from?: Theme): Theme {
  const next: Theme = (from ?? currentTheme()) === 'dark' ? 'light' : 'dark'
  return setTheme(next)
}

/** Подписка на смену темы (для React-хука). */
export function subscribeTheme(fn: Listener): () => void {
  listeners.push(fn)
  return () => {
    listeners = listeners.filter((x) => x !== fn)
  }
}
