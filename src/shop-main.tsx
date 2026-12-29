// Самостоятельная программа BozorTJ · Покупатель (shop)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import * as store from './store'
import { LIVE } from './store'
import Shop from './shop'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './store'

export default function ShopApp() {
  const [shopName, setShopName] = useState('BozorTJ')
  const [stores, setStores] = useState<Store[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [promos, setPromos] = useState<Promo[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [cart, setCart] = useState<Record<number, number>>({})
  const [favs, setFavs] = useState<number[]>([])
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
    const os = await store.loadStoreOrders(st[0]?.id ?? 1)
    setOrders(os)
    if (st[0]) {
      setShopName(st[0].name)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  useEffect(() => { store.save('cart', cart) }, [cart])
  useEffect(() => { store.save('favs', favs) }, [favs])

  const notify = (msg: string) => setToast(msg)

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
      const os = await store.loadStoreOrders(stores[0]?.id ?? 1)
      setOrders(os)
    } else {
      notify('❌ Не удалось создать заказ')
    }
    return res
  }

  if (loading) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
        <div style={{ fontSize: 22, marginBottom: 8 }}>🛒</div>
        Загружаем BozorTJ…
        <div style={{ fontSize: 12, marginTop: 6 }}>
          {LIVE ? ' режим: онлайн (Supabase)' : ' режим: демо (данные в браузере)'}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="app-topbar">
        <a className="app-topbar-brand" href="./index.html">🎨 BozorTJ</a>
        <span className="app-topbar-status">{LIVE ? '✅ онлайн · Supabase' : 'демо · данные в браузере'}</span>
      </div>
      {toast && <div className="toast">{toast}</div>}
      <Shop
        shopName={shopName}
        products={products}
        zones={zones}
        stores={stores}
        categories={categories}
        promos={promos}
        orders={orders}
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

createRoot(document.getElementById('root')!).render(<ShopApp />)
