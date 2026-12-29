// Регистрируем кэш программы (service worker), чтобы приложение открывалось
// мгновенно и работало при слабой связи. В WebView/APK тоже работает.
export function registerServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined)
  })
}
