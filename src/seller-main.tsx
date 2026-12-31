// Самостоятельная программа BozorTJ · Панель магазина (seller)
import { useCallback, useEffect, useRef, useState } from 'react'
import { registerServiceWorker } from './lib/register-sw'
import { LanguageGate } from './components/lang'
import { createRoot } from 'react-dom/client'
import { hideBoot } from './lib/boot'
import { PasswordInput, RecoveryScreen, ResetPasswordPanel } from './auth-ui'
import './index.css'
import './sea-theme.css'
import './program.css'
import * as store from './store'
import AccessLockScreen from './components/access-lock'
import { useCacheRefresh } from './lib/use-cache-refresh'
import { setCacheScope } from './lib/cache'
import { LIVE } from './store'
import Admin from './admin'
import type { BranchInput, Category, DemoOrder, Product, Promo, StockMove, Store, Zone } from './store'
import { initTheme } from './lib/theme'
import { citiesOf, loadLocations } from './lib/locations'

// Кэш этой программы отдельный: у покупателя, магазина и Парвиза разные данные.
setCacheScope('seller')
registerServiceWorker()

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
  const [headId, setHeadId] = useState<number>(0)
  const [stockMap, setStockMap] = useState<Record<number, Record<number, number>>>({})
  const [stockMoves, setStockMoves] = useState<StockMove[]>([])
  const [toast, setToast] = useState('')
  const [loading, setLoading] = useState(true)
  /** Уведомления продавцу: новый чек, заказ, тариф. */
  const [notes, setNotes] = useState<store.AppNotification[]>([])
  const [bellOpen, setBellOpen] = useState(false)
  const lastNoteId = useRef<number>(0)
  /** Кто вошёл: логин, роль и магазин из профиля. */
  const [profile, setProfile] = useState<{ login: string; role: string; storeId: number | null } | null>(null)
  const [autoTried, setAutoTried] = useState(false)
  /** Сохранённый вход уже проверили? Пока нет — не показываем форму логина. */
  const [authChecked, setAuthChecked] = useState(!LIVE)

  // Колокольчик: «новыми» считаем только то, что пришло ПОСЛЕ последнего открытия.
  // Счётчик храним в браузере — иначе старые уведомления снова висят красным
  // после каждого входа, хотя человек их уже видел.
  const bellKey = `bell-seen-${profile?.login || 'seller'}`
  const [seenId, setSeenId] = useState(0)
  useEffect(() => {
    try { setSeenId(Number(localStorage.getItem(bellKey) || 0)) } catch { setSeenId(0) }
  }, [bellKey])
  /** Вход восстановлен (или его нет) — только теперь можно спрашивать сервер про магазин. */
  const [sessionReady, setSessionReady] = useState(!LIVE)

  const refresh = useCallback(async () => {
    // Автопауза (этап 5): если срок оплаты истёк — магазин закрывается сам.
    await store.runStoreAutopause()
    // Сеть магазина: головной + его филиалы (чужие магазины продавцу не показываем).
    const [catalog, chain] = await Promise.all([store.loadCatalog(), store.loadMyChain()])
    // Свои товары берём по каждому магазину сети: они видны даже если доступ
    // магазина на паузе или его только что разблокировали.
    const allProducts = await store.loadOwnProducts(chain.map((s) => s.id))
    setCategories(catalog.categories)
    setZones(catalog.zones)
    setPromos(catalog.promos)
    setStores(chain)

    const ids = new Set(chain.map((s) => s.id))
    // Чужие товары продавцу не показываем: нет сети — нет товаров.
    setProducts(allProducts.filter((p) => ids.has(p.storeId)))

    const head = chain.find((s) => !s.parentId) || chain[0]
    // Категории ведёт только Парвиз: продавец берёт общий каталог как есть.
    if (head) setHeadId(head.id)
    const current = chain.find((s) => s.id === storeId) || head
    if (current) {
      if (!storeId || !chain.find((s) => s.id === storeId)) setStoreId(current.id)
      setShopName(head?.name || current.name)
      setShopPhone(head?.phone || current.phone)
      // Заказы всей сети: головной магазин видит и свои, и заказы филиалов.
      setOrders(await store.loadChainOrders(current.id))
    }
    const [stockMap, moves] = await Promise.all([store.loadChainStock(), store.loadStockMoves(40)])
    setStockMap(stockMap)
    setStockMoves(moves)
    // Уведомления: новый чек или заказ — звук и всплывающее сообщение.
    try {
      const list = await store.loadMyNotifications(12)
      const newest = list.reduce((m, n) => Math.max(m, n.id), 0)
      if (newest > lastNoteId.current) {
        if (lastNoteId.current > 0) {
          notify('🔔 Новое уведомление — проверьте заказы и чеки')
          playBeep()
        }
        lastNoteId.current = newest
      }
      setNotes(list)
    } catch { /* уведомления не критичны */ }
    setLoading(false)
  }, [storeId])

  useEffect(() => {
    // Первый запуск: если сети нет, экран всё равно покажет кэш.
    // Но спрашивать сервер про магазин можно только после восстановления входа:
    // иначе сервер ещё не знает, кто мы, отдаёт пустую сеть — и панель показывала
    // «У аккаунта пока нет магазина» на каждом обновлении страницы.
    if (!sessionReady) return
    refresh().catch(() => setLoading(false))
  }, [refresh, sessionReady])

  // Гибрид: кэш обновился в фоне — тихо перечитываем экран.
  useCacheRefresh(refresh)

  // Пока панель открыта — раз в минуту смотрим, не пришёл ли новый чек/заказ.
  // Это один лёгкий запрос (сколько непрочитанных), без Realtime и без лишних строк.
  useEffect(() => {
    if (!loggedIn) return
    // Вкладка в фоне — не дёргаем сервер каждую минуту: раз в 5 минут хватит,
    // а когда панель на экране — как и раньше, раз в минуту.
    let lastPoll = 0
    const tick = async () => {
      const now = Date.now()
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
      if (hidden && now - lastPoll < 5 * 60_000) return
      lastPoll = now
      try {
        const n = await store.loadUnreadNotifications()
        if (n > 0 && lastNoteId.current === 0) {
          const list = await store.loadMyNotifications(12)
          lastNoteId.current = list.reduce((m, x) => Math.max(m, x.id), 0)
          setNotes(list)
          return
        }
        if (n > 0) {
          const list = await store.loadMyNotifications(12)
          const newest = list.reduce((m, x) => Math.max(m, x.id), 0)
          if (newest > lastNoteId.current) {
            lastNoteId.current = newest
            setNotes(list)
            notify('🔔 Новое уведомление — проверьте заказы и чеки')
            playBeep()
          }
        }
      } catch { /* сеть пропала — попробуем в следующий раз */ }
    }
    const id = window.setInterval(tick, 60000)
    return () => window.clearInterval(id)
  }, [loggedIn])

  const notify = (msg: string) => setToast(msg)

  // Магазин по данным регистрации: если сервер не успел его создать,
  // он появится сам при первом входе — с тем же названием и тарифом.
  useEffect(() => {
    if (!loggedIn || loading || autoTried || stores.length) return
    setAutoTried(true)
    const pending = store.readPendingStore()
    if (!pending) return
    store.ensureMyStore(pending.name, pending.city, pending.plan).then((r) => {
      if (!r.ok) return
      store.clearPendingStore()
      notify(`✅ Магазин «${pending.name}» создан — можно добавлять товары`)
      refresh()
    })
  }, [loggedIn, loading, autoTried, stores, refresh, notify])

  // Страховка: профиль знает, что магазин есть, а список сети пуст (сбой или
  // старый кэш) — перечитываем один раз, прежде чем показывать «магазина нет».
  const [retriedEmptyChain, setRetriedEmptyChain] = useState(false)
  useEffect(() => {
    if (!loggedIn || loading || retriedEmptyChain || stores.length) return
    if (!profile?.storeId) return
    setRetriedEmptyChain(true)
    refresh().catch(() => setLoading(false))
  }, [loggedIn, loading, stores, profile, retriedEmptyChain, refresh])

  useEffect(() => {
    if (!store.LIVE) return
    let alive = true
    // Сначала ждём, пока восстановится сохранённый вход — иначе после обновления
    // страницы панель показывала экран входа, хотя человек не выходил.
    store.waitForSession().then(async (session) => {
      if (!alive || !session) return
      const p = await store.getMyProfile()
      if (!alive || !p) return
      setProfile({ login: p.login || '', role: p.role || '', storeId: p.store_id ?? null })
      if (p.role === 'seller' || p.role === 'admin' || p.role === 'super_admin') {
        setLoggedIn(true)
        if (p.store_id) setStoreId(p.store_id)
      }
    }).catch(() => { /* вход не восстановился */ }).finally(() => {
      if (!alive) return
      setAuthChecked(true)
      setSessionReady(true)
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  function loginSeller(login: string, password: string) {
    store.loginSeller(login, password).then((result) => {
      if (result.ok) {
        setLoggedIn(true)
        if (result.storeId) setStoreId(result.storeId)
        store.getMyProfile().then((p) => {
          if (p) setProfile({ login: p.login || '', role: p.role || '', storeId: p.store_id ?? null })
        })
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
    store.adminUpdateStore(id, patch)
      .catch((err) => {
        notify('⚠️ ' + ((err as Error)?.message || 'Не удалось сохранить изменения магазина'))
        refresh()
      })
  }

  async function saveProduct(prod: Product, isNew: boolean, stockByBranch?: Record<number, number>) {
    const res = await store.saveProduct(prod, isNew)
    if (!res.ok) {
      notify(`⚠️ ${res.error || 'Товар не сохранился'}`)
      return res
    }
    const saved = res.product
    // Склад обязателен: после сохранения раскладываем остаток по филиалам.
    if (stockByBranch && Object.keys(stockByBranch).length) {
      const fresh = await store.loadProducts('', prod.storeId)
      const found =
        (saved && Number((saved as Product).id) > 0 ? fresh.find((p) => p.id === Number((saved as Product).id)) : undefined) ||
        fresh.find((p) => p.id === prod.id) ||
        (prod.sku ? fresh.find((p) => p.sku === prod.sku) : undefined) ||
        fresh.find((p) => p.name === prod.name)
      if (found) {
        for (const [storeKey, qty] of Object.entries(stockByBranch)) {
          await store.setBranchStock(found.id, Number(storeKey), Number(qty) || 0, isNew ? 'первый приход' : 'правка остатка')
        }
      }
    }
    await refresh()
    return res
  }
  async function deleteProduct(id: number) { await store.deleteProduct(id); await refresh() }
  async function toggleProduct(id: number) { await store.toggleProduct(id, true); await refresh() }
  async function stockDelta(id: number, d: number) { await store.stockDeltaBranch(id, storeId, d); await refresh() }
  async function setStock(productId: number, targetStoreId: number, value: number) {
    const r = await store.setBranchStock(productId, targetStoreId, value)
    await refresh()
    return r
  }
  async function stockDeltaBranch(productId: number, targetStoreId: number, delta: number) {
    const r = await store.stockDeltaBranch(productId, targetStoreId, delta)
    await refresh()
    return r
  }
  async function createBranch(input: BranchInput) {
    const r = await store.createBranch(input)
    if (r.ok) await refresh()
    return r
  }
  async function setFlags(targetStoreId: number, flags: { showBranches?: boolean; acceptBranchOrders?: boolean }) {
    const r = await store.setStoreFlags(targetStoreId, flags)
    if (!r.ok) notify(`⚠️ ${r.error || 'Не удалось сохранить'}`)
    await refresh()
  }
  async function uploadPhoto(file: File) {
    return store.uploadProductPhoto(storeId, file, file.name)
  }
  async function updateOrder(id: number, patch: Partial<DemoOrder>) {
    await store.updateOrderStatus(id, (patch.status as any) ?? '', patch.paymentStatus, patch.deliveryInfo)
    await refresh()
  }
  async function acceptOrder(id: number) {
    const r = await store.sellerAcceptOrder(id)
    if (r.ok) await refresh()
    return r
  }
  async function startDelivery(id: number, minutes: number) {
    const r = await store.sellerStartDelivery(id, minutes)
    if (r.ok) await refresh()
    return r
  }
  async function deleteOrder(id: number) {
    const r = await store.sellerCancelOrder(id)
    if (r.ok) await refresh()
    return r
  }
  async function savePaymentMethods(storeId: number, cash: boolean, online: boolean) {
    const r = await store.saveStorePaymentMethods(storeId, cash, online)
    if (r.ok) await refresh()
    return r
  }
  async function addPromo(x: Omit<Promo, 'id' | 'used'>) { await store.addPromo(x); await refresh() }
  async function togglePromo(id: number) { await store.togglePromo(id); await refresh() }
  async function deletePromo(id: number) { await store.deletePromo(id); await refresh() }
  // Города и доставка: правим список на месте, без полной перезагрузки каталога —
  // иначе таблица «мигает» и поле, в котором печатают, сбрасывается.
  async function updateZone(z: Zone) {
    setZones((list) => list.map((x) => (x.id === z.id ? z : x)))
    const ok = await store.saveZone(z)
    if (!ok) {
      notify('⚠️ Не удалось сохранить город — проверьте интернет')
      await refresh()
      return false
    }
    return true
  }
  async function addZone(z: Omit<Zone, 'id'>) { await store.addZone(z); await refresh() }
  async function deleteZone(id: number) {
    setZones((list) => list.filter((x) => x.id !== id))
    await store.deleteZone(id)
  }
  async function saveSettings(name: string, phone: string, address: string, hours: string) {
    const r = await store.saveStoreSettings(storeId, { name, phone, address, hours })
    if (!r.ok) {
      notify(`⚠️ ${r.error || 'Настройки не сохранились'}`)
      return r
    }
    setShopName(name); setShopPhone(phone)
    await refresh()
    return r
  }

  /** Создать магазин вошедшему продавцу (экран «магазина ещё нет»). */
  async function createMyStore(name: string, city: string, plan: string) {
    const r = await store.ensureMyStore(name, city, plan)
    if (r.ok) {
      store.clearPendingStore()
      setAutoTried(true)
      notify(`✅ Магазин «${name}» создан — можно добавлять товары`)
      await refresh()
    }
    return r
  }

  // Ждём восстановления входа: форму логина показываем только когда точно знаем,
  // что сохранённого аккаунта нет (иначе после F5 кажется, что «выкинуло»).
  if (!authChecked) {
    return (
      <div className="boot-check">
        <div className="boot-check-card">
          <div style={{ fontSize: 26, marginBottom: 6 }}>🏪</div>
          <b>Восстанавливаем вход…</b>
          <span>Проверяем сохранённый аккаунт магазина</span>
        </div>
      </div>
    )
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

  // Головной магазин текущей точки: тариф и доступ считаются по нему.
  const currentStore = stores.find((s) => s.id === storeId) || stores[0] || null
  const headStore = currentStore
    ? (currentStore.parentId ? stores.find((s) => s.id === currentStore.parentId) || currentStore : currentStore)
    : null

  // Магазин закрыт: пауза (тариф не оплачен), блокировка или заявка на проверке.
  // Показываем понятный экран с тарифом и оплатой — вместо пустых разделов.
  if (loggedIn && currentStore && headStore && ['paused', 'blocked', 'pending'].includes(headStore.access)) {
    return (
      <>
        {toast && <div className="toast">{toast}</div>}
        <AccessLockScreen
          store={currentStore}
          headStore={headStore}
          notify={notify}
          onUnlocked={() => { refresh(); notify('✅ Доступ открыт — добро пожаловать!') }}
          onLogout={logoutSeller}
        />
      </>
    )
  }

  // Вошёл, но магазина нет (регистрация не дошла до создания или это аккаунт владельца платформы):
  // вместо пустых разделов показываем понятный экран «создать магазин».
  if (loggedIn && !stores.length) {
    return (
      <>
        {toast && <div className="toast">{toast}</div>}
        <CreateStoreScreen
          login={profile?.login || ''}
          role={profile?.role || ''}
          pendingName={store.readPendingStore()?.name || shopName}
          onCreate={createMyStore}
          onLogout={logoutSeller}
        />
      </>
    )
  }


  const unread = notes.filter((n) => n.id > seenId).length

  const openBell = () => {
    const next = !bellOpen
    setBellOpen(next)
    if (!next) return
    const max = notes.reduce((m, n) => Math.max(m, n.id), 0)
    if (max > seenId) {
      setSeenId(max)
      try { localStorage.setItem(bellKey, String(max)) } catch { /* приватный режим */ }
    }
    // На сервере тоже отмечаем прочитанными — чтобы счётчик не возвращался
    // после входа с другого устройства и не дёргал звуком.
    store.markNotificationsRead().then((n) => {
      if (n > 0) setNotes((list) => list.map((x) => ({ ...x, read: true })))
    }).catch(() => {})
  }

  return (
    <>
      {toast && <div className="toast">{toast}</div>}
      {loggedIn && (
        <button
          type="button"
          className={`seller-bell ${bellOpen ? 'on' : ''}`}
          onClick={openBell}
          aria-label="Уведомления"
          aria-expanded={bellOpen}
          title="Уведомления"
        >
          🔔{unread > 0 && <span className="seller-bell-n">{unread}</span>}
        </button>
      )}
      {loggedIn && bellOpen && (
        <div className="seller-bell-panel" role="dialog" aria-label="Уведомления">
          <div className="seller-bell-head">
            <b>🔔 Уведомления</b>
            <button type="button" onClick={() => setBellOpen(false)} aria-label="Закрыть">✕</button>
          </div>
          <div className="seller-bell-list">
            {notes.length === 0 ? (
              <div className="seller-bell-empty">Пока пусто — здесь появится «Покупатель прислал чек» и новый заказ.</div>
            ) : (
              notes.map((n) => (
                <div key={n.id} className={`seller-bell-item ${n.id > seenId ? 'unread' : ''}`}>
                  <div className="seller-bell-title">{n.title}</div>
                  <div className="seller-bell-body">{n.body}</div>
                  <div className="seller-bell-date">{n.createdAt}</div>
                </div>
              ))
            )}
          </div>
          <div className="seller-bell-foot">Новые уведомления подсвечены — остальные вы уже видели.</div>
        </div>
      )}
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
          onAcceptOrder={acceptOrder}
          onStartDelivery={startDelivery}
          onDeleteOrder={deleteOrder}
          onSavePaymentMethods={savePaymentMethods}
          onAddPromo={addPromo}
          onTogglePromo={togglePromo}
          onDeletePromo={deletePromo}
          onUpdateZone={updateZone}
          onAddZone={addZone}
          onDeleteZone={deleteZone}
          onSaveSettings={saveSettings}
          onSaveDeliveryPrice={(id, price) => store.setStoreDeliveryPrice(id, price)}
          onSavePayment={(storeId, data) => store.saveStorePaymentDetails({ storeId, ...data })}
          headId={headId}
          stock={stockMap}
          stockMoves={stockMoves}
          onCreateBranch={createBranch}
          onSetStock={setStock}
          onStockDeltaBranch={stockDeltaBranch}
          onSetFlags={setFlags}
          onUploadPhoto={uploadPhoto}
          onRefresh={refresh}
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
  const [plan, setPlan] = useState('trial')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [reset, setReset] = useState(false)
  const [cities, setCities] = useState<string[]>(['Душанбе'])

  useEffect(() => {
    loadLocations().then((data) => {
      const list = citiesOf(data).map((c) => c.name)
      if (list.length) setCities(list)
    })
  }, [])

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
        const r = await store.registerSeller(login.trim(), password, fullName.trim(), phone.trim(), storeName.trim(), city, plan)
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
      <div className="au">
        <ResetPasswordPanel page="seller" defaultLogin={login} onBack={() => setReset(false)} />
      </div>
    )
  }

  return (
    <div className="au">
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <img className="au-logo" src="./bozortj-icon.png" alt="BozorTJ" />
        <h2>{mode === 'register' ? 'Создать магазин' : 'С возвращением'}</h2>
        <p>{mode === 'register' ? 'Магазин появится сразу после регистрации.' : 'Войдите в панель магазина BozorTJ.'}</p>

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
                  {cities.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label>Тариф</label>
              <PlanChips plan={plan} onPick={setPlan} />
            </div>
          </>
        )}

        <div className="field">
          <label>Логин магазина</label>
          <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="ваш логин" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </div>

        <div className="field">
          <label>Пароль</label>
          <PasswordInput value={password} onChange={setPassword} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
        </div>

        {msg && (
          <div className="note-box" style={msg.type === 'ok' ? { background: 'rgba(16,185,129,.16)', borderColor: 'rgba(16,185,129,.45)', color: '#b9f7dd' } : undefined}>
            {msg.text}
          </div>
        )}

        <button className="btn-primary au-go" type="submit" disabled={busy}>
          {busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Создать магазин'}
        </button>

        <div className="au-links">
          <button type="button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setMsg(null) }}>
            {mode === 'login' ? 'Регистрация' : 'Уже есть магазин'}
          </button>
          <button type="button" onClick={() => { setReset(true); setMsg(null) }}>Забыли пароль?</button>
        </div>
      </form>
    </div>
  )
}

/**
 * Чипы тарифов. Цены берём из базы (а не из демо-списка), поэтому «Пробный» показывается
 * по своей реальной цене: 0 — «бесплатно», больше нуля — сумма.
 */
function PlanChips({ plan, onPick }: { plan: string; onPick: (code: string) => void }) {
  const [plans, setPlans] = useState<store.PlanRow[]>([])
  useEffect(() => {
    let alive = true
    store.loadPlans().then((list) => {
      if (alive) setPlans(list.filter((x) => x.active))
    }).catch(() => { /* останется пусто — чипы просто не покажутся */ })
    return () => { alive = false }
  }, [])
  const trial = plans.find((x) => x.isTrial) || plans[0] || null
  const trialDays = trial?.days || 14
  const trialPrice = trial?.price ?? 0
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {plans.map((pl) => (
          <button
            type="button"
            key={pl.code}
            className={`chip-f ${plan === pl.code ? 'on' : ''}`}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderRadius: 14, padding: '10px 12px' }}
            onClick={() => onPick(pl.code)}
          >
            <span>{pl.name}</span>
            <b style={{ fontSize: 12 }}>{pl.price > 0 ? `${pl.price} с.` : 'бесплатно'}</b>
          </button>
        ))}
      </div>
      <small style={{ opacity: .65, fontSize: 11.5, marginTop: 6, display: 'block' }}>
        {trialPrice > 0
          ? `Пробный — ${trialPrice} с. за ${trialDays} дней. Платный тариф включится после подтверждения оплаты, а до этого магазин уже работает.`
          : `Пробный — ${trialDays} дней бесплатно. Платный тариф включится после подтверждения оплаты, а до этого магазин уже работает.`}
      </small>
    </>
  )
}

/**
 * Экран «магазина ещё нет».
 * Раньше в этом случае панель открывалась пустой: «Мой тариф», «Настройки» и товары
 * выглядели сломанными. Теперь магазин создаётся здесь же — с названием и тарифом,
 * которые выбрал продавец, и сразу попадает в список Парвиза.
 */
function CreateStoreScreen(p: {
  login: string
  role: string
  pendingName: string
  onCreate: (name: string, city: string, plan: string) => Promise<{ ok: boolean; error?: string }>
  onLogout: () => void
}) {
  const isOwner = p.role === 'super_admin' || p.role === 'admin'
  const [name, setName] = useState(p.pendingName && p.pendingName !== 'BozorTJ' ? p.pendingName : '')
  const [city, setCity] = useState('Душанбе')
  const [plan, setPlan] = useState('trial')
  const [cities, setCities] = useState<string[]>(['Душанбе'])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    loadLocations().then((data) => {
      const list = citiesOf(data).map((c) => c.name)
      if (list.length) setCities(list)
    })
  }, [])

  async function submit() {
    setMsg(null)
    if (name.trim().length < 2) {
      setMsg({ type: 'err', text: 'Напиши название магазина — минимум 2 символа.' })
      return
    }
    setBusy(true)
    const r = await p.onCreate(name.trim(), city, plan)
    setBusy(false)
    if (!r.ok) setMsg({ type: 'err', text: r.error || 'Не удалось создать магазин. Попробуй ещё раз.' })
  }

  return (
    <div className="au">
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <img className="au-logo" src="./bozortj-icon.png" alt="BozorTJ" />
        <h2>У аккаунта пока нет магазина</h2>
        <p>
          {p.login ? <>Ты вошёл как <b>@{p.login}</b>. </> : null}
          Магазин создаётся один раз — название и тариф можно поменять позже.
        </p>

        {isOwner && (
          <div className="note-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e3a8a' }}>
            Это аккаунт владельца платформы. Магазин появится и в админке — в разделе «Магазины».
            Для настоящего продавца лучше отдельный аккаунт.
          </div>
        )}

        <div className="field">
          <label>Название магазина</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Электроника Фараз" />
        </div>

        <div className="field">
          <label>Город</label>
          <select value={city} onChange={(e) => setCity(e.target.value)}>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        <div className="field">
          <label>Тариф</label>
          <PlanChips plan={plan} onPick={setPlan} />
        </div>

        {msg && (
          <div className="note-box" style={msg.type === 'ok' ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' } : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
            {msg.text}
          </div>
        )}

        <div className="login-actions">
          <button className="btn-primary au-go" type="submit" disabled={busy}>
            {busy ? 'Создаю магазин…' : 'Создать магазин'}
          </button>
          <button className="btn-alt" type="button" onClick={p.onLogout}>Выйти</button>
        </div>
      </form>
    </div>
  )
}

initTheme()

createRoot(document.getElementById('root')!).render(
  <LanguageGate>
    <SellerApp />
  </LanguageGate>,
)
hideBoot()

/** Короткий звук на уведомление (Web Audio, без файлов и без сети). */
function playBeep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 880
    gain.gain.value = 0.15
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    window.setTimeout(() => { osc.stop(); void ctx.close() }, 450)
  } catch { /* звук не критичен */ }
}
