// Самостоятельная программа BozorTJ · Панель магазина (seller)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import * as store from './store'
import { LIVE } from './store'
import Admin from './admin'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './store'

export default function SellerApp() {
  const [loggedIn, setLoggedIn] = useState(false)
  const [shopName, setShopName] = useState('BozorTJ')
  const [shopPhone, setShopPhone] = useState('')
  const [stores, setStores] = useState<Store[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [promos, setPromos] = useState<Promo[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [storeId, setStoreId] = useState<number>(1)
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
      setShopPhone(st[0].phone)
      if (!storeId || !st.find((s) => s.id === storeId)) setStoreId(st[0].id)
    }
    setLoading(false)
  }, [storeId])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (store.LIVE) {
      store.getMyProfile().then((p) => {
        if (p?.role === 'seller' || p?.role === 'admin') {
          setLoggedIn(true)
          if (p.store_id) setStoreId(p.store_id)
        }
      })
    }
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  const notify = (msg: string) => setToast(msg)

  function loginSeller(email: string, password: string) {
    store.loginSeller(email, password).then((ok) => {
      if (ok) {
        setLoggedIn(true)
        notify('👋 Добро пожаловать в панель магазина')
      } else {
        notify('❌ Неверный email или пароль')
      }
    })
  }

  function logoutSeller() {
    store.logoutSeller()
    setLoggedIn(false)
    notify('Вы вышли из панели магазина')
  }

  function updateStore(id: number, patch: Partial<Store>) {
    setStores((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
    store.adminUpdateStore(id, patch).catch(() => {})
  }

  async function saveProduct(prod: Product, isNew: boolean) {
    await store.saveProduct(prod, isNew)
    await refresh()
  }
  async function deleteProduct(id: number) { await store.deleteProduct(id); await refresh() }
  async function toggleProduct(id: number) { await store.toggleProduct(id, true); await refresh() }
  async function stockDelta(id: number, d: number) { await store.stockDelta(id, d); await refresh() }
  async function updateOrder(id: number, patch: Partial<DemoOrder>) {
    await store.updateOrderStatus(id, (patch.status as any) ?? '', patch.paymentStatus, patch.deliveryInfo)
    await refresh()
  }
  async function addPromo(x: Omit<Promo, 'id' | 'used'>) { await store.addPromo(x); await refresh() }
  async function togglePromo(id: number) { await store.togglePromo(id); await refresh() }
  async function deletePromo(id: number) { await store.deletePromo(id); await refresh() }
  async function updateZone(z: Zone) { await store.saveZone(z); await refresh() }
  async function addZone(z: Omit<Zone, 'id'>) { await store.addZone(z); await refresh() }
  async function deleteZone(id: number) { await store.deleteZone(id); await refresh() }
  async function saveSettings(name: string, phone: string) {
    setShopName(name); setShopPhone(phone)
    await updateStore(storeId, { name, phone })
  }

  if (loading) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
        <div style={{ fontSize: 22, marginBottom: 8 }}>🏪</div>
        Загружаем панель магазина…
        <div style={{ fontSize: 12, marginTop: 6 }}>
          {LIVE ? ' режим: онлайн (Supabase)' : ' режим: демо (данные в браузере)'}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="app-topbar">
        <a className="app-topbar-brand" href="./index.html">🏪 BozorTJ · Панель магазина</a>
        <span className="app-topbar-status">{LIVE ? '✅ онлайн · Supabase' : 'демо · данные в браузере'}</span>
      </div>
      {toast && <div className="toast">{toast}</div>}
      {loggedIn ? (
        <Admin
          shopName={shopName}
          shopPhone={shopPhone}
          products={products}
          orders={orders}
          promos={promos}
          zones={zones}
          stores={stores}
          categories={categories}
          storeId={storeId}
          onStoreChange={(id) => { setStoreId(id); store.loadStoreOrders(id).then(setOrders) }}
          onUpdateStore={updateStore}
          notify={notify}
          onViewShop={() => { window.open('./shop.html', '_blank') }}
          onLogout={logoutSeller}
          onSaveProduct={saveProduct}
          onDeleteProduct={deleteProduct}
          onToggleProduct={toggleProduct}
          onStockDelta={stockDelta}
          onUpdateOrder={updateOrder}
          onAddPromo={addPromo}
          onTogglePromo={togglePromo}
          onDeletePromo={deletePromo}
          onUpdateZone={updateZone}
          onAddZone={addZone}
          onDeleteZone={deleteZone}
          onSaveSettings={saveSettings}
        />
      ) : (
        <div className="login-wrap">
          <form className="login-card" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; const el = f.elements as any; loginSeller(el.email.value, el.password.value) }}>
            <div className="logo" style={{ textAlign: 'center' }}><div style={{ fontSize: 26, fontWeight: 900 }}>🏪 BozorTJ</div><small>Панель магазина · продавец</small></div>
            <h2>Вход для магазина</h2>
            <p>Владелец магазина добавляет товары, фото,<br />скидки и принимает заказы своего филиала.</p>
            <div className="field">
              <label>Email магазина</label>
              <input name="email" type="email" required placeholder="magazin@bozortj.tj" />
            </div>
            <div className="field">
              <label>Пароль</label>
              <input name="password" type="password" required placeholder="••••••" />
            </div>
            <button className="btn-primary" style={{ width: '100%', marginTop: 4 }} type="submit">Войти в панель магазина</button>
            <div className="demo-note">
              {LIVE
                ? '🔐 Авторизация через Supabase. Доступ выдаёт Парвиз в «Админ Парвиз».'
                : '⚠️ Демо-режим: введите любые данные. В live-режиме нужны настоящие логин/пароль.'}
            </div>
            <div style={{ textAlign: 'center', marginTop: 14 }}>
              <a href="./index.html" style={{ fontSize: 12, color: '#94a3b8' }}>← На главную</a>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<SellerApp />)
