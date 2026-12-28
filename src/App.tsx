import { useCallback, useEffect, useState } from 'react'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './store'
import * as store from './store'
import { LIVE } from './store'
import Shop from './shop'
import type { NewOrderPayload } from './store'
import Admin from './admin'
import Parviz, { ParvizLogin } from './parviz'

type Mode = 'shop' | 'seller' | 'parviz'

// Чтение и запись режима из хэша URL: /#shop, /#seller, /#parviz
function modeFromHash(): Mode {
  const h = window.location.hash.replace(/^#/, '')
  return h === 'seller' || h === 'parviz' ? h : 'shop'
}
function hashForMode(m: Mode): string {
  return m === 'shop' ? '#shop' : m === 'seller' ? '#seller' : '#parviz'
}

function LogoText({ name }: { name: string }) {
  const m = name.match(/^(.*?)(TJ|ТЈ)$/i)
  return m ? <>{m[1]}<b>{m[2]}</b></> : <>{name}</>
}

export default function App() {
  const [mode, setMode] = useState<Mode>(() => modeFromHash())
  const [loggedIn, setLoggedIn] = useState(false)
  const [parvizLoggedIn, setParvizLoggedIn] = useState(false)
  const [sellerStoreId, setSellerStoreId] = useState<number>(1)
  const [toast, setToast] = useState('')
  const [loading, setLoading] = useState(true)

  // Данные из store (Supabase в live-режиме, localStorage — в демо)
  const [shopName, setShopName] = useState('BozorTJ')
  const [shopPhone, setShopPhone] = useState('+992 90 000 00 00')
  const [stores, setStores] = useState<Store[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [promos, setPromos] = useState<Promo[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [cart, setCart] = useState<Record<number, number>>({})
  const [favs, setFavs] = useState<number[]>([])

  // Загружаем данные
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
    // подгружаем заказы по первому магазину
    const os = await store.loadStoreOrders(st[0]?.id ?? 1)
    setOrders(os)
    // разбираем название/телефон покупателя из первого магазина
    if (st[0]) {
      setShopName(st[0].name)
      setShopPhone(st[0].phone)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
    // restore session
    if (store.LIVE) {
      store.getMyProfile().then((p) => {
        if (p?.role) {
          if (p.role === 'super_admin') setParvizLoggedIn(true)
          else if (p.role === 'seller' || p.role === 'admin') {
            setLoggedIn(true)
            if (p.store_id) setSellerStoreId(p.store_id)
          }
        }
      })
    }
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  const notify = (msg: string) => setToast(msg)

  // Переход между программами: обновляет и состояние, и хэш URL (прямая ссылка)
  const changeMode = useCallback((m: Mode) => {
    setMode(m)
    const next = hashForMode(m)
    if (window.location.hash !== next) {
      window.history.replaceState(null, '', next)
    }
  }, [])

  // Синхронизация по смене хэша (переоткрытие ссылки, смена программы вручную)
  useEffect(() => {
    const onHash = () => setMode(modeFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Обновления (демо + live)
  useEffect(() => { store.save('cart', cart) }, [cart])
  useEffect(() => { store.save('favs', favs) }, [favs])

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

  function loginParviz(email: string, password: string) {
    store.loginParviz(email, password).then((res) => {
      if (res.ok) {
        setParvizLoggedIn(true)
        notify('👑 Добро пожаловать, Парвиз!')
      } else {
        notify('❌ ' + (res.error || 'Неверный доступ'))
      }
    })
  }

  function logoutParviz() {
    store.logoutParviz()
    setParvizLoggedIn(false)
  }

  function updateStore(id: number, patch: Partial<Store>) {
    setStores((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
    store.adminUpdateStore(id, patch).catch(() => {})
  }

  function toggleCategory(slug: string) {
    setCategories((prev) => prev.map((c) => (c.slug === slug ? { ...c, active: c.active === false ? true : false } : c)))
    const c = categories.find((x) => x.slug === slug)
    if (c) store.adminToggleCategory(slug, c.active === false ? true : false).catch(() => {})
  }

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
  function toggleFav(id: number) {
    setFavs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  async function createOrder(payload: NewOrderPayload) {
    const res = await store.createOrder(payload)
    if (res.ok) {
      notify(`✅ Заказ №${res.number} создан! Код оплаты: ${res.paymentCode}`)
      setOrders(await store.loadStoreOrders(sellerStoreId))
    } else {
      notify('❌ Не удалось создать заказ')
    }
    return res
  }

  function openSellerPanel(storeId: number) {
    setSellerStoreId(storeId)
    changeMode('seller')
    notify('🏪 Открываю панель этого магазина от его имени')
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
    <div>
      <div className="proto-bar">
        <div className="proto-label">
          🎨 BozorTJ · {LIVE ? '✅ онлайн · Supabase' : 'демо · данные в браузере'}
          <span>{LIVE ? ' Сервер подключён' : ' Установите ключ Supabase для реального бэкенда'}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            style={{ background: 'transparent', color: '#94a3b8', border: '1px solid #334155', borderRadius: 999, padding: '7px 13px', fontSize: 12, fontWeight: 700 }}
            onClick={() => {
              if (!window.confirm('Вернуть данные к исходным примерам?')) return
              Object.keys(localStorage).filter((k) => k.startsWith(store.PREFIX)).forEach((k) => localStorage.removeItem(k))
              store.save('cart', {})
              store.save('favs', [])
              window.location.reload()
            }}
          >
            ↺ Сбросить
          </button>
          <div className="proto-switch">
            <button className={mode === 'shop' ? 'on' : ''} onClick={() => changeMode('shop')}>📱 BozorTJ · покупатель</button>
            <button className={mode === 'seller' ? 'on' : ''} onClick={() => changeMode('seller')}>🏪 Панель магазина</button>
            <button className={mode === 'parviz' ? 'on' : ''} onClick={() => changeMode('parviz')}>👑 Админ Парвиз</button>
          </div>
        </div>
      </div>

      {toast && <div className="toast">{toast}</div>}

      {mode === 'shop' ? (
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
          onClearCart={() => setCart({})}
          onToggleFav={toggleFav}
          onCreateOrder={createOrder}
          notify={notify}
          onRefresh={refresh}
        />
      ) : mode === 'seller' ? (
        loggedIn ? (
          <Admin
            shopName={shopName}
            shopPhone={shopPhone}
            products={products}
            orders={orders}
            promos={promos}
            zones={zones}
            stores={stores}
            categories={categories}
            storeId={sellerStoreId}
            onStoreChange={(id) => { setSellerStoreId(id); store.loadStoreOrders(id).then(setOrders) }}
            onUpdateStore={updateStore}
            notify={notify}
            onViewShop={() => changeMode('shop')}
            onLogout={logoutSeller}
            onSaveProduct={async (prod, isNew) => { await store.saveProduct(prod, isNew); await refresh() }}
            onDeleteProduct={async (id) => { await store.deleteProduct(id); await refresh() }}
            onToggleProduct={async (id) => { await store.toggleProduct(id, true); await refresh() }}
            onStockDelta={async (id, d) => { await store.stockDelta(id, d); await refresh() }}
            onUpdateOrder={async (id, patch) => { await store.updateOrderStatus(id, (patch.status as any) ?? '', patch.paymentStatus, patch.deliveryInfo); await refresh() }}
            onAddPromo={async (x) => { await store.addPromo(x); await refresh() }}
            onTogglePromo={async (id) => { await store.togglePromo(id); await refresh() }}
            onDeletePromo={async (id) => { await store.deletePromo(id); await refresh() }}
            onUpdateZone={async (z) => { await store.saveZone(z); await refresh() }}
            onAddZone={async (z) => { await store.addZone(z); await refresh() }}
            onDeleteZone={async (id) => { await store.deleteZone(id); await refresh() }}
            onSaveSettings={async (name, phone) => { setShopName(name); setShopPhone(phone); await updateStore(sellerStoreId, { name, phone }) }}
          />
        ) : (
          <div className="login-wrap">
            <form className="login-card" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; const el = f.elements as any; loginSeller(el.email.value, el.password.value) }}>
              <img className="login-icon" src="/bozortj-icon.png" alt="BozorTJ" />
              <div className="logo" style={{ textAlign: 'center' }}><LogoText name={shopName} /><small>Панель магазина · продавец</small></div>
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
            </form>
          </div>
        )
      ) : parvizLoggedIn ? (
        <Parviz
          stores={stores}
          products={products}
          orders={orders}
          categories={categories}
          notify={notify}
          onViewShop={() => changeMode('shop')}
          onLogout={logoutParviz}
          onUpdateStore={updateStore}
          onOpenSeller={openSellerPanel}
          onToggleCategory={toggleCategory}
          onRefresh={refresh}
          onResetPassword={(email) => store.adminResetPassword(email).then((r) => notify(r.ok ? '✉️ Запрос сброса пароля отправлен' : '❌ ' + (r.error || 'Сброс не удался')))}
          onAssignSeller={(email, sid) => store.adminAssignSeller(email, sid).then((r) => notify(r.ok ? '✅ Доступ выдан' : '❌ Не удалось выдать доступ'))}
          onReviewPayment={(id, action, note) => store.adminReviewPayment(id, action, note).then((r) => notify(r.ok ? '✅ Решение принято' : '❌ Не удалось'))}
        />
      ) : (
        <ParvizLogin onLogin={loginParviz} />
      )}
    </div>
  )
}
