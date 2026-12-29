// BozorTJ · где лежит программа для компьютера.
//
// EXE собирается в GitHub Actions (.github/workflows/bozortj-windows-release.yml)
// и публикуется в Releases. Ссылка на «последний релиз» постоянная — она не
// меняется от версии к версии, поэтому её можно держать прямо в коде сайта:
//
//   releases/latest/download/BozorTJ-Setup.exe
//
// GitHub сам перенаправляет её на файл из самого свежего релиза. Универсальный
// установщик сам выбирает 64- или 32-битную сборку.

/** Прямая загрузка установщика для Windows (универсальный, x64 + 32 бита). */
export const DESKTOP_SETUP_URL =
  'https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe'

/** Страница релиза: версии, контрольные суммы, история изменений. */
export const DESKTOP_RELEASES_URL = 'https://github.com/parvizbozor/parvizbozor.tj/releases'

/** Отдельный 64-битный установщик — если универсальный не запускается. */
export const DESKTOP_X64_URL =
  'https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-x64.exe'

/** Отдельный 32-битный установщик (старые ноутбуки). */
export const DESKTOP_IA32_URL =
  'https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-ia32.exe'

/** Открыта ли программа для Windows (Electron), а не браузер. */
export function isDesktopApp(): boolean {
  if (typeof window === 'undefined') return false
  const flag = (window as unknown as { bozortj?: { isDesktop?: boolean } }).bozortj
  if (flag?.isDesktop) return true
  // Подстраховка: Electron в userAgent выглядит как «BozorTJ/1.0.0 … Electron/…».
  return typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)
}
