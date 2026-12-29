// Гибридный режим (как в kitobkhona): данные один раз загружаются и лежат в
// localStorage, поэтому программа открывается мгновенно и без «белых экранов».
// Показываем кэш сразу, а в фоне тихо проверяем сервер: если что-то изменилось
// (новые товары, категории, магазины, заказы) — обновляем кэш и просим экраны
// перерисоваться событием CACHE_EVENT.
//
// Модуль не зависит от React и DOM на этапе импорта — его можно проверять в Node.

/** Кэш: `{ t: время записи, v: данные }`. */
interface CacheEntry<T> {
  t: number
  v: T
}

const PREFIX = 'bozortj-cache:'

/**
 * Кто сейчас работает: покупатель, магазин или панель Парвиза.
 * Один и тот же ключ у разных программ означает разные данные (магазин видит
 * свои скрытые товары, покупатель — только активные), поэтому кэш разделяем.
 */
let scope = 'public'

/** Задать раздел кэша для текущей программы (вызывается один раз при запуске). */
export function setCacheScope(next: string) {
  scope = next || 'public'
}

/** Текущий раздел кэша. */
export function cacheScope(): string {
  return scope
}
/**
 * Версия формата. Меняем — старый кэш выкидывается, чтобы после обновления
 * программы не показывать устаревшую структуру данных.
 */
const VERSION = 'v4'

/** Событие «кэш обновился в фоне» — экраны по нему перечитывают данные. */
export const CACHE_EVENT = 'bozortj:cache-updated'

const inflight = new Set<string>()

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function fullKey(key: string) {
  return `${PREFIX}${VERSION}:${scope}:${key}`
}

/** Данные из кэша (null — ещё ничего не сохраняли). */
export function readCache<T>(key: string): { value: T; age: number } | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(fullKey(key))
    if (!raw) return null
    const parsed = JSON.parse(raw) as CacheEntry<T>
    if (!parsed || typeof parsed.t !== 'number') return null
    return { value: parsed.v, age: Math.max(0, Date.now() - parsed.t) }
  } catch {
    return null
  }
}

/** Сохранить данные в кэш. Ошибки записи не ломают программу. */
export function writeCache<T>(key: string, value: T): void {
  const store = storage()
  if (!store) return
  try {
    store.setItem(fullKey(key), JSON.stringify({ t: Date.now(), v: value }))
  } catch {
    // переполнение кэша — чистим самое старое и пробуем ещё раз
    try {
      pruneCache()
      store.setItem(fullKey(key), JSON.stringify({ t: Date.now(), v: value }))
    } catch {
      /* нет места — работаем без кэша */
    }
  }
}

function touch(key: string): void {
  const store = storage()
  if (!store) return
  try {
    const raw = store.getItem(fullKey(key))
    if (!raw) return
    const parsed = JSON.parse(raw) as CacheEntry<unknown>
    parsed.t = Date.now()
    store.setItem(fullKey(key), JSON.stringify(parsed))
  } catch {
    /* не критично */
  }
}

/** Удалить записи кэша, в названии которых есть любой из фрагментов. */
export function bustCache(...fragments: string[]): void {
  const store = storage()
  if (!store) return
  try {
    const drop: string[] = []
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (!key || !key.startsWith(PREFIX)) continue
      if (fragments.length === 0 || fragments.some((f) => key.includes(f))) drop.push(key)
    }
    drop.forEach((key) => store.removeItem(key))
  } catch {
    /* ничего */
  }
}

/** Убрать весь кэш приложения (например, при выходе из аккаунта). */
export function clearCache(): void {
  bustCache()
}

/** Удаляем самый старый кэш, если в localStorage кончилось место. */
function pruneCache(): void {
  const store = storage()
  if (!store) return
  const rows: { key: string; t: number }[] = []
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i)
    if (!key || !key.startsWith(PREFIX)) continue
    try {
      const parsed = JSON.parse(store.getItem(key) || '{}') as CacheEntry<unknown>
      rows.push({ key, t: Number(parsed.t) || 0 })
    } catch {
      rows.push({ key, t: 0 })
    }
  }
  rows.sort((a, b) => a.t - b.t)
  rows.slice(0, Math.max(1, Math.ceil(rows.length / 2))).forEach((row) => store.removeItem(row.key))
}

/** Сравниваем данные, чтобы не дёргать интерфейс зря. */
function same(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function emitUpdate() {
  try {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
    window.dispatchEvent(new CustomEvent(CACHE_EVENT))
  } catch {
    /* нет окна — например, тесты в Node */
  }
}

async function revalidate<T>(key: string, fetcher: () => Promise<T>, prev: T): Promise<void> {
  if (inflight.has(key)) return
  inflight.add(key)
  try {
    const next = await fetcher()
    if (same(prev, next)) {
      touch(key)
      return
    }
    writeCache(key, next)
    emitUpdate()
  } catch {
    // сеть пропала — остаёмся на кэше, программа работает
  } finally {
    inflight.delete(key)
  }
}

/**
 * «Показать кэш сейчас — проверить сервер в фоне».
 *  • есть кэш — возвращаем сразу, а если он старше ttl, тихо обновляем;
 *  • нет кэша — ждём сервер (первый запуск) и сохраняем.
 */
export async function swr<T>(key: string, fetcher: () => Promise<T>, ttlMs = 60_000): Promise<T> {
  const hit = readCache<T>(key)
  if (hit) {
    if (hit.age > ttlMs) void revalidate(key, fetcher, hit.value)
    return hit.value
  }
  try {
    const fresh = await fetcher()
    writeCache(key, fresh)
    return fresh
  } catch (error) {
    // Сеть упала — если кэш всё-таки есть, работаем на нём.
    const fallback = readCache<T>(key)
    if (fallback) return fallback.value
    throw error
  }
}

/** Есть ли уже кэш по этому ключу (для мгновенной отрисовки). */
export function hasCache(key: string): boolean {
  return readCache(key) !== null
}

/** Возраст кэша в секундах — показываем «обновлено N сек назад». */
export function cacheAgeSeconds(key: string): number | null {
  const hit = readCache(key)
  return hit ? Math.round(hit.age / 1000) : null
}
