// Кэш программы: второй запуск открывается мгновенно и работает без сети.
const CACHE = 'bozortj-v3'
const CATALOG = 'bozortj-catalog-v1'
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
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== CATALOG).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  // База: кэшируем только «медленный» каталог (stale-while-revalidate —
  // показываем из кэша мгновенно, фоном обновляем). Заказы, уведомления и чеки
  // НИКОГДА не кэшируются — они должны быть свежими.
  if (url.hostname.endsWith('supabase.co')) {
    const path = url.pathname + url.search
    const catalogish = /\/rpc\/(get_products|get_store_products|get_catalog)$/.test(url.pathname) ||
      /\/rest\/v1\/(stores|categories|zones|promos|subscription_plans|payment_cards)(\?|$)/.test(url.pathname)
    if (catalogish && req.method === 'GET') {
      event.respondWith(
        caches.open(CATALOG).then(async (cache) => {
          const hit = await cache.match(req)
          const fresh = fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone()).catch(() => undefined)
            return res
          }).catch(() => null)
          if (hit) { event.waitUntil(fresh); return hit }
          const res = await fresh
          return res || new Response('[]', { headers: { 'Content-Type': 'application/json' } })
        }),
      )
    }
    return
  }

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
