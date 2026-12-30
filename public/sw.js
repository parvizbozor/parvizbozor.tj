// Кэш программы: второй запуск открывается мгновенно и работает без сети.
const CACHE = 'bozortj-v2'
const CORE = ['./', './index.html', './shop.html', './seller.html', './parviz.html', './privacy.html', './terms.html']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(CORE).catch(() => undefined))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  // Данные из базы не кэшируем: они должны быть свежими.
  if (url.hostname.endsWith('supabase.co')) return

  // Картинки и шрифты — сначала кэш.
  if (req.destination === 'image' || req.destination === 'font') {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copy = res.clone()
        caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => undefined)
        return res
      }).catch(() => hit)),
    )
    return
  }

  // Скрипты и стили: сначала сеть, при обрыве — кэш.
  if (['script', 'style', 'document'].includes(req.destination)) {
    // cache: 'reload' — новая сборка программы приходит сразу, без ожидания
    // старого ответа из кэша браузера (иначе покупатель видит старую версию).
    event.respondWith(
      fetch(req, { cache: 'reload' })
        .then((res) => {
          const copy = res.clone()
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => undefined)
          return res
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html'))),
    )
  }
})
