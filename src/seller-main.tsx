// Самостоятельная программа BozorTJ · Панель магазина (seller)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PasswordInput, RecoveryScreen, ResetPasswordPanel } from './auth-ui'
import './index.css'
import * as store from './store'
import { LIVE } from './store'
import Admin from './admin'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './store'
import { initTheme } from './lib/theme'

export default function SellerApp() {
  const [loggedIn, setLoggedIn] = useState(false)
  const [recovery, setRecovery] = useState(store.PASSWORD_RECOVERY)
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

  function loginSeller(login: string, password: string) {
    store.loginSeller(login, password).then((result) => {
      if (result.ok) {
        setLoggedIn(true)
        if (result.storeId) setStoreId(result.storeId)
        refresh()
        notify('👋 Добро пожаловать в панель магазина')
      } else {
        notify('❌ ' + (result.error || 'Неверный логин или пароль'))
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
          {LIVE ? ' онлайн-режим' : ' данные в браузере'}
        </div>
      </div>
    )
  }

  if (recovery) {
    return (
      <RecoveryScreen
        errorText={store.AUTH_LINK_ERROR_TEXT}
        onSave={async (password) => {
          const r = await store.changeOwnPassword(password)
          if (r.ok) {
            await store.logoutSeller()
            window.history.replaceState(null, '', window.location.pathname)
            setRecovery(false)
            notify('✅ Пароль обновлён — войди с новым паролем')
          }
          return r
        }}
        onCancel={() => {
          window.history.replaceState(null, '', window.location.pathname)
          setRecovery(false)
        }}
      />
    )
  }

  return (
    <>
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
        <SellerLogin onLogin={loginSeller} onNotify={notify} />
      )}
    </>
  )
}

function SellerLogin({ onLogin, onNotify }: { onLogin: (login: string, password: string) => void; onNotify: (msg: string) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [storeName, setStoreName] = useState('')
  const [city, setCity] = useState('Душанбе')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [reset, setReset] = useState(false)

  async function submit() {
    setBusy(true); setMsg(null)
    try {
      if (mode === 'login') {
        if (!login.trim() || !password.trim()) { setMsg({ type: 'err', text: 'Введи логин и пароль.' }); setBusy(false); return }
        onLogin(login.trim(), password)
      } else if (mode === 'register') {
        if (!login.trim() || !password.trim() || !fullName.trim() || !phone.trim() || !storeName.trim()) {
          setMsg({ type: 'err', text: 'Заполни все поля: логин, пароль, имя, телефон и название магазина.' }); setBusy(false); return
        }
        const r = await store.registerSeller(login.trim(), password, fullName.trim(), phone.trim(), storeName.trim(), city)
        if (!r.ok) { setMsg({ type: 'err', text: r.error || 'Регистрация не прошла. Попробуй ещё раз.' }); setBusy(false); return }
        setMsg({ type: 'ok', text: '✅ Магазин зарегистрирован! Открываем панель…' })
        onNotify('✅ Магазин создан')
        setMode('login')
        onLogin(login.trim(), password)
      }
    } catch {
      setMsg({ type: 'err', text: 'Ошибка. Проверь связь с интернетом.' })
    } finally { setBusy(false) }
  }

  if (reset) {
    return (
      <div className="login-wrap">
        <ResetPasswordPanel page="seller" defaultLogin={login} onBack={() => setReset(false)} />
      </div>
    )
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div className="logo" style={{ textAlign: 'center' }}><img className="login-icon" src="./bozortj-icon.png" alt="BozorTJ" /><div style={{ fontSize: 26, fontWeight: 900 }}>🏪 BozorTJ</div><small>Панель магазина · продавец</small></div>
        <h2>{mode === 'register' ? 'Создать магазин' : 'Вход для магазина'}</h2>
        <p>Владелец магазина добавляет товары, фото,<br />скидки и принимает заказы своего филиала.</p>

        <div className="chips" style={{ marginBottom: 14 }}>
          <button type="button" className={`chip-f ${mode === 'login' ? 'on' : ''}`} onClick={() => { setMode('login'); setMsg(null) }}>🔑 Войти</button>
          <button type="button" className={`chip-f ${mode === 'register' ? 'on' : ''}`} onClick={() => { setMode('register'); setMsg(null) }}>✨ Регистрация</button>
        </div>

        {mode === 'register' && (
          <>
            <div className="form-grid">
              <div className="field"><label>Имя и фамилия</label><input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Фарход Ахмедов" /></div>
              <div className="field"><label>Телефон</label><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+992 90 000 00 00" /></div>
            </div>
            <div className="form-grid">
              <div className="field"><label>Название магазина</label><input value={storeName} onChange={(e) => setStoreName(e.target.value)} placeholder="Электроника Фараз" /></div>
              <div className="field"><label>Город</label>
                <select value={city} onChange={(e) => setCity(e.target.value)}>
                  <option>Душанбе</option><option>Худжанд</option><option>Бохтар</option><option>Куляб</option><option>Истаравшан</option><option>Пенджикент</option><option>Хорог</option>
                </select>
              </div>
            </div>
          </>
        )}

        <div className="field">
          <label>Логин магазина</label>
          <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="ваш логин" />
        </div>

        <div className="field">
          <label>Пароль</label>
          <PasswordInput value={password} onChange={setPassword} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
        </div>

        {msg && (
          <div className="note-box" style={msg.type === 'ok' ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' } : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
            {msg.text}
          </div>
        )}

        {mode === 'login' ? (
          <div className="login-actions">
            <button className="btn-primary" type="submit" disabled={busy}>
              {busy ? 'Подожди…' : 'Войти в панель магазина'}
            </button>
            <button className="btn-alt" type="button" onClick={() => { setReset(true); setMsg(null) }}>
              🔑 Забыли пароль?
            </button>
          </div>
        ) : (
          <button className="btn-primary" style={{ width: '100%', marginTop: 4 }} type="submit" disabled={busy}>
            {busy ? 'Подожди…' : 'Создать магазин'}
          </button>
        )}
      </form>
    </div>
  )
}

initTheme({ systemDefault: false })

createRoot(document.getElementById('root')!).render(<SellerApp />)
