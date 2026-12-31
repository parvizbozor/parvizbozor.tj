// Самостоятельная программа BozorTJ · Покупатель (shop)
import { Icon } from './icons'
import { registerServiceWorker } from './lib/register-sw'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { hideBoot } from './lib/boot'
import { LanguageGate } from './components/lang'
import './index.css'
import './sea-theme.css'
import './shop-sea.css'
import * as store from './store'
import { useCacheRefresh } from './lib/use-cache-refresh'
import { setCacheScope } from './lib/cache'
import { LIVE } from './store'
import Shop from './shop'
import { initTheme } from './lib/theme'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './store'

// Телефонный каркас: страница не прокручивается, прокручивается только список.
if (typeof document !== 'undefined') document.body.classList.add('app-viewport')
initTheme()

// Название платформы — постоянное: в шапке всегда BozorTJ, а не имя первого магазина.
const SHOP_NAME = 'BozorTJ'

// Короткие названия статусов для всплывающих сообщений о смене статуса.
const STATUS_WORD: Record<string, string> = {
  new: 'новый',
  accepted: 'принят продавцом',
  assembling: 'собирается',
  delivering: 'в доставке',
  delivered: 'доставлен',
  cancelled: 'отменён',
}

// Кэш этой программы отдельный: у покупателя, магазина и Парвиза разные данные.
setCacheScope('shop')
registerServiceWorker()

export default function ShopApp() {
  const [stores, setStores] = useState<Store[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [promos, setPromos] = useState<Promo[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [cart, setCart] = useState<Record<number, number>>({})
  const [favs, setFavs] = useState<number[]>([])
  const [stockByBranch, setStockByBranch] = useState<Record<number, Record<number, number>>>({})
  const [toast, setToast] = useState('')
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    const [catalog, st, pr] = await Promise.all([
      store.loadCatalog(),
      store.loadStores(),
      store.loadProducts(),
    ])
    setCategories(catalog.categories)
    setZones(catalog.zones)
    setPromos(catalog.promos)
    setStores(st)
    setProducts(pr)
    // «Мои заказы»: свои заказы с сервера (по почте вошедшего покупателя) плюс
    // локальная копия гостевых заказов — иначе гость сразу после оформления
    // видел пустой список.
    const os = await store.loadMyOrders('')
    setOrders(os)
    // Остатки по филиалам (этап 4): «есть в филиале рядом» и «откуда заказать».
    setStockByBranch(await store.loadPublicStock())
    setLoading(false)
  }, [])

  useEffect(() => {
    // Первый запуск: если сети нет, экран всё равно покажет кэш.
    refresh().catch(() => setLoading(false))
  }, [refresh])

  // Гибрид: кэш обновился в фоне — тихо перечитываем экран.
  useCacheRefresh(refresh)

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  useEffect(() => { store.save('cart', cart) }, [cart])
  useEffect(() => { store.save('favs', favs) }, [favs])

  const notify = (msg: string) => setToast(msg)

  // Живой статус заказов: пока приложение открыто, раз в 15 секунд
  // перечитываем «Мои заказы» (и гостевые — по номеру и коду оплаты).
  // Иначе покупатель видит «ждём продавца», хотя продавец уже подтвердил
  // оплату и отправил заказ. В фоне не опрашиваем — только на видимой вкладке.
  const ordersRef = useRef<DemoOrder[]>([])
  useEffect(() => { ordersRef.current = orders }, [orders])
  useEffect(() => {
    if (!LIVE) return
    let busy = false
    const tick = async () => {
      if (busy || document.visibilityState !== 'visible') return
      // Все заказы уже закрыты — сервер не трогаем: ждём новый заказ или возврат на вкладку.
      const live = ordersRef.current.some(
        (o) => (o.status !== 'delivered' && o.status !== 'cancelled') || o.paymentStatus === 'pending' || o.paymentStatus === 'underpaid',
      )
      if (!live) return
      busy = true
      try {
        const before = new Map(ordersRef.current.map((o) => [o.id, o]))
        const fresh = await store.refreshGuestOrders(await store.loadMyOrders(''))
        let changed = fresh.length !== before.size
        for (const o of fresh) {
          const was = before.get(o.id)
          if (!was) { changed = true; continue }
          if (o.paymentStatus === 'paid' && was.paymentStatus !== 'paid') {
            setToast(`💰 Продавец подтвердил оплату заказа №${o.number}`)
          } else if (o.status !== was.status) {
            setToast(`📦 Заказ №${o.number}: ${STATUS_WORD[o.status] || o.status}`)
          }
          if (o.status !== was.status || o.paymentStatus !== was.paymentStatus || o.etaAt !== was.etaAt) changed = true
        }
        // Ничего не поменялось — экран не перерисовываем.
        if (changed) setOrders(fresh)
      } catch {
        /* сеть пропала — попробуем на следующем тике */
      } finally {
        busy = false
      }
    }
    const id = window.setInterval(tick, 15000)
    const onWake = () => { if (document.visibilityState === 'visible') void tick() }
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('focus', onWake)
    }
  }, [])

  function addToCart(id: number, qty = 1) {
    setCart((prev) => ({ ...prev, [id]: (prev[id] || 0) + qty }))
  }
  function setCartQty(id: number, qty: number) {
    setCart((prev) => {
      const next = { ...prev }
      if (qty <= 0) delete next[id]
      else next[id] = qty
      return next
    })
  }
  function clearCart() { setCart({}) }
  function toggleFav(id: number) {
    setFavs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  async function createOrder(payload: import('./store').NewOrderPayload) {
    const res = await store.createOrder(payload)
    if (res.ok) {
      notify(`✅ Заказ №${res.number} создан! Код оплаты: ${res.paymentCode}`)
      // Список «Мои заказы» перечитываем сразу: заказ уже сохранён в браузере,
      // поэтому он не пропадает ни у гостя, ни у вошедшего покупателя.
      const os = await store.loadMyOrders('')
      setOrders(os)
      setStockByBranch(await store.loadPublicStock())
    } else {
      notify('❌ Не удалось создать заказ')
    }
    return res
  }

  if (loading) {
    // Скелетон: шапка и меню на месте, вместо товаров — мягкие заглушки,
    // чтобы контент не «прыгал» при загрузке.
    return (
      <div className="shop-app">
        <div className="shop-head">
          <div className="shop-head-top">
            <div className="skel skel-logo" />
            <div className="skel skel-pill" />
          </div>
          <div className="skel skel-search" />
        </div>
        <div className="phone-scroll">
          <div className="skel skel-banner" />
          <div className="skel-row">
            {[0, 1, 2, 3].map((i) => <div className="skel skel-chip" key={i} />)}
          </div>
          <div className="grid2">
            {[0, 1, 2, 3, 4, 5].map((i) => <div className="skel skel-card" key={i} />)}
          </div>
        </div>
        <div className="bottom-nav">
          <button><Icon e='🏠' /><span>Главная</span></button>
          <button><Icon e='🧱' /><span>Каталог</span></button>
          <button><Icon e='🛒' /><span>Корзина</span></button>
          <button><Icon e='📦' /><span>Заказы</span></button>
        </div>
        <div className="skel-status">{LIVE ? 'Онлайн-режим BozorTJ' : 'Демо-данные в браузере'}</div>
      </div>
    )
  }

  return (
    <>
      {toast && <div className="toast">{toast}</div>}
      <Shop
        shopName={SHOP_NAME}
        products={products}
        zones={zones}
        stores={stores}
        categories={categories}
        promos={promos}
        orders={orders}
        stockByBranch={stockByBranch}
        cart={cart}
        favs={favs}
        onAddToCart={addToCart}
        onSetCartQty={setCartQty}
        onClearCart={clearCart}
        onToggleFav={toggleFav}
        onCreateOrder={createOrder}
        notify={notify}
        onRefresh={refresh}
      />
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <LanguageGate>
    <ShopApp />
  </LanguageGate>,
)
hideBoot()
