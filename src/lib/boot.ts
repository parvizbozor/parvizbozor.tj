/**
 * Стартовая заставка из .html (логотип + «Загружаем программу…»).
 * Как только React нарисовал первый экран, заставка плавно убирается —
 * поэтому при запуске нет пустого белого/тёмного экрана.
 */
export function hideBoot(delay = 60) {
  if (typeof window === 'undefined') return
  const remove = () => {
    const el = document.getElementById('boot')
    if (!el) return
    el.style.transition = 'opacity .3s ease'
    el.style.opacity = '0'
    window.setTimeout(() => el.remove(), 320)
  }
  window.requestAnimationFrame(() => window.setTimeout(remove, delay))
}
