// BozorTJ · одна программа — две роли.
//
// В Google Play мы публикуем ОДНО приложение, а не два: при первом запуске
// человек выбирает «Я покупатель» или «Я продавец», выбор запоминается и
// дальше приложение открывает нужную часть сразу. Переключить роль можно в
// любой момент — из настроек покупателя (в панель магазина) или из настроек
// магазина (обратно в магазин покупателя).
//
// Модуль без зависимостей и без обращений к DOM на этапе импорта — его
// проверяет обычный Node (scripts/test-registration.mjs).

export type AppRole = 'buyer' | 'seller'

/** Где хранится выбранная роль. */
export const ROLE_KEY = 'bozortj.role'

/** Страница программы для роли. */
export function pageForRole(role: AppRole): string {
  return role === 'seller' ? './seller.html' : './shop.html'
}

/** Что человек выбрал в прошлый раз (null — ещё не выбирал). */
export function storedRole(): AppRole | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(ROLE_KEY)
    return raw === 'seller' || raw === 'buyer' ? raw : null
  } catch {
    return null
  }
}

/** Запомнить выбор. */
export function saveRole(role: AppRole) {
  try {
    localStorage.setItem(ROLE_KEY, role)
  } catch {
    /* приватный режим — не страшно */
  }
}

/** Забыть выбор (кнопка «Сменить программу»). */
export function clearRole() {
  try {
    localStorage.removeItem(ROLE_KEY)
  } catch {
    /* ничего */
  }
}

/** Запомнить роль и открыть её программу. */
export function goToRole(role: AppRole): string {
  saveRole(role)
  const page = pageForRole(role)
  if (typeof window !== 'undefined' && window.location) {
    window.location.href = page
  }
  return page
}

/** Человеческое название роли. */
export function roleTitle(role: AppRole): string {
  return role === 'seller' ? 'Продавец' : 'Покупатель'
}
