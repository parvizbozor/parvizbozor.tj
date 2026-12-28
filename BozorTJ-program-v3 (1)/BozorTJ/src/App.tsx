import { useEffect, useState } from 'react'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './data'
import { CATEGORIES, SEED_ORDERS, SEED_PRODUCTS, SEED_PROMOS, SEED_STORES, SEED_ZONES } from './data'
import Shop from './shop'
import type { NewOrderPayload } from './shop'
import Admin from './admin'
import Parviz, { ParvizLogin } from './parviz'

const PREFIX = 'bozortj-design-v3-'

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* переполнение (много фото) — дизайн продолжает работать без сохранения */
  }
}

function LogoText({ name }: { name: string }) {
  const m = name.match(/^(.*?)(TJ|ТЈ)$/i)
  return m ? <>{m[1]}<b>{m[2]}</b></> : <>{name}</>
}

export default function App() {
  const [mode, setMode] = useState<'shop' | 'seller' | 'parviz'>('shop')
  const [loggedIn, setLoggedIn] = useState(() => sessionStorage.getItem('bozortj-seller-design') === '1')
  const [parvizLoggedIn, setParvizLoggedIn] = useState(() => sessionStorage.getItem('bozortj-parviz-design') === '1')
  const [sellerStoreId, setSellerStoreId] = useState(1)
  const [toast, setToast] = useState('')

  const [shopName, setShopName] = useState(() => load('shopName', 'BozorTJ'))
  const [shopPhone, setShopPhone] = useState(() => load('shopPhone', '+992 90 000 00 00'))
  const [stores, setStores] = useState<Store[]>(() => load('stores', SEED_STORES))
  const [categories, setCategories] = useState<Category[]>(() => load('categories', CATEGORIES))
  const [products, setProducts] = useState<Product[]>(() => load('products', SEED_PRODUCTS))
  const [orders, setOrders] = useState<DemoOrder[]>(() => load('orders', SEED_ORDERS))
  const [promos, setPromos] = useState<Promo[]>(() => load('promos', SEED_PROMOS))
  const [zones, setZones] = useState<Zone[]>(() => load('zones', SEED_ZONES))
  const [cart, setCart] = useState<Record<number, number>>(() => load('cart', {}))
  const [favs, setFavs] = useState<number[]>(() => load('favs', []))

  useEffect(() => save('shopName', shopName), [shopName])
  useEffect(() => save('shopPhone', shopPhone), [shopPhone])
  useEffect(() => save('stores', stores), [stores])
  useEffect(() => save('categories', categories), [categories])
  useEffect(() => save('products', products), [products])
  useEffect(() => save('orders', orders), [orders])
  useEffect(() => save('promos', promos), [promos])
  useEffect(() => save('zones', zones), [zones])
  useEffect(() => save('cart', cart), [cart])
  useEffect(() => save('favs', favs), [favs])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  const notify = (msg: string) => setToast(msg)

  function loginSeller() {
    sessionStorage.setItem('bozortj-seller-design', '1')
    setLoggedIn(true)
    notify('👋 Добро пожаловать в панель магазина (дизайн)')
  }
  function logoutSeller() {
    sessionStorage.removeItem('bozortj-seller-design')
    setLoggedIn(false)
  }
  function loginParviz() {
    sessionStorage.setItem('bozortj-parviz-design', '1')
    setParvizLoggedIn(true)
    notify('👑 Добро пожаловать, Парвиз!')
  }
  function logoutParviz() {
    sessionStorage.removeItem('bozortj-parviz-design')
    setParvizLoggedIn(false)
  }
  function updateStore(id: number, patch: Partial<Store>) {
    setStores((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  }
  function toggleCategory(slug: string) {
    setCategories((prev) => prev.map((c) => (c.slug === slug ? { ...c, active: c.active === false ? true : false } : c)))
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

  function createOrder(payload: NewOrderPayload): number {
    const number = orders.reduce((m, o) => Math.max(m, o.number), 1042) + 1
    const order: DemoOrder = {
      id: Date.now(),
      number,
      customer: payload.customer,
      phone: payload.phone,
      city: payload.city,
      address: payload.address,
      items: payload.items,
      subtotal: payload.subtotal,
      delivery: payload.delivery,
      discount: payload.discount,
      promo: payload.promo,
      total: payload.total,
      paymentMethod: payload.paymentMethod,
      paymentStatus: 'unpaid',
      status: 'new',
      date: `Сегодня, ${new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`,
      comment: payload.comment || undefined,
    }
    setOrders((prev) => [order, ...prev])
    setProducts((prev) =>
      prev.map((p) => {
        const it = payload.items.find((i) => i.productId === p.id)
        return it ? { ...p, stock: Math.max(0, p.stock - it.qty) } : p
      }),
    )
    if (payload.promo) {
      setPromos((prev) => prev.map((x) => (x.code === payload.promo ? { ...x, used: x.used + 1 } : x)))
    }
    return number
  }

  function openSellerPanel(storeId: number) {
    setSellerStoreId(storeId)
    setMode('seller')
    notify('🏪 Открываю панель этого магазина от его имени')
  }

  return (
    <div>
      <div className="proto-bar">
        <div className="proto-label">
          🎨 BozorTJ · дизайн v3 · три программы
          <span>Сервер не подключён · данные — примеры в браузере · SQL в Supabase сделаешь сам позже</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            style={{ background: 'transparent', color: '#94a3b8', border: '1px solid #334155', borderRadius: 999, padding: '7px 13px', fontSize: 12, fontWeight: 700 }}
            onClick={() => {
              if (!window.confirm('Вернуть дизайн к исходным примерам товаров, магазинов и заказов?')) return
              Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).forEach((k) => localStorage.removeItem(k))
              sessionStorage.removeItem('bozortj-seller-design')
              sessionStorage.removeItem('bozortj-parviz-design')
              window.location.reload()
            }}
          >
            ↺ Сбросить дизайн
          </button>
          <div className="proto-switch">
            <button className={mode === 'shop' ? 'on' : ''} onClick={() => setMode('shop')}>📱 BozorTJ · покупатель</button>
            <button className={mode === 'seller' ? 'on' : ''} onClick={() => setMode('seller')}>🏪 Панель магазина</button>
            <button className={mode === 'parviz' ? 'on' : ''} onClick={() => setMode('parviz')}>👑 Админ Парвиз</button>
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
            onStoreChange={setSellerStoreId}
            onUpdateStore={updateStore}
            notify={notify}
            onViewShop={() => setMode('shop')}
            onLogout={logoutSeller}
            onSaveProduct={(prod, isNew) =>
              setProducts((prev) => (isNew ? [prod, ...prev] : prev.map((x) => (x.id === prod.id ? prod : x))))
            }
            onDeleteProduct={(id) => setProducts((prev) => prev.filter((x) => x.id !== id))}
            onToggleProduct={(id) => setProducts((prev) => prev.map((x) => (x.id === id ? { ...x, active: !x.active } : x)))}
            onStockDelta={(id, d) => setProducts((prev) => prev.map((x) => (x.id === id ? { ...x, stock: Math.max(0, x.stock + d) } : x)))}
            onUpdateOrder={(id, patch) => setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)))}
            onAddPromo={(x) => setPromos((prev) => [{ ...x, id: Date.now(), used: 0 }, ...prev])}
            onTogglePromo={(id) => setPromos((prev) => prev.map((x) => (x.id === id ? { ...x, active: !x.active } : x)))}
            onDeletePromo={(id) => setPromos((prev) => prev.filter((x) => x.id !== id))}
            onUpdateZone={(z) => setZones((prev) => prev.map((x) => (x.id === z.id ? z : x)))}
            onAddZone={(z) => setZones((prev) => [...prev, { ...z, id: Date.now() }])}
            onDeleteZone={(id) => setZones((prev) => prev.filter((x) => x.id !== id))}
            onSaveSettings={(name, phone) => { setShopName(name); setShopPhone(phone) }}
          />
        ) : (
          <div className="login-wrap">
            <form className="login-card" onSubmit={(e) => { e.preventDefault(); loginSeller() }}>
              <img className="login-icon" src="/bozortj-icon.png" alt="BozorTJ" /><div className="logo" style={{ textAlign: 'center' }}><LogoText name={shopName} /><small>Панель магазина · продавец</small></div>
              <h2>Вход для магазина</h2>
              <p>Здесь владелец магазина добавляет свои товары, фото,<br />скидки и принимает заказы именно своего филиала.</p>
              <div className="field">
                <label>Email магазина</label>
                <input defaultValue="admin@bozortj.tj" type="email" required />
              </div>
              <div className="field">
                <label>Пароль</label>
                <input defaultValue="magazin123" type="password" required />
              </div>
              <button className="btn-primary" style={{ width: '100%', marginTop: 4 }} type="submit">Войти в панель магазина</button>
              <div className="demo-note">
                ⚠️ Это пока только <b>экран входа в дизайне</b> — кнопка открывает панель сразу.
                Доступ сюда выдаёт Парвиз в программе «Админ Парвиз» после оплаты магазина.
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
          onViewShop={() => setMode('shop')}
          onLogout={logoutParviz}
          onUpdateStore={updateStore}
          onOpenSeller={openSellerPanel}
          onToggleCategory={toggleCategory}
        />
      ) : (
        <ParvizLogin onLogin={loginParviz} />
      )}
    </div>
  )
}
