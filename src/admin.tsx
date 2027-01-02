import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LanguageSwitch, useLang } from './components/lang'
import { APP_CONTACT, APP_OWNER, APP_VERSION, PRIVACY_URL, TERMS_URL } from './lib/legal'
import { Icon } from './icons'
import ThemeToggle from './components/theme-toggle'
import DesktopDownload from './components/desktop-download'
import { askConfirm } from './components/ask'
import type { Category, DemoOrder, Product, Promo, StatusKey, Store, Zone } from './data'
import { STATUS_FLOW, STATUS_LABELS, effPrice, fmt } from './data'
import LocationSheet from './components/location-sheet'
import { PhotoLibraryModal } from './components/photo-library'
import { formatAddress, type AddressValue } from './lib/locations'
import { SELLER_RULES } from './lib/rules'
import type { BranchInput, StockMove } from './store'
import * as store from './store'
import { checkReceipt, providerLabel, receiptAutoCheck } from './lib/receipt'
import { humanBytes } from './lib/image'
import { goToRole } from './lib/role'

const prettyCardNumber = store.prettyCardNumber

export const ACCESS_LABELS: Record<Store['access'], string> = {
  active: 'Доступ активен',
  trial: 'Пробный доступ',
  pending: 'Ждёт одобрения',
  paused: 'Пауза (не оплачено)',
  blocked: 'Заблокирован',
}

type AdminPage = 'dash' | 'products' | 'stock' | 'branches' | 'orders' | 'promos' | 'delivery' | 'couriers' | 'payments' | 'plan' | 'settings' | 'reviews'

interface AdminProps {
  shopName: string
  shopPhone: string
  products: Product[]
  orders: DemoOrder[]
  promos: Promo[]
  zones: Zone[]
  stores: Store[]
  categories: Category[]
  storeId: number
  onStoreChange: (id: number) => void
  onUpdateStore: (id: number, patch: Partial<Store>) => void
  notify: (msg: string) => void
  onViewShop: () => void
  onLogout: () => void
  onSaveProduct: (p: Product, isNew: boolean, stockByBranch?: Record<number, number>) => Promise<{ ok: boolean; error?: string } | void> | void
  onDeleteProduct: (id: number) => void
  onToggleProduct: (id: number) => void
  onStockDelta: (id: number, delta: number) => void
  onUpdateOrder: (id: number, patch: Partial<DemoOrder>) => void
  /** Продавец принял заказ (с доставщиком по умолчанию, если выбран). */
  onAcceptOrder: (id: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  /** Продавец начал сборку заказа. */
  onStartAssembly: (id: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  /** Заказ в доставке: через сколько минут прибудет. */
  onStartDelivery: (id: number, minutes: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  /** Отменить заказ навсегда (удаляется из базы). */
  onDeleteOrder: (id: number) => Promise<{ ok: boolean; error?: string }>
  onAddPromo: (p: Omit<Promo, 'id' | 'used'>) => void
  onTogglePromo: (id: number) => void
  onDeletePromo: (id: number) => void
  onUpdateZone: (z: Zone) => Promise<boolean> | boolean | void
  onAddZone: (z: Omit<Zone, 'id'>) => void
  onDeleteZone: (id: number) => void
  onSaveSettings: (name: string, phone: string, address: string, hours: string) => Promise<{ ok: boolean; error?: string } | void> | void
  /** Куда покупатель переводит деньги: карта/кошелёк магазина. */
  onSavePayment: (storeId: number, data: { bank: string; card: string; holder: string; phone: string; note: string }) => Promise<{ ok: boolean; error?: string }>
  /** Способы оплаты: при получении / онлайн-перевод. */
  onSavePaymentMethods: (storeId: number, cash: boolean, online: boolean) => Promise<{ ok: boolean; error?: string }>
  /** Доставка по умолчанию для магазина (её получают новые товары). */
  onSaveDeliveryPrice: (storeId: number, price: number) => Promise<{ ok: boolean; error?: string }>
  /** Соцсети магазина для чата из карточки товара. */
  onSaveSocials: (storeId: number, data: { whatsapp: string; facebook: string; instagram: string }) => Promise<{ ok: boolean; error?: string }>
  // ---- филиалы и склад (этап 3) ----
  headId: number
  stock: Record<number, Record<number, number>>
  stockMoves: StockMove[]
  onCreateBranch: (input: BranchInput) => Promise<{ ok: boolean; error?: string; storeId?: number; login?: string }>
  onSetStock: (productId: number, storeId: number, stock: number) => Promise<{ ok: boolean; error?: string }>
  onStockDeltaBranch: (productId: number, storeId: number, delta: number) => Promise<{ ok: boolean; error?: string }>
  onSetFlags: (storeId: number, flags: { showBranches?: boolean; acceptBranchOrders?: boolean }) => void
  onUploadPhoto: (file: File) => Promise<{ ok: boolean; url?: string; error?: string; bytes?: number }>
  onRefresh: () => void
}

const PAGE_TITLES: Record<AdminPage, { title: string; sub: string }> = {
  dash: { title: 'Обзор магазина', sub: 'Главные цифры и последние заказы' },
  products: { title: 'Товары', sub: 'Добавляй товар, фото, цену и скидку — он сразу появится в магазине' },
  orders: { title: 'Заказы', sub: 'Принимай заказы и меняй статусы — покупатель увидит изменения' },
  promos: { title: 'Акции и промокоды', sub: 'Скидки для покупателей без помощи программиста' },
  stock: { title: 'Склад', sub: 'Остатки каждого товара по филиалам: видно, что есть и чего не хватает' },
  branches: { title: 'Филиалы', sub: 'Свой логин и пароль у каждого филиала — и общая сеть магазинов' },
  delivery: { title: 'Доставка', sub: 'Города Таджикистана, стоимость и бесплатная доставка от суммы' },
  couriers: { title: 'Доставщики', sub: 'Кто везёт заказы: имя, телефон, мессенджер, способ, машина и цены' },
  plan: { title: 'Мой тариф', sub: 'Текущий тариф, сколько дней осталось и как продлить' },
  payments: { title: 'Оплата и реквизиты', sub: 'Как покупатель платит за заказ: способы оплаты и ваша карта' },
  settings: { title: 'Настройки магазина', sub: 'Название, телефон и контакты — видно в магазине' },
  reviews: { title: 'Отзывы покупателей', sub: 'Что пишут о ваших товарах — и ваш ответ покупателю' },
}

/** Сеть магазина: головной первым, дальше филиалы. */
const chainOf = (p: { stores: Store[]; headId: number }) => {
  const head = p.stores.find((s) => s.id === p.headId)
  const branches = p.stores.filter((s) => s.parentId === p.headId)
  const rest = p.stores.filter((s) => s.id !== p.headId && s.parentId !== p.headId)
  return [...(head ? [head] : []), ...branches, ...rest]
}

const catName = (slug: string, list: Category[]) => list.find((c) => c.slug === slug)?.name || slug
const payMethodLabel = (m: DemoOrder['paymentMethod']) => (m === 'cash' ? 'При получении' : 'Онлайн (чек)')
const payStatusLabel = (s: DemoOrder['paymentStatus']) =>
  s === 'paid' ? '✓ Оплачен' : s === 'underpaid' ? '⚠ Недоплата' : s === 'pending' ? '⏳ Ждём оплату' : s === 'refunded' ? '↩ Возвращён' : 'Не оплачен'

export default function Admin(props: AdminProps) {
  const [page, setPage] = useState<AdminPage>('dash')
  const [sideOpen, setSideOpen] = useState(false)
  const [globalQuery, setGlobalQuery] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null)
  const [editing, setEditing] = useState<Product | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const { products, orders, promos, zones } = props

  /** «Обновить»: сбрасываем кэш и перечитываем данные без перезагрузки страницы. */
  async function reloadNow() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await store.forceRefresh()
      await Promise.resolve(props.onRefresh())
      props.notify('🔄 Данные обновлены')
    } catch {
      props.notify('⚠️ Не удалось обновить — проверьте интернет')
    } finally {
      setTimeout(() => setRefreshing(false), 500)
    }
  }
  const selectedStore = props.stores.find((s) => s.id === props.storeId) || props.stores[0]
  const storeProducts = useMemo(
    () => products.filter((p) => p.storeId === selectedStore?.id),
    [products, selectedStore?.id],
  )
  // Заказы своей сети (этап 4): головной магазин видит и заказы филиалов,
  // поэтому список берём как есть — его уже отфильтровал сервер (get_chain_orders).
  const sellerOrders = useMemo<DemoOrder[]>(() => [...orders].sort((a, b) => b.number - a.number), [orders])

  const newCount = sellerOrders.filter((o) => o.status === 'new').length
  // Продажи считаются только по завершённым заказам (покупатель подтвердил получение).
  const revenue = sellerOrders.filter((o) => o.status === 'delivered').reduce((s, o) => s + o.total, 0)
  const doneCount = sellerOrders.filter((o) => o.status === 'delivered').length
  const lowStock = storeProducts.filter((p) => p.active && p.stock <= 5)
  const topProducts = [...storeProducts].sort((a, b) => b.sales - a.sales).slice(0, 5)

  // ============ Аналитика магазина: период, доход по дням, топ товаров, филиалы, города ============
  const [anaPeriod, setAnaPeriod] = useState<7 | 30 | 90 | 0>(30)
  const DAY = 86_400_000
  const anaDayKey = (date: string) => {
    const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(date || '')
    return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
  }
  const anaCutoff = anaPeriod ? Date.now() - anaPeriod * DAY : 0
  const anaOrders = sellerOrders.filter((o) => {
    if (o.status === 'cancelled') return false
    const key = anaDayKey(o.date)
    if (!key) return false
    return new Date(key + 'T00:00:00').getTime() >= anaCutoff
  })
  const anaDelivered = anaOrders.filter((o) => o.status === 'delivered')
  const anaRevenue = anaDelivered.reduce((s, o) => s + o.total, 0)
  const anaAvg = anaDelivered.length ? anaRevenue / anaDelivered.length : 0
  // Чистый прибыль: (цена продажи − себестоимость) × количество по завершённым заказам.
  const anaCost = anaDelivered.reduce(
    (s, o) => s + o.items.reduce((cs, it) => cs + (storeProducts.find((x) => x.id === it.productId)?.costPrice ?? 0) * it.qty, 0),
    0,
  )
  const anaProfit = Math.round((anaRevenue - anaCost) * 100) / 100
  // Доход по дням: последние 14 дней выбранного периода, включая пустые дни.
  const anaByDay = new Map<string, number>()
  for (const o of anaDelivered) {
    const key = anaDayKey(o.date)
    if (key) anaByDay.set(key, (anaByDay.get(key) || 0) + o.total)
  }
  const anaDays: { key: string; label: string; total: number }[] = []
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * DAY)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    anaDays.push({ key, label: `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`, total: anaByDay.get(key) || 0 })
  }
  const anaDayMax = Math.max(1, ...anaDays.map((d) => d.total))
  // Топ товаров по выручке за период.
  const anaProdMap = new Map<number, { name: string; qty: number; sum: number }>()
  for (const o of anaDelivered) {
    for (const it of o.items) {
      const cur = anaProdMap.get(it.productId) || { name: it.name, qty: 0, sum: 0 }
      cur.qty += it.qty
      cur.sum += it.price * it.qty
      anaProdMap.set(it.productId, cur)
    }
  }
  const anaTopProducts = [...anaProdMap.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.sum - a.sum).slice(0, 5)
  const anaTopMax = Math.max(1, ...anaTopProducts.map((p) => p.sum))
  // По филиалам и по городам.
  const anaBranchMap = new Map<number, number>()
  for (const o of anaDelivered) anaBranchMap.set(o.store_id, (anaBranchMap.get(o.store_id) || 0) + o.total)
  const anaBranches = [...anaBranchMap.entries()]
    .map(([id, sum]) => ({ id, name: props.stores.find((s) => s.id === id)?.name || `Филиал №${id}`, sum }))
    .sort((a, b) => b.sum - a.sum).slice(0, 5)
  const anaBranchMax = Math.max(1, ...anaBranches.map((b) => b.sum))
  const anaCityMap = new Map<string, { count: number; sum: number }>()
  for (const o of anaOrders) {
    const cur = anaCityMap.get(o.city) || { count: 0, sum: 0 }
    cur.count += 1
    cur.sum += o.status === 'delivered' ? o.total : 0
    anaCityMap.set(o.city, cur)
  }
  const anaCities = [...anaCityMap.entries()].map(([city, v]) => ({ city, ...v })).sort((a, b) => b.count - a.count).slice(0, 5)
  const anaCityMax = Math.max(1, ...anaCities.map((c) => c.count))
  const anaCash = anaOrders.filter((o) => o.paymentMethod === 'cash').length
  const anaOnline = anaOrders.filter((o) => o.paymentMethod === 'online_pending').length
  const maxSales = topProducts[0]?.sales || 1
  const selectedOrder = sellerOrders.find((o) => o.id === selectedOrderId) || orders.find((o) => o.id === selectedOrderId) || null

  const nav: { key: AdminPage; icon: string; label: string; badge?: number }[] = [
    { key: 'dash', icon: '📊', label: 'Обзор' },
    { key: 'products', icon: '📦', label: 'Товары' },
    { key: 'stock', icon: '📊', label: 'Склад' },
    { key: 'branches', icon: '🏬', label: 'Филиалы' },
    { key: 'orders', icon: '🛒', label: 'Заказы', badge: newCount },
    { key: 'promos', icon: '🎁', label: 'Акции и промокоды' },
    { key: 'delivery', icon: '🚚', label: 'Доставка' },
    { key: 'couriers', icon: '🛵', label: 'Доставщики' },
    { key: 'payments', icon: '💳', label: 'Оплата' },
    { key: 'plan', icon: '💳', label: 'Мой тариф' },
    { key: 'reviews', icon: '⭐', label: 'Отзывы' },
    { key: 'settings', icon: '⚙️', label: 'Настройки' },
  ]

  return (
    <div className="admin-shell">
      {sideOpen && <div className="side-backdrop" onClick={() => setSideOpen(false)} />}
      <aside className={`admin-side ${sideOpen ? 'open' : ''}`}>
        <div className="logo"><img className="side-icon" src="./bozortj-icon.png" alt="" />{(() => { const m = props.shopName.match(/^(.*?)(TJ|ТЈ)$/i); return m ? <>{m[1]}<b>{m[2]}</b></> : props.shopName })()}<small>Панель магазина</small></div>
        <nav className="side-nav">
          {nav.map((n) => (
            <button key={n.key} className={page === n.key ? 'on' : ''} onClick={() => { setPage(n.key); setSideOpen(false) }}>
              <Icon e={n.icon} /> {n.label}
              {n.badge != null && n.badge > 0 && <span className="cnt">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <div className="side-user">
          <div className="ava">В</div>
          <div><b>Владелец</b><span>Главный админ</span></div>
          <button className="logout-btn" title="Выйти из панели" aria-label="Выйти из панели" onClick={props.onLogout}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>
      </aside>

      <main className="admin-main">
        {selectedStore && (
          <div className="store-bar">
            <span className="sb-ava" style={{ background: `${selectedStore.color}26` }}>{selectedStore.emoji}</span>
            <div>
              <b>{selectedStore.name}</b>{' '}
              <span className={`pill ${selectedStore.type === 'shop' ? 'accepted' : 'delivering'}`}>{selectedStore.type === 'shop' ? 'Магазин' : 'Услуга'}</span>{' '}
              <span className={`pill access-${selectedStore.access}`}>{ACCESS_LABELS[selectedStore.access]}</span>
              <div className="sb-sub">
                📍 {selectedStore.city} · доступ оплачен до {selectedStore.paidUntil} · тариф «{selectedStore.plan}» · комиссия BozorTJ {selectedStore.commission}%
              </div>
            </div>
            <select value={selectedStore.id} onChange={(e) => props.onStoreChange(Number(e.target.value))} title="Демо: зайти от имени другого магазина">
              {props.stores.map((s) => (
                <option key={s.id} value={s.id}>{s.emoji} {s.name} — {s.city}</option>
              ))}
            </select>
          </div>
        )}
        <div className="admin-top">
          <button className="menu-btn" onClick={() => setSideOpen(true)} title="Меню" aria-label="Меню">
            <Icon e='📊' />
          </button>
          <div>
            <h1>{PAGE_TITLES[page].title}</h1>
            <div className="sub">{PAGE_TITLES[page].sub}</div>
          </div>
          <div className="top-search">
            <span>🔍</span>
            <input placeholder="Поиск по товарам и заказам…" value={globalQuery} onChange={(e) => setGlobalQuery(e.target.value)} />
          </div>
          <button
            className={`btn-view-shop refresh-btn ${refreshing ? 'busy' : ''}`}
            onClick={reloadNow}
            disabled={refreshing}
            title="Перечитать товары, заказы и остатки без перезагрузки страницы"
          >
            {refreshing ? '⏳ Обновляем…' : '🔄 Обновить'}
          </button>
          <ThemeToggle />
          <NotificationsBell />
          <button className="btn-view-shop" onClick={props.onViewShop}>👁 Посмотреть магазин</button>
          {page === 'products' && (
            <button className="btn-add" onClick={() => { setEditing(null); setShowForm(true) }}>＋ Добавить товар</button>
          )}
        </div>

        {page === 'dash' && (
          <>
            <div className="stat-row">
              <div className="stat-card">
                <div className="ic" style={{ background: '#dcfce7' }}>💰</div>
                <div className="sv">{fmt(revenue)} с.</div>
                <div className="sl">Выручка по завершённым</div>
                <div className="sd">▲ {doneCount} завершённых заказов</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#dbeafe' }}>🛒</div>
                <div className="sv">{sellerOrders.length}</div>
                <div className="sl">Всего заказов</div>
                <div className="sd">за всё время</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#fee2e2' }}>🔔</div>
                <div className="sv">{newCount}</div>
                <div className="sl">Новые заказы</div>
                <div className={`sd ${newCount > 0 ? 'bad' : ''}`}>{newCount > 0 ? 'нужно принять!' : 'все обработаны ✓'}</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#f3e8ff' }}>📦</div>
                <div className="sv">{storeProducts.filter((p) => p.active).length}</div>
                <div className="sl">Товаров в магазине</div>
                <div className="sd bad" style={{ color: lowStock.length ? '#d97706' : '#16a34a' }}>{lowStock.length ? `заканчиваются: ${lowStock.length} шт` : 'остатков хватает ✓'}</div>
              </div>
            </div>

            {/* ============ Аналитика магазина ============ */}
            <div className="panel ana-panel">
              <div className="ana-head">
                <h3>📈 Аналитика магазина</h3>
                <div className="ana-chips">
                  {([7, 30, 90, 0] as const).map((p) => (
                    <button key={p} className={`chip-f ${anaPeriod === p ? 'on' : ''}`} onClick={() => setAnaPeriod(p)}>
                      {p === 0 ? 'Всё время' : `${p} дней`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="panel-sub">{anaPeriod === 0 ? 'За всё время' : `За последние ${anaPeriod} дней`} · доход считается только по завершённым заказам</div>

              <div className="stat-row ana-mini">
                <div className="stat-card"><div className="ic" style={{ background: '#dcfce7' }}>💰</div><div className="sv">{fmt(anaRevenue)} с.</div><div className="sl">Доход за период</div></div>
                <div className="stat-card"><div className="ic" style={{ background: '#dbeafe' }}>🧾</div><div className="sv">{anaAvg > 0 ? fmt(Math.round(anaAvg)) : 0} с.</div><div className="sl">Средний чек</div></div>
                <div className="stat-card"><div className="ic" style={{ background: '#ede9fe' }}>🛒</div><div className="sv">{anaDelivered.length}</div><div className="sl">Завершённых заказов</div></div>
                <div className="stat-card">
                  <div className="ic" style={{ background: anaProfit < 0 ? '#fee2e2' : '#d1fae5' }}>{anaProfit < 0 ? '📉' : '📈'}</div>
                  <div className="sv" style={anaProfit < 0 ? { color: '#b91c1c' } : undefined}>{fmt(anaProfit)} с.</div>
                  <div className="sl">Чистый прибыль</div>
                  <div className={`sd ${anaProfit < 0 ? 'bad' : ''}`}>
                    {anaCost > 0 ? `доход − себестоимость ${fmt(anaCost)} с.` : 'укажите себестоимость у товара'}
                  </div>
                </div>
                <div className="stat-card"><div className="ic" style={{ background: '#ffedd5' }}>💳</div><div className="sv">{anaOnline} / {anaCash}</div><div className="sl">Онлайн / наличные</div></div>
              </div>

              <div className="ana-grid">
                <div className="ana-col">
                  <h4>📅 Доход по дням</h4>
                  <div className="nv-bars ana-bars">
                    {anaDays.map((d) => (
                      <div key={d.key} title={`${d.label}: ${fmt(d.total)} с.`}>
                        <i style={{ height: `${Math.max(3, (d.total / anaDayMax) * 100)}%` }} />
                        <span>{d.total > 0 ? fmt(d.total) : ''}</span>
                        <em>{d.label}</em>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="ana-col">
                  <h4>🏆 Топ товаров по выручке</h4>
                  {anaTopProducts.length === 0 && <p className="muted">Пока нет завершённых заказов за период.</p>}
                  {anaTopProducts.map((p) => (
                    <div className="bar-row" key={p.id}>
                      <span className="bl" title={p.name}>{p.name}</span>
                      <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(6, (p.sum / anaTopMax) * 100)}%` }} /></span>
                      <span className="bv">{fmt(p.sum)} с. · {p.qty} шт</span>
                    </div>
                  ))}
                </div>
                <div className="ana-col">
                  <h4>🏬 По филиалам</h4>
                  {anaBranches.length === 0 && <p className="muted">Нет данных за период.</p>}
                  {anaBranches.map((b) => (
                    <div className="bar-row" key={b.id}>
                      <span className="bl" title={b.name}>{b.name}</span>
                      <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(6, (b.sum / anaBranchMax) * 100)}%` }} /></span>
                      <span className="bv">{fmt(b.sum)} с.</span>
                    </div>
                  ))}
                </div>
                <div className="ana-col">
                  <h4>📍 По городам</h4>
                  {anaCities.length === 0 && <p className="muted">Нет заказов за период.</p>}
                  {anaCities.map((c) => (
                    <div className="bar-row" key={c.city}>
                      <span className="bl">{c.city}</span>
                      <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(6, (c.count / anaCityMax) * 100)}%` }} /></span>
                      <span className="bv">{c.count} зак. · {fmt(c.sum)} с.</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Программа для Windows — прямо на главном экране магазина. */}
            <DesktopDownload />

            <div className="dash-grid">
              <div className="panel">
                <h3>🕒 Последние заказы</h3>
                <div className="panel-sub">Нажми на заказ, чтобы открыть детали</div>
                <table className="tbl">
                  <thead><tr><th>Заказ</th><th>Покупатель</th><th>Сумма</th><th>Статус</th></tr></thead>
                  <tbody>
                    {[...sellerOrders].sort((a, b) => b.number - a.number).slice(0, 5).map((o) => (
                      <tr key={o.id} className="clickable" onClick={() => { setSelectedOrderId(o.id); setPage('orders') }}>
                        <td><b>№ {o.number}</b><div className="muted">{o.date}</div></td>
                        <td>{o.customer}<div className="muted">{o.city}</div></td>
                        <td><b>{fmt(o.total)} с.</b></td>
                        <td><span className={`pill ${o.status}`}>{STATUS_LABELS[o.status]}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button className="btn-view-shop" style={{ marginTop: 12 }} onClick={() => setPage('orders')}>Все заказы →</button>
              </div>

              <div>
                <div className="panel">
                  <h3>🏆 Топ продаж</h3>
                  <div className="panel-sub">По количеству продаж товара</div>
                  {topProducts.map((p) => (
                    <div className="bar-row" key={p.id}>
                      <span className="bl" title={p.name}>{p.name}</span>
                      <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(6, (p.sales / maxSales) * 100)}%` }} /></span>
                      <span className="bv">{p.sales} шт</span>
                    </div>
                  ))}
                </div>
                <div className="panel">
                  <h3>⚠️ Заканчивается на складе</h3>
                  <div className="panel-sub">Покупатель перестанет видеть товар, когда он закончится</div>
                  {lowStock.length === 0 && <p style={{ fontSize: 13, color: '#16a34a', fontWeight: 700 }}>✓ Все товары в достатке</p>}
                  {lowStock.map((p) => (
                    <div className="low-item" key={p.id}>
                      <img src={p.image} alt="" />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>{p.name}</div>
                        <div className="rem" style={{ margin: 0 }}>{p.stock === 0 ? 'закончился!' : ''}</div>
                      </div>
                      <span className="rem">{p.stock === 0 ? '0 шт' : `осталось ${p.stock} шт`}</span>
                      <button className="icon-act" title="+10 на склад" onClick={() => props.onStockDelta(p.id, 10)}>＋</button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {page === 'products' && (
          <ProductsPage
            products={storeProducts}
            categories={props.categories}
            query={globalQuery}
            notify={props.notify}
            onAdd={() => { setEditing(null); setShowForm(true) }}
            onEdit={(p) => { setEditing(p); setShowForm(true) }}
            onDelete={props.onDeleteProduct}
            onToggle={props.onToggleProduct}
            onStockDelta={props.onStockDelta}
            stock={props.stock}
            chain={chainOf(props)}
          />
        )}

        {page === 'stock' && (
          <StockPage
            // склад — по всей сети: товары головного магазина тоже раскладываются по филиалам
            products={props.products}
            chain={chainOf(props)}
            stock={props.stock}
            moves={props.stockMoves}
            storeId={selectedStore?.id ?? props.headId}
            notify={props.notify}
            onSetStock={props.onSetStock}
            onDelta={props.onStockDeltaBranch}
            onAddProduct={() => { setEditing(null); setShowForm(true) }}
          />
        )}

        {page === 'branches' && selectedStore && (
          <BranchesPage
            chain={chainOf(props)}
            headId={props.headId}
            currentStoreId={selectedStore.id}
            products={props.products}
            notify={props.notify}
            onCreateBranch={props.onCreateBranch}
            onSetFlags={props.onSetFlags}
            onRefresh={props.onRefresh}
            onOpenStore={(id) => props.onStoreChange(id)}
          />
        )}

        {page === 'plan' && selectedStore && (
          <PlanPage store={selectedStore} headStore={chainOf(props).find((s) => s.id === props.headId) || selectedStore} notify={props.notify} />
        )}

        {page === 'orders' && (
          <OrdersPage
            orders={sellerOrders}
            stores={chainOf(props)}
            query={globalQuery}
            onOpen={(id) => setSelectedOrderId(id)}
          />
        )}

        {page === 'promos' && (
          <PromosPage promos={promos} notify={props.notify} onAdd={props.onAddPromo} onToggle={props.onTogglePromo} onDelete={props.onDeletePromo} />
        )}

        {page === 'delivery' && (
          <DeliveryPage
            zones={zones}
            notify={props.notify}
            onUpdate={props.onUpdateZone}
            onAdd={props.onAddZone}
            onDelete={props.onDeleteZone}
            store={selectedStore || null}
            onSaveDefaultDelivery={props.onSaveDeliveryPrice}
          />
        )}

        {page === 'couriers' && selectedStore && (
          <CouriersPage
            key={`cour-${selectedStore.id}`}
            storeId={selectedStore.id}
            notify={props.notify}
          />
        )}

        {page === 'payments' && selectedStore && (
          <PaymentsPage
            key={`pay-${selectedStore.id}`}
            store={selectedStore}
            notify={props.notify}
            onSavePayment={props.onSavePayment}
            onSaveMethods={props.onSavePaymentMethods}
          />
        )}

        {page === 'reviews' && selectedStore && (
          <SellerReviewsPage key={`rev-${selectedStore.id}`} notify={props.notify} />
        )}

        {page === 'settings' && selectedStore && (
          <SettingsPage
            key={selectedStore.id}
            store={selectedStore}
            notify={props.notify}
            onSave={(name, phone, address, hours) => props.onSaveSettings(name, phone, address, hours)}
            onSaveSocials={props.onSaveSocials}
          />
        )}
      </main>

      {showForm && selectedStore && (
        <ProductFormModal
          initial={editing}
          categories={props.categories}
          notify={props.notify}
          chain={chainOf(props)}
          defaultStoreId={selectedStore.id}
          initialStock={editing ? props.stock[editing.id] || {} : {}}
          onUploadPhoto={props.onUploadPhoto}
          onClose={() => setShowForm(false)}
          onSave={(p, isNew, stockByBranch) =>
            Promise.resolve(
              props.onSaveProduct({ ...p, storeId: isNew ? selectedStore.id : p.storeId || selectedStore.id }, isNew, stockByBranch),
            )
          }
        />
      )}

      {selectedOrder && (
        <OrderDetailModal
          order={selectedOrder}
          branchName={chainOf(props).find((s) => s.id === selectedOrder.store_id)?.name || ''}
          notify={props.notify}
          onClose={() => setSelectedOrderId(null)}
          onUpdate={(patch) => props.onUpdateOrder(selectedOrder.id, patch)}
          onAccept={props.onAcceptOrder}
          onAssemble={props.onStartAssembly}
          onDeliver={props.onStartDelivery}
          onDelete={props.onDeleteOrder}
        />
      )}
    </div>
  )
}

/* ---------------- Товары ---------------- */

function ProductsPage(p: {
  products: Product[]; categories: Category[]; query: string; notify: (m: string) => void
  onAdd: () => void; onEdit: (prod: Product) => void; onDelete: (id: number) => void
  onToggle: (id: number) => void; onStockDelta: (id: number, d: number) => void
  stock: Record<number, Record<number, number>>
  chain: Store[]
}) {
  const [cat, setCat] = useState('all')
  const [onlySale, setOnlySale] = useState(false)
  const filtered = p.products.filter((x) =>
    (cat === 'all' || x.category === cat) &&
    (!onlySale || x.discount > 0) &&
    (`${x.name} ${x.brand} ${x.sku}`.toLowerCase().includes(p.query.trim().toLowerCase())),
  )
  return (
    <div className="panel">
      <div className="toolbar">
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          {p.categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
        <button className={`chip-f ${onlySale ? 'on' : ''}`} onClick={() => setOnlySale(!onlySale)}>🔥 Только со скидкой</button>
        <span style={{ fontSize: 13, color: '#64748b', fontWeight: 600 }}>Показано: {filtered.length} из {p.products.length}</span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tbl">
          <thead>
            <tr><th>Товар</th><th>Категория</th><th>Цена</th><th>Скидка</th><th>Остаток</th><th>Показ</th><th>Действия</th></tr>
          </thead>
          <tbody>
            {filtered.map((x) => (
              <tr key={x.id} style={{ opacity: x.active ? 1 : 0.55 }}>
                <td>
                  <div className="t-prod">
                    <img src={x.image} alt="" />
                    <div>{x.name}<small>{x.brand} · арт. {x.sku}</small></div>
                  </div>
                </td>
                <td className="muted">{catName(x.category, p.categories)}</td>
                <td>
                  <b>{fmt(effPrice(x))} с.</b>
                  {x.discount > 0 && <div className="strike">{fmt(x.price)} с.</div>}
                </td>
                <td>{x.discount > 0 ? <span className="pill sale">−{x.discount}%{x.discountEnd ? <span style={{ fontWeight: 600 }}>до {x.discountEnd}</span> : null}</span> : <span className="muted">—</span>}</td>
                <td>
                  <span className={`pill ${x.stock === 0 ? 'stock-out' : x.stock <= 5 ? 'stock-low' : 'stock-ok'}`}>{x.stock} шт</span>
                  <button className="icon-act" style={{ marginLeft: 6, width: 27, height: 27, fontSize: 13 }} title="+10 на склад" onClick={() => { p.onStockDelta(x.id, 10); p.notify('📥 Остаток увеличен на 10 шт') }}>＋</button>
                  <div className="stock-mini">
                    {p.chain.map((b) => {
                      const qty = p.stock[x.id]?.[b.id] ?? 0
                      return <span key={b.id} className={qty > 0 ? '' : 'zero'} title={`${b.name}: ${qty} шт`}>{b.isBranch ? '🏬' : '🏪'} {qty}</span>
                    })}
                  </div>
                </td>
                <td><button className={`toggle ${x.active ? 'on' : ''}`} title={x.active ? 'Показывается в магазине' : 'Скрыт из магазина'} onClick={() => p.onToggle(x.id)} /></td>
                <td>
                  <div className="row-actions">
                    <button className="icon-act" title="Изменить" onClick={() => p.onEdit(x)}>✏️</button>
                    <button className="icon-act danger" title="Удалить" onClick={async () => { if (await askConfirm('Удалить этот товар?')) { p.onDelete(x.id); p.notify('🗑 Товар удалён (дизайн)') } }}>🗑</button>
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={7} style={{ textAlign: 'center', color: '#64748b', padding: '26px 0' }}>Товаров не нашлось. Нажми «＋ Добавить товар».</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function blankProduct(): Product {
  return {
    id: 0, name: '', brand: '', sku: '', category: 'elektronika', storeId: 1, price: 0, discount: 0, discountEnd: '',
    stock: 10, image: '', images: [], rating: 5, reviews: 0, sales: 0, description: '', specs: {}, active: true, costPrice: 0,
  }
}

function ProductFormModal(p: {
  initial: Product | null; categories: Category[]; notify: (m: string) => void
  chain: Store[]; defaultStoreId: number
  initialStock: Record<number, number>
  onUploadPhoto: (file: File) => Promise<{ ok: boolean; url?: string; error?: string; bytes?: number }>
  onClose: () => void
  onSave: (prod: Product, isNew: boolean, stockByBranch: Record<number, number>) => Promise<{ ok: boolean; error?: string } | void>
}) {
  const isNew = !p.initial
  // остаток по каждому филиалу (склад обязателен)
  const [stockByBranch, setStockByBranch] = useState<Record<number, number>>(() => {
    if (p.initial) {
      const base: Record<number, number> = {}
      for (const b of p.chain) base[b.id] = Number(p.initialStock?.[b.id] ?? 0)
      if (!Object.values(base).some((v) => v > 0)) base[p.defaultStoreId] = Number(p.initial?.stock ?? 0)
      return base
    }
    return { [p.defaultStoreId]: 0 }
  })
  const [uploading, setUploading] = useState(false)
  const [d, setD] = useState<Product>(() => (p.initial ? { ...p.initial, images: [...p.initial.images] } : blankProduct()))
  const [specsText, setSpecsText] = useState(() =>
    p.initial ? Object.entries(p.initial.specs).map(([k, v]) => `${k}: ${v}`).join('\n') : 'Экран: \nПамять: \nКамера: ',
  )
  // Доставка: по умолчанию подставляем настройку магазина, продавец может поменять.
  const storeDefaultDelivery = Number(p.chain.find((b) => b.id === p.defaultStoreId)?.deliveryPrice || 0)
  const [delivery, setDelivery] = useState<string>(() =>
    String(p.initial?.deliveryPrice ?? storeDefaultDelivery ?? 0),
  )
  const [library, setLibrary] = useState(false)
  const [removedPhotos, setRemovedPhotos] = useState<string[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const set = (patch: Partial<Product>) => setD((prev) => ({ ...prev, ...patch }))

  async function onFiles(files: FileList | null) {
    if (!files || !files.length) return
    setUploading(true)
    for (const file of Array.from(files)) {
      const res = await p.onUploadPhoto(file)
      if (res.ok && res.url) {
        const url = res.url
        setD((prev) => ({ ...prev, images: [...prev.images, url], image: prev.image || url }))
        if (res.bytes) p.notify(`🖼 Фото сжато до ${humanBytes(res.bytes)} и загружено`)
      } else {
        // без сервера (демо) — хотя бы превью
        const preview = await new Promise<string>((resolve) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.readAsDataURL(file)
        })
        setD((prev) => ({ ...prev, images: [...prev.images, preview], image: prev.image || preview }))
        p.notify(`⚠️ ${res.error || 'Фото не загрузилось — попробуйте ещё раз'}`)
      }
    }
    setUploading(false)
    p.notify('🖼 Фото добавлено')
  }

  async function save() {
    setError('')
    if (!d.name.trim()) return setError('Заполни название товара.')
    if (!(d.price > 0)) return setError('Укажи цену больше нуля.')
    if (!p.chain.length) return setError('У магазина нет ни одного склада — обнови страницу.')
    if (!p.initial && Object.values(stockByBranch).every((v) => !(v > 0))) {
      return setError('Укажи остаток хотя бы в одном филиале — без склада товар не продаётся.')
    }
    const specs: Record<string, string> = {}
    specsText.split('\n').forEach((line) => {
      const idx = line.indexOf(':')
      if (idx > 0) specs[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
    })
    const totalStock = Object.values(stockByBranch).reduce((sum, v) => sum + Math.max(0, Number(v) || 0), 0)
    setSaving(true)
    const res = await p.onSave(
      {
        ...d,
        name: d.name.trim(),
        images: d.images.length ? d.images : d.image ? [d.image] : [],
        image: d.images[0] || d.image,
        specs,
        stock: totalStock,
        deliveryPrice: Math.max(0, Number(delivery) || 0),
      },
      isNew,
      stockByBranch,
    )
    setSaving(false)
    if (res && res.ok === false) {
      setError(res.error || 'Товар не сохранился. Попробуй ещё раз.')
      return
    }
    if (removedPhotos.length) void store.deleteFilesByUrls(removedPhotos)
    p.notify(isNew ? '✅ Товар добавлен — он уже в магазине!' : '✅ Товар обновлён')
    p.onClose()
  }

  const eff = d.discount > 0 && d.price > 0 ? Math.round(d.price * (1 - d.discount / 100)) : null

  return (
    <div className="modal-bg" onClick={p.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{isNew ? '＋ Новый товар' : '✏️ Изменить товар'}</h2>
            <p>Поля со скидкой: процент и дата окончания — покупатель увидит цену и плашку «−%»</p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>

        <div className="field" style={{ margin: '10px 0 12px' }}>
          <label>Фото товара</label>
          <label className="photo-drop">
            <input type="file" accept="image/*" multiple hidden disabled={uploading} onChange={(e) => onFiles(e.target.files)} />
            <div className="big">{uploading ? '⏳' : '🖼️'}</div>
            <b>{uploading ? 'Сжимаем и загружаем фото…' : 'Нажми и загрузи фото с телефона или компьютера'}</b>
            <span>можно несколько · первое фото — главное · фото сжимаются автоматически, место в хранилище не тратится</span>
          </label>
          <div style={{ display: 'flex', gap: 8, marginTop: 9, flexWrap: 'wrap' }}>
            <button type="button" className="btn-view-shop" onClick={() => setLibrary(true)}>
              🗂 Выбрать из коллекции фото
            </button>
            <span style={{ alignSelf: 'center', fontSize: 12, color: 'var(--gray)' }}>
              готовые фото техники, одежды, мебели — без загрузки
            </span>
          </div>
          {d.images.length > 0 && (
            <div className="photo-previews">
              {d.images.map((im, i) => (
                <span className="pp" key={i}>
                  <img src={im} alt="" />
                  <button
                    type="button"
                    onClick={() => {
                      const target = d.images[i]
                      if (target && target.includes('/storage/v1/object/')) setRemovedPhotos((prev) => [...prev, target])
                      setD((prev) => ({ ...prev, images: prev.images.filter((_, x) => x !== i), image: prev.images.find((_, x) => x !== i) || '' }))
                    }}
                  >✕</button>
                  {i === 0 && <span style={{ position: 'absolute', bottom: -6, left: 0, right: 0, textAlign: 'center', fontSize: 9.5, fontWeight: 800, color: '#2563eb' }}>ГЛАВНОЕ</span>}
                </span>
              ))}
            </div>
          )}
          <div className="hint">Ссылку на фото вставлять не нужно: только файл или готовое фото из коллекции. Каждое фото уменьшается до ~1000 px и ~110 КБ.</div>
        </div>

        <div className="form-grid">
          <div className="field full">
            <label>Название товара</label>
            <input placeholder="Кроссовки, куртка, смартфон, кофе…" value={d.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="field">
            <label>Бренд</label>
            <input placeholder="Samsung, Apple, Xiaomi…" value={d.brand} onChange={(e) => set({ brand: e.target.value })} />
          </div>
          <div className="field">
            <label>Категория</label>
            <select value={d.category} onChange={(e) => set({ category: e.target.value })}>
              {p.categories.filter((c) => c.slug !== 'all').map((c) => <option key={c.slug} value={c.slug}>{c.icon} {c.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Цена, сомони</label>
            <input type="number" min={0} placeholder="4200" value={d.price || ''} onChange={(e) => set({ price: Number(e.target.value) })} />
            <div className="hint" style={{ color: '#b45309', fontWeight: 600 }}>
              ⚠️ Если покупатель переведёт на 1 с. меньше суммы заказа — заявка всё равно придёт как обычная (допуск на округление банка).
            </div>
          </div>
          <div className="field">
            <label>Себестоимость (за сколько купили оптом), сомони</label>
            <input
              type="number"
              min={0}
              placeholder="0 — не указана"
              value={d.costPrice ?? ''}
              onChange={(e) => set({ costPrice: Math.max(0, Number(e.target.value) || 0) })}
            />
            <div className="hint">
              Программа посчитает чистый прибыль в «Аналитике магазина»: (цена продажи − себестоимость) × количество.
            </div>
            {(d.costPrice ?? 0) > 0 && d.price > 0 && d.price < (d.costPrice ?? 0) && (
              <div className="hint" style={{ color: '#b91c1c', fontWeight: 700 }}>
                ⚠️ Цена продажи ниже себестоимости — каждый проданный товар будет в минусе!
              </div>
            )}
          </div>
          <div className="field">
            <label>Артикул (SKU)</label>
            <input
              placeholder="оставь пустым — придумаем сами (ART-00124)"
              value={d.sku}
              onChange={(e) => set({ sku: e.target.value })}
            />
            <div className="hint">Пусто — программа сама присвоит артикул при сохранении.</div>
          </div>
          <div className="field full">
            <label>Склад: сколько штук в каждом филиале</label>
            <div className="branch-stock-grid">
              {p.chain.map((b) => (
                <label key={b.id} className="bs-cell">
                  <span>{b.isBranch ? '🏬' : '🏪'} {b.name}</span>
                  <input
                    type="number"
                    min={0}
                    value={stockByBranch[b.id] ?? 0}
                    onChange={(e) => setStockByBranch((prev) => ({ ...prev, [b.id]: Math.max(0, Number(e.target.value) || 0) }))}
                  />
                </label>
              ))}
            </div>
            <div className="hint">
              Всего: <b>{Object.values(stockByBranch).reduce((sum, v) => sum + Math.max(0, Number(v) || 0), 0)} шт</b>.
              Где 0 — товар там покажет «Нет в наличии».
            </div>
          </div>
          <div className="field">
            <label>Доставка этого товара, сомони</label>
            <input
              type="number"
              min={0}
              placeholder="0 — как по городу"
              value={delivery}
              onChange={(e) => setDelivery(e.target.value)}
            />
            <div className="hint">
              {storeDefaultDelivery > 0
                ? `По умолчанию у магазина ${fmt(storeDefaultDelivery)} с. — можно поменять для этого товара.`
                : '0 — доставка по цене города. Свою сумму задайте, если товар тяжёлый или везёте отдельно.'}
            </div>
          </div>
          <div className="field">
            <label>Скидка, %</label>
            <input type="number" min={0} max={90} value={d.discount || ''} placeholder="0 — без скидки" onChange={(e) => set({ discount: Math.min(90, Math.max(0, Number(e.target.value))) })} />
            {eff != null && <div className="hint">Покупатель заплатит: <b>{fmt(eff)} с.</b> вместо {fmt(d.price)} с.</div>}
          </div>
          <div className="field">
            <label>Скидка действует до</label>
            <input placeholder="31.12.2026" value={d.discountEnd || ''} onChange={(e) => set({ discountEnd: e.target.value })} />
          </div>
          <div className="field">
            <label>Показать в магазине</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 6 }}>
              <button type="button" className={`toggle ${d.active ? 'on' : ''}`} onClick={() => set({ active: !d.active })} />
              <span style={{ fontSize: 13, fontWeight: 700, color: d.active ? '#166534' : '#64748b' }}>{d.active ? 'Товар виден покупателям' : 'Товар скрыт'}</span>
            </div>
          </div>
          <div className="field full">
            <label>Описание</label>
            <textarea rows={3} placeholder="Коротко о товаре: чем хорош, что в комплекте…" value={d.description} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div className="field full">
            <label>Характеристики (каждая строка: Название: значение)</label>
            <textarea rows={4} value={specsText} onChange={(e) => setSpecsText(e.target.value)} />
          </div>
        </div>

        {error && <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {error}</div>}
        <div className="modal-actions">
          <button className="btn-cancel" onClick={p.onClose}>Отмена</button>
          <button className="btn-primary" disabled={saving || uploading} onClick={save}>
            {saving ? 'Сохраняю…' : isNew ? 'Добавить товар' : 'Сохранить изменения'}
          </button>
        </div>

        {library && (
          <PhotoLibraryModal
            notify={p.notify}
            onClose={() => setLibrary(false)}
            onPick={(urls) => setD((prev) => ({ ...prev, images: [...prev.images, ...urls], image: prev.image || urls[0] }))}
          />
        )}
      </div>
    </div>
  )
}

/* ---------------- Заказы ---------------- */

function OrdersPage(p: { orders: DemoOrder[]; stores: Store[]; query: string; onOpen: (id: number) => void }) {
  const [status, setStatus] = useState<'all' | StatusKey>('all')
  const counts = useMemo(() => {
    const m: Record<string, number> = { all: p.orders.length }
    for (const o of p.orders) m[o.status] = (m[o.status] || 0) + 1
    return m
  }, [p.orders])
  const filtered = p.orders.filter((o) =>
    (status === 'all' || o.status === status) &&
    (`${o.number} ${o.customer} ${o.phone} ${o.city}`.toLowerCase().includes(p.query.trim().toLowerCase())),
  )
  return (
    <div className="panel">
      <div className="toolbar">
        <div className="chips">
          <button className={`chip-f ${status === 'all' ? 'on' : ''}`} onClick={() => setStatus('all')}>Все <span className="n">{counts.all || 0}</span></button>
          {STATUS_FLOW.map((s) => (
            <button key={s} className={`chip-f ${status === s ? 'on' : ''}`} onClick={() => setStatus(s)}>{STATUS_LABELS[s]} <span className="n">{counts[s] || 0}</span></button>
          ))}
          <button className={`chip-f ${status === 'cancelled' ? 'on' : ''}`} onClick={() => setStatus('cancelled')}>Отменённые <span className="n">{counts.cancelled || 0}</span></button>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tbl">
          <thead><tr><th>Заказ</th><th>Филиал</th><th>Покупатель</th><th>Город</th><th>Товары</th><th>Сумма</th><th>Оплата</th><th>Статус</th><th /></tr></thead>
          <tbody>
            {filtered.sort((a, b) => b.number - a.number).map((o) => (
              <tr key={o.id} className="clickable" onClick={() => p.onOpen(o.id)}>
                <td><b style={{ color: o.status === 'new' ? '#2563eb' : undefined }}>№ {o.number}</b><div className="muted">{o.date}</div></td>
                <td className="muted">{(p.stores.find((s) => s.id === o.store_id)?.name) || '—'}</td>
                <td>{o.customer}<div className="muted">{o.phone}</div></td>
                <td className="muted">{o.city}</td>
                <td className="muted" style={{ maxWidth: 220 }}>{o.items.map((i) => `${i.name.split(' ').slice(0, 3).join(' ')} ×${i.qty}`).join(', ')}</td>
                <td><b>{fmt(o.total)} с.</b></td>
                <td>
                  <span className={`pill ${o.paymentStatus}`}>{payStatusLabel(o.paymentStatus)}</span>
                  <div className="muted">{payMethodLabel(o.paymentMethod)}</div>
                </td>
                <td><span className={`pill ${o.status}`}>{STATUS_LABELS[o.status]}</span></td>
                <td><button className="icon-act">›</button></td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={9} style={{ textAlign: 'center', color: '#64748b', padding: '26px 0' }}>Заказов нет в этой категории.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function OrderDetailModal(p: {
  order: DemoOrder
  branchName?: string
  notify: (m: string) => void
  onClose: () => void
  onUpdate: (patch: Partial<DemoOrder>) => void
  onAccept: (id: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  onAssemble: (id: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  onDeliver: (id: number, minutes: number, courier?: store.CourierSnapshot) => Promise<{ ok: boolean; error?: string }>
  onDelete: (id: number) => Promise<{ ok: boolean; error?: string }>
}) {
  const o = p.order
  const [minutes, setMinutes] = useState(60)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<store.OrderReceipt | null>(null)
  const [couriers, setCouriers] = useState<store.Courier[]>([])
  const [courierId, setCourierId] = useState(0)
  useEffect(() => {
    let alive = true
    store.loadOrderReceipt(o.id).then((r) => { if (alive) setReceipt(r) }).catch(() => {})
    store.loadCouriers(o.store_id).then((list) => {
      if (!alive) return
      const active = list.filter((c) => c.active)
      setCouriers(active)
      const saved = (o.deliveryInfo?.courier as { id?: number } | undefined)?.id || 0
      const def = active.find((c) => c.isDefault) || active[0]
      setCourierId(saved || def?.id || 0)
    }).catch(() => {})
    return () => { alive = false }
  }, [o.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const courier = couriers.find((c) => c.id === courierId) || null
  const courierSnap = courier ? store.courierSnapshot(courier) : undefined
  const savedCourier = (o.deliveryInfo?.courier as { name?: string } | undefined)?.name || ''
  return (
    <div className="modal-bg" onClick={p.onClose}>
      <div className="modal sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Заказ № {o.number} <span className={`pill ${o.status}`} style={{ verticalAlign: 'middle', marginLeft: 6 }}>{STATUS_LABELS[o.status]}</span></h2>
            <p>
              {p.branchName ? `🏬 ${p.branchName} · ` : ''}{o.date} · покупатель увидит этот статус в своём приложении
            </p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>

        <div className="kv-grid" style={{ marginTop: 10 }}>
          <div><div className="k">Покупатель</div><div className="v">{o.customer}</div></div>
          <div><div className="k">Телефон</div><div className="v"><a href={`tel:${o.phone}`}>{o.phone}</a></div></div>
          <div><div className="k">Город доставки</div><div className="v">{o.city}</div></div>
          <div><div className="k">Адрес</div><div className="v">{o.address}</div></div>
          <div><div className="k">Способ оплаты</div><div className="v">{payMethodLabel(o.paymentMethod)}</div></div>
          <div>
            <div className="k">Статус оплаты</div>
            <div className="v"><span className={`pill ${o.paymentStatus}`}>{payStatusLabel(o.paymentStatus)}</span></div>
          </div>
        </div>

        {o.comment && <div className="note-box" style={{ marginTop: 12 }}>💬 Комментарий покупателя: «{o.comment}»</div>}

        {receipt && (
          <div className="note-box" style={{ marginTop: 12, background: '#f8fafc' }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>🧾 Чек от покупателя — только цифры, фото не показываем</div>
            <div style={{ fontSize: 13, color: '#334155' }}>
              Сумма: <b>{fmt(receipt.amount)} с.</b> · {receipt.createdAt} · {receipt.status === 'approved' ? 'деньги подтверждены' : receipt.status === 'underpaid' ? 'недоплата' : receipt.status === 'rejected' ? 'отклонён' : 'ждёт вашего подтверждения'}
            </div>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
              {receipt.bankLabel || receipt.provider ? <>Банк: <b>{receipt.bankLabel || providerLabel(receipt.provider)}</b> · </> : null}
              {receipt.at ? <>Перевод: <b>{receipt.at}</b> · </> : null}
              {receipt.number ? <>№ операции <b>{receipt.number}</b></> : 'номер операции не распознан'}
              {receipt.sender ? <> · отправитель <b>{receipt.sender}</b></> : null}
              {receipt.fee != null ? <> · комиссия <b>{fmt(receipt.fee)} с.</b></> : null}
              {receipt.total != null ? <> · итого <b>{fmt(receipt.total)} с.</b></> : null}
            </div>
            {receipt.usedForOrder ? (
              <div style={{ marginTop: 6, fontSize: 13, fontWeight: 700, color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 10px' }}>
                🚫 Этот чек уже использован для оплаты заказа №{receipt.usedForOrder}
                {receipt.usedForAt ? ` (${receipt.usedForAt})` : ''} — не принимайте, один чек = одна оплата
              </div>
            ) : null}
            {receipt.note && (
              <div style={{ marginTop: 6, fontSize: 12, color: '#9a3412', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '6px 8px' }}>
                ⚠️ {receipt.note}
              </div>
            )}
            {(receipt.status === 'pending' || receipt.status === 'underpaid') && (
              <div>
                <div className="pay-actions">
                  <button
                    className="btn-confirm"
                    onClick={async () => {
                      const r = await store.confirmReceipt(o.id)
                      if (!r.ok) {
                        p.notify(`⚠️ ${r.error || 'Не удалось подтвердить оплату'}`)
                        return
                      }
                      p.notify(`💰 Заказ №${o.number} оплачен — покупатель сразу увидит «Оплачен»`)
                      p.onUpdate({})
                    }}
                  >
                    💰 Деньги пришли — оплачено
                  </button>
                  <button
                    className="btn-reject"
                    onClick={async () => {
                      const r = await store.rejectReceipt(o.id)
                      if (!r.ok) {
                        p.notify(`⚠️ ${r.error || 'Не удалось отклонить чек'}`)
                        return
                      }
                      p.notify(`🚫 Чек по заказу №${o.number} отклонён — покупатель может прислать другой`)
                      p.onUpdate({})
                    }}
                  >
                    🚫 Денег нет — отклонить
                  </button>
                </div>
                <div className="pay-hint">
                  Сверьте зачисление в приложении банка. Фото чека не показываем — решение принимаете вы:
                  заказ станет «оплачен» только после «Деньги пришли». После этого покупателю придёт
                  «Оплачен», а кнопки «отправить чек» у него больше не будет.
                </div>
              </div>
            )}
          </div>
        )}

        <h3 style={{ fontSize: 15, margin: '18px 0 8px' }}>Состав заказа</h3>
        <table className="tbl">
          <tbody>
            {o.items.map((it, i) => (
              <tr key={i}><td>{it.name}<div className="muted">{fmt(it.price)} с. × {it.qty}</div></td><td style={{ textAlign: 'right' }}><b>{fmt(it.price * it.qty)} с.</b></td></tr>
            ))}
          </tbody>
        </table>
        <div className="summary" style={{ margin: '10px 0 0' }}>
          <div className="sum-row"><span>Товары</span><b>{fmt(o.subtotal)} с.</b></div>
          {o.discount > 0 && <div className="sum-row"><span>Промокод {o.promo}</span><span className="green">−{fmt(o.discount)} с.</span></div>}
          <div className="sum-row"><span>Доставка</span><b>{o.delivery === 0 ? 'Бесплатно' : `${fmt(o.delivery)} с.`}</b></div>
          <div className="sum-row total"><span>Итого</span><span>{fmt(o.total)} с.</span></div>
        </div>

        <h3 style={{ fontSize: 15, margin: '18px 0 4px' }}>Что делаем с заказом</h3>
        <div className={`pay-state ${o.paymentStatus === 'paid' ? 'ok' : 'wait'}`}>
          {o.paymentStatus === 'paid'
            ? '✅ Покупатель оплатил — можно принимать заказ и везти'
            : o.paymentMethod === 'cash'
              ? '💵 Оплата при получении: деньги покупатель отдаст курьеру'
              : '⏳ Покупатель ещё не оплатил — в доставку отправлять нельзя'}
        </div>
        <div className="order-time">
          <span>📅 Оформлен: <b>{o.date}</b></span>
          {o.acceptedAt && <span>✅ Принят: <b>{whenLabel(o.acceptedAt)}</b></span>}
          {o.etaAt && <span>🚚 Прибудет: <b>{whenLabel(o.etaAt)}</b> ({o.etaMinutes} мин)</span>}
          {o.deliveredAt && <span>🏁 Получен: <b>{whenLabel(o.deliveredAt)}</b></span>}
        </div>

        <div className="status-flow-btns">
          <button
            className={`sf-btn ${o.status === 'accepted' ? 'cur' : ''}`}
            disabled={busy || ['accepted', 'assembling', 'delivering', 'delivered'].includes(o.status) || o.status === 'cancelled'}
            onClick={async () => {
              setBusy(true)
              const r = await p.onAccept(o.id, courierSnap)
              setBusy(false)
              p.notify(r.ok ? `✅ Заказ №${o.number} принят — покупатель увидел статус` : `⚠️ ${r.error || 'Не удалось принять заказ'}`)
            }}
          >
            {o.status === 'accepted' ? '● ' : '→ '}Принять заказ
          </button>

          <button
            className={`sf-btn ${o.status === 'assembling' ? 'cur' : 'next'}`}
            disabled={busy || ['assembling', 'delivering', 'delivered'].includes(o.status) || o.status === 'cancelled' || o.status === 'new'}
            title={o.status === 'new' ? 'Сначала примите заказ' : 'Начать сборку'}
            onClick={async () => {
              setBusy(true)
              const r = await p.onAssemble(o.id, courierSnap)
              setBusy(false)
              p.notify(r.ok ? `📦 Заказ №${o.number} собирается` : `⚠️ ${r.error || 'Не удалось перевести в сборку'}`)
            }}
          >
            📦 Сборка
          </button>

          <div className="eta-picker">
            <span className="eta-label">Прибудет через</span>
            {[15, 30, 60, 120, 180].map((m) => (
              <button key={m} className={`eta-chip ${minutes === m ? 'on' : ''}`} onClick={() => setMinutes(m)}>
                {m < 60 ? `${m} мин` : `${m / 60} ч`}
              </button>
            ))}
            <input
              type="number"
              min={5}
              max={1440}
              value={minutes}
              onChange={(e) => setMinutes(Math.max(5, Math.min(1440, Number(e.target.value) || 60)))}
              className="eta-input"
              aria-label="Своё время в минутах"
            />
          </div>
          <button
            className={`sf-btn ${o.status === 'delivering' ? 'cur' : 'next'}`}
            disabled={busy || o.status === 'delivered' || o.status === 'cancelled' || (o.paymentMethod !== 'cash' && o.paymentStatus !== 'paid')}
            title={o.paymentMethod !== 'cash' && o.paymentStatus !== 'paid' ? 'Сначала отметьте оплату — иначе в доставку нельзя' : 'В доставку'}
            onClick={async () => {
              setBusy(true)
              const r = await p.onDeliver(o.id, minutes, courierSnap)
              setBusy(false)
              p.notify(r.ok ? `🚚 Заказ №${o.number} в доставке — прибудет через ${minutes} мин` : `⚠️ ${r.error || 'Не удалось отправить в доставку'}`)
            }}
          >
            🚚 В доставке
          </button>
          <button
            className="sf-btn"
            style={{ color: '#991b1b', borderColor: '#fecaca' }}
            disabled={busy || o.status === 'delivered'}
            title={o.status === 'delivered' ? 'Заказ завершён — успешная продажа не отменяется' : 'Отменить и удалить заказ'}
            onClick={async () => {
              if (!(await askConfirm(`Отменить заказ №${o.number}?`, { text: 'Заказ исчезнет и у покупателя, и из базы.', confirmLabel: 'Да, отменить' }))) return
              setBusy(true)
              const r = await p.onDelete(o.id)
              setBusy(false)
              if (r.ok) { p.notify(`🗑 Заказ №${o.number} отменён и удалён`); p.onClose() }
              else p.notify(`⚠️ ${r.error || 'Не удалось отменить заказ'}`)
            }}
          >
            Отменить и удалить
          </button>
        </div>

        {/* Доставщик: по умолчанию при приёме, сменить можно в любой момент.
            Цену доставки менять нельзя — покупатель не должен доплачивать. */}
        {couriers.length > 0 && (
          <div className="courier-pick">
            <span className="eta-label">Доставщик</span>
            <select
              className="eta-input courier-select"
              value={courierId}
              onChange={(e) => {
                const id = Number(e.target.value) || 0
                setCourierId(id)
                const picked = couriers.find((c) => c.id === id)
                if (!picked) return
                // Пока заказ новый — доставщик уйдёт вместе с «Принять».
                // Дальше сохраняем сразу: цена не меняется, доплата запрещена.
                if (o.status === 'new') return
                store.sellerSetOrderCourier(o.id, store.courierSnapshot(picked)).then((r) => {
                  if (r.ok) {
                    p.onUpdate({ deliveryInfo: { ...(o.deliveryInfo || {}), courier: { id: picked.id, name: picked.name, phone: picked.phone, messenger: picked.messenger, messenger_id: picked.messengerId, method: picked.method, car: picked.car, price: picked.price } } })
                    p.notify(`🛵 Доставщик заказа №${o.number}: ${picked.name}`)
                  } else {
                    p.notify(`⚠️ ${r.error || 'Не удалось сохранить доставщика'}`)
                  }
                })
              }}
              aria-label="Доставщик заказа"
            >
              <option value={0}>— не назначен —</option>
              {couriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {store.COURIER_METHOD_LABELS[c.method] || c.method}{c.price > 0 ? ` · ${c.price} с.` : ''}{c.isDefault ? ' · по умолчанию' : ''}
                </option>
              ))}
            </select>
            {savedCourier && courier && savedCourier !== courier.name && (
              <div className="courier-warn">⚠️ Смена доставчика: цена доставки уже зафиксирована — доплату с покупателя требовать нельзя.</div>
            )}
            {courier && (
              <div className="courier-contact">
                {courier.phone && <a href={`tel:${courier.phone}`}>{courier.phone}</a>}
                {store.messengerUrl(courier.messenger, courier.messengerId, courier.phone) && (
                  <>
                    {' · '}
                    <a href={store.messengerUrl(courier.messenger, courier.messengerId, courier.phone)} target="_blank" rel="noreferrer">
                      Написать в {store.MESSENGER_LABELS[courier.messenger] || courier.messenger}
                    </a>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <p className="hint" style={{ marginTop: 8 }}>
          {o.paymentMethod !== 'cash' && o.paymentStatus !== 'paid'
            ? 'Сначала подтвердите оплату кнопкой «💰 Отметить оплаченным» — потом можно отправлять в доставку.'
            : 'Покупатель видит эти статусы у себя и может отменить заказ, пока вы его не приняли.'}
        </p>

        <div className="modal-actions">
          {o.paymentStatus === 'paid' ? (
            <button className="btn-cancel" onClick={() => { p.onUpdate({ paymentStatus: 'underpaid' }); p.notify('⚠ Заказ №' + o.number + ' поставлен в недоплату') }}>⚠ Отметить недоплатой</button>
          ) : (
            <>
              <button className="btn-primary" onClick={() => { p.onUpdate({ paymentStatus: 'paid' }); p.notify(`💰 Заказ №${o.number} отмечен как оплаченный`) }}>💰 Отметить оплаченным</button>
              {o.paymentStatus === 'unpaid' && (
                <button className="btn-outline" onClick={() => { p.onUpdate({ paymentStatus: 'pending' }); p.notify('⏳ Заказ №' + o.number + ' — оплата в ожидании') }}>⏳ В ожидании</button>
              )}
            </>
          )}
          <button className="btn-cancel" onClick={p.onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  )
}

/** «2026-12-29T14:05:00Z» → «29.12, 14:05». */
function whenLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getDate())}.${two(d.getMonth() + 1)}, ${two(d.getHours())}:${two(d.getMinutes())}`
}

/* ---------------- Оплата: способы оплаты и реквизиты ---------------- */

function PaymentsPage(p: {
  store: Store
  notify: (m: string) => void
  onSavePayment: (storeId: number, data: { bank: string; card: string; holder: string; phone: string; note: string }) => Promise<{ ok: boolean; error?: string }>
  onSaveMethods: (storeId: number, cash: boolean, online: boolean) => Promise<{ ok: boolean; error?: string }>
}) {
  const [cash, setCash] = useState(true)
  const [online, setOnline] = useState(true)
  const [methodsBusy, setMethodsBusy] = useState(false)
  const [methodsMsg, setMethodsMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  const [pay, setPay] = useState({ bank: '', card: '', holder: '', phone: '', note: '' })
  const [payBusy, setPayBusy] = useState(false)
  const [payMsg, setPayMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [loaded, setLoaded] = useState(false)

  const apply = (r: store.StorePaymentDetails | null) => {
    setCash(r?.payCash !== false)
    setOnline(r?.payOnline !== false)
    setPay({
      bank: r?.bank || '', card: r?.card || '', holder: r?.holder || '',
      phone: r?.payPhone || '', note: r?.note || '',
    })
  }

  useEffect(() => {
    let alive = true
    setLoaded(false)
    store.loadStorePayment(p.store.id).then((r) => { if (alive) { apply(r); setLoaded(true) } })
    return () => { alive = false }
  }, [p.store.id])

  async function saveMethods(nextCash: boolean, nextOnline: boolean) {
    setCash(nextCash)
    setOnline(nextOnline)
    setMethodsMsg(null)
    if (!nextCash && !nextOnline) {
      setMethodsMsg({ type: 'err', text: 'Оставьте хотя бы один способ оплаты — иначе покупатель не сможет оформить заказ.' })
      return
    }
    setMethodsBusy(true)
    const r = await p.onSaveMethods(p.store.id, nextCash, nextOnline)
    setMethodsBusy(false)
    if (!r.ok) {
      setMethodsMsg({ type: 'err', text: r.error || 'Не удалось сохранить способы оплаты.' })
      return
    }
    setMethodsMsg({ type: 'ok', text: 'Сохранено — покупатель увидит эти способы оплаты при оформлении заказа.' })
    p.notify('💳 Способы оплаты сохранены')
  }

  async function savePayment() {
    setPayMsg(null)
    if (!pay.card.trim() && !pay.phone.trim()) {
      setPayMsg({ type: 'err', text: 'Укажите номер карты или номер кошелька — иначе покупателю некуда платить.' })
      return
    }
    setPayBusy(true)
    const r = await p.onSavePayment(p.store.id, {
      bank: pay.bank.trim(), card: pay.card.trim(), holder: pay.holder.trim(),
      phone: pay.phone.trim(), note: pay.note.trim(),
    })
    setPayBusy(false)
    if (!r.ok) {
      setPayMsg({ type: 'err', text: r.error || 'Не удалось сохранить реквизиты.' })
      return
    }
    setPayMsg({ type: 'ok', text: 'Сохранено — покупатель увидит эти реквизиты при оплате заказа.' })
    p.notify('💳 Реквизиты для покупателей сохранены')
    store.loadStorePayment(p.store.id).then((fresh) => { if (fresh) apply(fresh) })
  }

  return (
    <>
      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>🧾 Способы оплаты</h3>
        <div className="panel-sub">
          Покупатель увидит при оформлении заказа только те способы, которые вы включили.
        </div>

        <div className="pay-toggle-row">
          <div className="pt-main">
            <b>💵 Оплата при получении</b>
            <small>Курьер привозит товар, покупатель платит наличными или переводом при встрече.</small>
          </div>
          <button
            type="button"
            className={`toggle ${cash ? 'on' : ''}`}
            disabled={methodsBusy}
            aria-label="Оплата при получении"
            onClick={() => saveMethods(!cash, online)}
          />
        </div>

        <div className="pay-toggle-row">
          <div className="pt-main">
            <b>💳 Онлайн-перевод на карту</b>
            <small>Покупатель переводит деньги на карту магазина и присылает чек до отправки заказа.</small>
          </div>
          <button
            type="button"
            className={`toggle ${online ? 'on' : ''}`}
            disabled={methodsBusy}
            aria-label="Онлайн-перевод"
            onClick={() => saveMethods(cash, !online)}
          />
        </div>

        {methodsMsg && (
          <div
            className="note-box"
            style={methodsMsg.type === 'ok'
              ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }
              : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}
          >
            {methodsMsg.type === 'ok' ? '✅ ' : '⚠️ '}{methodsMsg.text}
          </div>
        )}
        {online && !pay.card && !pay.phone && loaded && (
          <div className="note-box warn">⚠️ Онлайн-перевод включён, но реквизиты ниже не заполнены — покупатель не увидит, куда платить.</div>
        )}
      </div>

      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>💳 Реквизиты для покупателей</h3>
        <div className="panel-sub">
          Эти данные покупатель видит при оплате заказа переводом: номер карты или кошелька,
          имя владельца. Без них покупателю некуда платить.
        </div>

        <div className="flags-row" style={{ border: 'none', padding: 0, flexWrap: 'wrap', gap: 6 }}>
          {['Душанбе Сити', 'Амонатбанк', 'Эсхата', 'Алиф Банк', 'Ориёнбанк', 'Корти Милли', 'Алиф Моби'].map((bank) => (
            <button
              key={bank}
              type="button"
              className={`chip-f ${pay.bank === bank ? 'on' : ''}`}
              onClick={() => setPay({ ...pay, bank })}
            >
              {bank}
            </button>
          ))}
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Банк</label>
            <input value={pay.bank} onChange={(e) => setPay({ ...pay, bank: e.target.value })} placeholder="Душанбе Сити" />
          </div>
          <div className="field">
            <label>Номер карты</label>
            <input value={pay.card} onChange={(e) => setPay({ ...pay, card: e.target.value })} placeholder="5100 2240 4123 4567" inputMode="numeric" />
          </div>
          <div className="field">
            <label>Имя владельца</label>
            <input value={pay.holder} onChange={(e) => setPay({ ...pay, holder: e.target.value })} placeholder="САИДШОП" />
          </div>
          <div className="field">
            <label>Телефон кошелька (DC / по номеру)</label>
            <input value={pay.phone} onChange={(e) => setPay({ ...pay, phone: e.target.value })} placeholder="+992 90 000 00 00" inputMode="tel" />
            <div className="hint">
              {pay.phone.trim()
                ? <>Покупатель увидит: <b>{store.prettyWallet(pay.phone)}</b> · копирование: <b>{store.walletForTransfer(pay.phone)}</b> — +992 подставится сам.</>
                : <>Можно писать «+992…» или просто «20 680 06 00» — сохраним цифрами и добавим 992 автоматически.</>}
            </div>
          </div>
        </div>
        <div className="field">
          <label>Примечание для покупателя</label>
          <input value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} placeholder="Перевод по номеру карты, комиссия банка за счёт отправителя" />
        </div>

        {!loaded && <div className="hint">Загружаю текущие реквизиты…</div>}
        {payMsg && (
          <div
            className="note-box"
            style={payMsg.type === 'ok'
              ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }
              : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}
          >
            {payMsg.type === 'ok' ? '✅ ' : '⚠️ '}{payMsg.text}
          </div>
        )}
        <button className="btn-primary" style={{ flex: 'none', padding: '13px 30px', marginTop: 6 }} disabled={payBusy} onClick={savePayment}>
          {payBusy ? 'Сохраняю…' : 'Сохранить реквизиты'}
        </button>
      </div>

    </>
  )
}

/* ---------------- Акции ---------------- */

function PromosPage(p: {
  promos: Promo[]; notify: (m: string) => void
  onAdd: (x: Omit<Promo, 'id' | 'used'>) => void; onToggle: (id: number) => void; onDelete: (id: number) => void
}) {
  const [code, setCode] = useState('')
  const [percent, setPercent] = useState('')
  const [desc, setDesc] = useState('')
  const [expires, setExpires] = useState('31.12.2026')
  return (
    <>
      <div className="panel">
        <h3>Создать промокод</h3>
        <div className="panel-sub">Покупатель введёт код в корзине и получит скидку автоматически</div>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap' }}>
          <input style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, fontWeight: 800, textTransform: 'uppercase', width: 170 }} placeholder="КОД, напр. SALE10" value={code} onChange={(e) => setCode(e.target.value)} />
          <input type="number" style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, width: 120 }} placeholder="Скидка %" value={percent} onChange={(e) => setPercent(e.target.value)} />
          <input style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, flex: 1, minWidth: 200 }} placeholder="Описание: скидка на первый заказ" value={desc} onChange={(e) => setDesc(e.target.value)} />
          <input style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, width: 140 }} placeholder="Действует до" value={expires} onChange={(e) => setExpires(e.target.value)} />
          <button className="btn-add" onClick={() => {
            const pct = Number(percent)
            if (!code.trim() || !(pct > 0) || pct > 90) return p.notify('⚠️ Укажи код и скидку от 1 до 90%')
            p.onAdd({ code: code.trim().toUpperCase(), percent: pct, description: desc.trim() || 'Скидка по промокоду', expires, active: true })
            setCode(''); setPercent(''); setDesc('')
            p.notify(`🎁 Промокод ${code.trim().toUpperCase()} создан!`)
          }}>＋ Создать</button>
        </div>
      </div>
      <div className="panel">
        <table className="tbl">
          <thead><tr><th>Промокод</th><th>Скидка</th><th>Описание</th><th>Действует до</th><th>Использован</th><th>Активен</th><th /></tr></thead>
          <tbody>
            {p.promos.map((x) => (
              <tr key={x.id} style={{ opacity: x.active ? 1 : 0.55 }}>
                <td><b style={{ letterSpacing: 0.6 }}>{x.code}</b></td>
                <td><span className="pill sale">−{x.percent}%</span></td>
                <td className="muted">{x.description}</td>
                <td className="muted">{x.expires}</td>
                <td>{x.used} раз</td>
                <td><button className={`toggle ${x.active ? 'on' : ''}`} onClick={() => p.onToggle(x.id)} /></td>
                <td><button className="icon-act danger" onClick={async () => { if (await askConfirm(`Удалить промокод ${x.code}?`)) p.onDelete(x.id) }}>🗑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint" style={{ marginTop: 10 }}>Попробуй в магазине: корзина → промокод <b>SALE10</b> — скидка посчитается сама.</p>
      </div>
    </>
  )
}

/* ---------------- Доставка ---------------- */

/** Строка города в таблице доставки: пока человек печатает — значение живёт в поле,
 *  на сервер уходит само (через 0,65 с после последней буквы или при потере фокуса). */
function ZoneRow(p: {
  z: Zone
  onUpdate: (z: Zone) => Promise<boolean> | boolean | void
  onDelete: (id: number) => void
  notify: (m: string) => void
}) {
  const z = p.z
  const [cost, setCost] = useState(String(z.cost ?? 0))
  const [freeFrom, setFreeFrom] = useState(z.freeFrom == null ? '' : String(z.freeFrom))
  const [days, setDays] = useState(z.days || '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const timer = useRef<number | null>(null)
  const typing = useRef(false)

  // Значения с сервера подставляем в поля, только если человек не печатает в строке.
  useEffect(() => {
    if (typing.current) return
    setCost(String(z.cost ?? 0))
    setFreeFrom(z.freeFrom == null ? '' : String(z.freeFrom))
    setDays(z.days || '')
  }, [z.cost, z.freeFrom, z.days])

  const commit = async () => {
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null }
    const c = Math.max(0, Math.round(Number(cost) || 0))
    const f = freeFrom.trim() === '' ? null : Math.max(0, Math.round(Number(freeFrom) || 0))
    const d = days.trim() || '2–3 дня'
    if (c === (z.cost ?? 0) && f === (z.freeFrom ?? null) && d === (z.days || '')) {
      typing.current = false
      setState('idle')
      return
    }
    setState('saving')
    let ok = true
    try {
      ok = (await p.onUpdate({ ...z, cost: c, freeFrom: f, days: d })) !== false
    } catch {
      ok = false
    }
    typing.current = false
    setState(ok ? 'saved' : 'error')
    if (ok) window.setTimeout(() => setState((s) => (s === 'saved' ? 'idle' : s)), 1800)
    else p.notify(`⚠️ Не удалось сохранить «${z.city}» — проверьте интернет`)
  }

  const edit = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    typing.current = true
    set(e.target.value)
    setState('saving')
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => { void commit() }, 650)
  }
  const flush = () => { void commit() }
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current) }, [])

  return (
    <tr>
      <td><b>{z.city}</b></td>
      <td>
        <input
          className="zone-num" type="number" inputMode="numeric" min={0} step={1}
          value={cost} onChange={edit(setCost)} onBlur={flush} onKeyDown={enter}
          aria-label={`Стоимость доставки, ${z.city}`}
        />
      </td>
      <td>
        <input
          className="zone-num" type="number" inputMode="numeric" min={0} step={1} placeholder="—"
          value={freeFrom} onChange={edit(setFreeFrom)} onBlur={flush} onKeyDown={enter}
          aria-label={`Бесплатно от, ${z.city}`}
        />
      </td>
      <td>
        <input
          className="zone-days" value={days} maxLength={24} placeholder="2–3 дня"
          onChange={edit(setDays)} onBlur={flush} onKeyDown={enter}
          aria-label={`Срок доставки, ${z.city}`}
        />
      </td>
      <td>
        <div className="zone-tail">
          <span className={`zone-state ${state}`}>
            {state === 'saving' ? 'сохраняем…' : state === 'saved' ? 'сохранено ✓' : state === 'error' ? 'не сохранилось' : ''}
          </span>
          <button
            className="icon-act danger" title="Убрать город из доставки"
            onClick={async () => { if (await askConfirm(`Убрать город ${z.city} из доставки?`)) p.onDelete(z.id) }}
          >🗑</button>
        </div>
      </td>
    </tr>
  )
}

function DeliveryPage(p: {
  zones: Zone[]; notify: (m: string) => void
  onUpdate: (z: Zone) => Promise<boolean> | boolean | void
  onAdd: (z: Omit<Zone, 'id'>) => void; onDelete: (id: number) => void
  store?: Store | null
  onSaveDefaultDelivery?: (storeId: number, price: number) => Promise<{ ok: boolean; error?: string }>
}) {
  const [city, setCity] = useState('')
  const [cost, setCost] = useState('')
  const [freeFrom, setFreeFrom] = useState('')
  const [days, setDays] = useState('2–3 дня')
  const [defaultDelivery, setDefaultDelivery] = useState(String(p.store?.deliveryPrice || 0))
  const [savingDefault, setSavingDefault] = useState(false)
  return (
    <>
      <div className="panel">
        <h3>Доставка моего магазина</h3>
        <div className="panel-sub">
          Эту сумму покупатель увидит при оформлении заказа — она важнее цены по городу.
          Она же подставится в каждый товар, где своя доставка не задана; в форме товара поле «Доставка» можно поменять.
        </div>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
          <div className="field" style={{ maxWidth: 220 }}>
            <label>Доставка по умолчанию, сомони</label>
            <input type="number" min={0} value={defaultDelivery} onChange={(e) => setDefaultDelivery(e.target.value)} />
          </div>
          <button
            className="btn-add"
            disabled={savingDefault || !p.store}
            onClick={async () => {
              if (!p.store || !p.onSaveDefaultDelivery) return
              setSavingDefault(true)
              const r = await p.onSaveDefaultDelivery(p.store.id, Math.max(0, Number(defaultDelivery) || 0))
              setSavingDefault(false)
              p.notify(r.ok ? '🚚 Стоимость доставки сохранена' : `⚠️ ${r.error || 'Не удалось сохранить'}`)
            }}
          >
            {savingDefault ? 'Сохраняем…' : '💾 Сохранить'}
          </button>
        </div>
        <div className="hint">
          {Number(defaultDelivery) > 0
            ? `Покупатель заплатит за доставку ${fmt(Math.max(0, Number(defaultDelivery) || 0))} с. — по всему магазину.`
            : '0 — доставка считается по городу покупателя (таблица ниже).'}
        </div>
      </div>
      <div className="panel">
        <h3>Города и стоимость доставки</h3>
        <div className="panel-sub">
          Эти цены покупатель увидит при оформлении. Меняйте прямо в таблице — значение сохраняется само
          через полсекунды после того, как вы закончили печатать (или по Enter), и сразу действует в магазине.
        </div>
        <table className="tbl zone-tbl">
          <thead><tr><th>Город</th><th>Стоимость, с.</th><th>Бесплатно от, с.</th><th>Срок</th><th /></tr></thead>
          <tbody>
            {p.zones.map((z) => (
              <ZoneRow key={z.id} z={z} onUpdate={p.onUpdate} onDelete={p.onDelete} notify={p.notify} />
            ))}
          </tbody>
        </table>
        {p.zones.length === 0 && (
          <p className="hint" style={{ marginTop: 10 }}>Городов пока нет — добавьте первый ниже.</p>
        )}
      </div>
      <div className="panel">
        <h3>Добавить город</h3>
        <div className="zone-add">
          <input placeholder="Город, напр. Вандж" value={city} onChange={(e) => setCity(e.target.value)} />
          <input type="number" min={0} placeholder="Доставка, с." value={cost} onChange={(e) => setCost(e.target.value)} />
          <input type="number" min={0} placeholder="Бесплатно от, с." value={freeFrom} onChange={(e) => setFreeFrom(e.target.value)} />
          <input placeholder="Срок, напр. 2–3 дня" value={days} onChange={(e) => setDays(e.target.value)} />
          <button className="btn-add" onClick={() => {
            if (!city.trim() || cost === '') return p.notify('⚠️ Укажите город и стоимость доставки')
            p.onAdd({ city: city.trim(), cost: Number(cost), freeFrom: freeFrom === '' ? null : Number(freeFrom), days: days.trim() || '2–3 дня' })
            setCity(''); setCost(''); setFreeFrom('')
            p.notify('🚚 Город добавлен в доставку')
          }}>＋ Добавить</button>
        </div>
      </div>
    </>
  )
}


/* ---------------- Доставщики ---------------- */

function CouriersPage(p: { storeId: number; notify: (m: string) => void }) {
  const [list, setList] = useState<store.Courier[]>([])
  const [loaded, setLoaded] = useState(false)
  const [editing, setEditing] = useState<store.Courier | null>(null)
  const [showForm, setShowForm] = useState(false)

  useEffect(() => {
    let alive = true
    store.loadCouriers(p.storeId).then((l) => {
      if (!alive) return
      setList(l)
      setLoaded(true)
    }).catch(() => setLoaded(true))
    return () => { alive = false }
  }, [p.storeId])

  async function save(c: store.Courier & { id?: number }) {
    const r = await store.saveCourier({ ...c, storeId: p.storeId })
    if (r.ok) {
      p.notify(c.id ? '✅ Доставщик обновлён' : '✅ Доставщик добавлен')
      const fresh = await store.loadCouriers(p.storeId)
      setList(fresh)
      setShowForm(false)
      setEditing(null)
    } else {
      p.notify(`⚠️ ${r.error || 'Не удалось сохранить доставщика'}`)
    }
  }

  async function remove(c: store.Courier) {
    const r = await store.deleteCourier(c.id)
    if (r.ok) {
      p.notify(`🗑 ${c.name} убран из списка`)
      setList((l) => l.map((x) => (x.id === c.id ? { ...x, active: false, isDefault: false } : x)))
    } else {
      p.notify(`⚠️ ${r.error || 'Не удалось удалить доставщика'}`)
    }
  }

  const active = list.filter((c) => c.active)
  const def = active.find((c) => c.isDefault)

  return (
    <>
      <div className="panel">
        <div className="toolbar">
          <div>
            <h3>Доставщики</h3>
            <div className="panel-sub" style={{ textAlign: 'left' }}>
              Кто везёт заказы: имя, телефон, мессенджер для чата, способ и машина. Доставщик по умолчанию
              назначается на заказ автоматически — в карточке заказа его можно сменить.
              <b> Цену доставки в заказе менять нельзя: доплату с покупателя требовать запрещено.</b>
            </div>
          </div>
          <button className="btn-add" onClick={() => { setEditing(null); setShowForm(true) }}>＋ Добавить доставщика</button>
        </div>
        {def && <div className="note-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e40af' }}>🛵 По умолчанию: <b>{def.name}</b> · {store.COURIER_METHOD_LABELS[def.method]}{def.price > 0 ? ` · ${def.price} с.` : ''}</div>}
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>Имя</th><th>Телефон</th><th>Мессенджер</th><th>Способ</th><th>Машина</th><th>Цена, с.</th><th>По умолчанию</th><th /></tr></thead>
            <tbody>
              {active.map((c) => (
                <tr key={c.id}>
                  <td><b>{c.name}</b></td>
                  <td>{c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : '—'}</td>
                  <td className="muted">{store.MESSENGER_LABELS[c.messenger] || c.messenger}{c.messengerId ? ` · ${c.messengerId}` : ''}</td>
                  <td className="muted">{store.COURIER_METHOD_LABELS[c.method] || c.method}</td>
                  <td className="muted">{c.car || '—'}</td>
                  <td>{c.price > 0 ? `${c.price} с.` : '—'}</td>
                  <td>{c.isDefault ? '✓' : ''}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="icon-act" title="Изменить" onClick={() => { setEditing(c); setShowForm(true) }}>✏️</button>
                    <button className="icon-act" title="Убрать" onClick={() => remove(c)}>🗑</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loaded && active.length === 0 && (
            <p className="hint" style={{ padding: '18px 0' }}>Доставщиков пока нет. Добавьте хотя бы одного — он будет назначаться на новые заказы.</p>
          )}
        </div>
      </div>

      {showForm && (
        <CourierFormModal
          initial={editing}
          onClose={() => { setShowForm(false); setEditing(null) }}
          onSave={save}
        />
      )}
    </>
  )
}

function CourierFormModal(p: {
  initial: store.Courier | null
  onClose: () => void
  onSave: (c: store.Courier & { id?: number }) => void
}) {
  const c = p.initial
  const [name, setName] = useState(c?.name || '')
  const [phone, setPhone] = useState(c?.phone || '')
  const [messenger, setMessenger] = useState<store.MessengerKind>(c?.messenger || 'whatsapp')
  const [messengerId, setMessengerId] = useState(c?.messengerId || '')
  const [method, setMethod] = useState<store.CourierMethod>(c?.method || 'car')
  const [car, setCar] = useState(c?.car || '')
  const [price, setPrice] = useState(c?.price ? String(c.price) : '')
  const [isDefault, setIsDefault] = useState(c?.isDefault || false)
  return (
    <div className="modal-bg" onClick={p.onClose}>
      <div className="modal sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{c ? 'Изменить доставщика' : 'Новый доставщик'}</h2>
            <p>Телефон и мессенджер — чтобы покупатель мог связаться с доставщиком из заказа.</p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Имя</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Фаридун" />
          </div>
          <div className="field">
            <label>Телефон</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+992 90 000 00 00" />
          </div>
          <div className="field">
            <label>Мессенджер</label>
            <select value={messenger} onChange={(e) => setMessenger(e.target.value as store.MessengerKind)}>
              {Object.entries(store.MESSENGER_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Ник / номер в мессенджере</label>
            <input value={messengerId} onChange={(e) => setMessengerId(e.target.value)} placeholder={messenger === 'whatsapp' ? '90 000 00 00' : '@ник'} />
          </div>
          <div className="field">
            <label>Способ доставки</label>
            <select value={method} onChange={(e) => setMethod(e.target.value as store.CourierMethod)}>
              {Object.entries(store.COURIER_METHOD_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Машина / транспорт</label>
            <input value={car} onChange={(e) => setCar(e.target.value)} placeholder="Damas, белый · 01·45" />
          </div>
          <div className="field">
            <label>Цена доставки, с. (не меняется в заказах)</label>
            <input type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="15" />
          </div>
          <div className="field">
            <label>По умолчанию для новых заказов</label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}>
              <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
              назначать автоматически при приёме заказа
            </label>
          </div>
        </div>
        <div className="modal-actions">
          <button
            className="btn-primary"
            disabled={!name.trim()}
            onClick={() => p.onSave({
              id: c?.id,
              storeId: c?.storeId || 0,
              name: name.trim(),
              phone: phone.trim(),
              messenger,
              messengerId: messengerId.trim(),
              method,
              car: car.trim(),
              price: Math.max(0, Number(price) || 0),
              isDefault,
              active: true,
            } as store.Courier & { id?: number })}
          >
            Сохранить
          </button>
          <button className="btn-cancel" onClick={p.onClose}>Отмена</button>
        </div>
      </div>
    </div>
  )
}


/* ---------------- Настройки ---------------- */

function SettingsPage(p: {
  store: Store
  notify: (m: string) => void
  onSave: (name: string, phone: string, address: string, hours: string) => Promise<{ ok: boolean; error?: string } | void> | void
  onSaveSocials: (storeId: number, data: { whatsapp: string; facebook: string; instagram: string }) => Promise<{ ok: boolean; error?: string }>
}) {
  const lang = useLang()
  const [name, setName] = useState(p.store.name)
  const [phone, setPhone] = useState(p.store.phone)
  const [address, setAddress] = useState(p.store.address)
  const [hours, setHours] = useState(p.store.workHours || 'Пн–Сб 09:00–20:00')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  // Соцсети: чат с покупателем из карточки товара (WhatsApp / Facebook / Instagram).
  const [wa, setWa] = useState(p.store.whatsapp || '')
  const [fb, setFb] = useState(p.store.facebook || '')
  const [ig, setIg] = useState(p.store.instagram || '')
  const [socialBusy, setSocialBusy] = useState(false)

  // Сменили магазин в шапке — подставляем его данные.
  useEffect(() => {
    setName(p.store.name)
    setPhone(p.store.phone)
    setAddress(p.store.address)
    setHours(p.store.workHours || 'Пн–Сб 09:00–20:00')
    setWa(p.store.whatsapp || '')
    setFb(p.store.facebook || '')
    setIg(p.store.instagram || '')
    setMsg(null)
  }, [p.store.id, p.store.name, p.store.phone, p.store.address, p.store.workHours, p.store.whatsapp, p.store.facebook, p.store.instagram])

  async function save() {
    setMsg(null)
    if (name.trim().length < 2) {
      setMsg({ type: 'err', text: 'Название магазина — минимум 2 символа.' })
      return
    }
    setBusy(true)
    const r = await p.onSave(name.trim(), phone.trim(), address.trim(), hours.trim())
    setBusy(false)
    if (r && r.ok === false) {
      setMsg({ type: 'err', text: r.error || 'Не удалось сохранить настройки.' })
      return
    }
    setMsg({ type: 'ok', text: 'Сохранено — эти данные уже видят покупатели в магазине.' })
    p.notify('✅ Настройки сохранены')
  }

  const fmtDate = (v: string) => (!v || v === '—' ? '—' : v)

  return (
    <>
      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>Магазин</h3>
        <div className="panel-sub">
          Название, телефон и адрес покупатель видит на карточках товаров и в магазине BozorTJ.
          Сохраняется в базе — после перезагрузки страницы данные остаются.
        </div>
        <div className="lang-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', marginBottom: 12, border: '1px solid #e2e8f0', borderRadius: 12, background: '#f8fafc' }}>
          <div>
            <b style={{ display: 'block', fontSize: 13, color: '#0f172a' }}>Язык программы / Забони барнома</b>
            <small style={{ color: '#64748b' }}>{lang === 'tg' ? 'Тоҷикӣ' : 'Русский'}</small>
          </div>
          <LanguageSwitch />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Название магазина</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Электроника Фараз" />
          </div>
          <div className="field">
            <label>Телефон магазина</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+992 90 000 00 00" />
          </div>
          <div className="field">
            <label>Город</label>
            <input value={p.store.city || '—'} disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Валюта</label>
            <input value="Сомони (TJS)" disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Адрес магазина</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="пр. Рудаки, 12" />
          </div>
          <div className="field">
            <label>Время работы</label>
            <input value={hours} onChange={(e) => setHours(e.target.value)} placeholder="Пн–Сб 09:00–20:00" />
          </div>
        </div>

        {msg && (
          <div
            className="note-box"
            style={
              msg.type === 'ok'
                ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }
                : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }
            }
          >
            {msg.text}
          </div>
        )}

        <button className="btn-primary" style={{ flex: 'none', padding: '13px 30px', marginTop: 6 }} disabled={busy} onClick={save}>
          {busy ? 'Сохраняю…' : 'Сохранить настройки'}
        </button>
      </div>

      {/* Соцсети для чата: покупатель пишет вам из карточки товара одним нажатием. */}
      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>Чат и соцсети</h3>
        <div className="panel-sub">
          Кнопки «Написать в …» появятся в карточках ваших товаров и в заказе покупателя.
          WhatsApp — номер в любом виде (например 90 000 00 00 или +992…), Facebook/Instagram — @ник или ссылка.
        </div>
        <div className="form-grid">
          <div className="field">
            <label>WhatsApp (номер)</label>
            <input value={wa} onChange={(e) => setWa(e.target.value)} placeholder="+992 90 000 00 00" />
          </div>
          <div className="field">
            <label>Facebook (@ник или ссылка)</label>
            <input value={fb} onChange={(e) => setFb(e.target.value)} placeholder="bozor.tj" />
          </div>
          <div className="field">
            <label>Instagram (@ник или ссылка)</label>
            <input value={ig} onChange={(e) => setIg(e.target.value)} placeholder="@bozor.tj" />
          </div>
        </div>
        <button
          className="btn-primary"
          style={{ flex: 'none', padding: '12px 26px', marginTop: 4 }}
          disabled={socialBusy}
          onClick={async () => {
            setSocialBusy(true)
            const r = await p.onSaveSocials(p.store.id, { whatsapp: wa.trim(), facebook: fb.trim(), instagram: ig.trim() })
            setSocialBusy(false)
            if (r.ok) p.notify('✅ Соцсети сохранены — кнопки чата уже у покупателей')
            else p.notify(`⚠️ ${r.error || 'Не удалось сохранить соцсети'}`)
          }}
        >
          {socialBusy ? 'Сохраняю…' : 'Сохранить соцсети'}
        </button>
      </div>

      {/* Правила программы: коротко и по-человечески, без юридических слов. */}
      <div className="panel rules-panel" style={{ maxWidth: 760 }}>
        <h3>Правила BozorTJ для продавца</h3>
        <div className="panel-sub">Главное — коротко. Полные документы: «О программе» ниже.</div>
        <ol className="rules-list">
          {SELLER_RULES.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ol>
      </div>

      {/* О программе и документы — нужны для Google Play и просто по-человечески. */}
      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>О программе / Дар бораи барнома</h3>
        <div className="panel-sub">BozorTJ · версия {APP_VERSION} · {APP_OWNER} · {APP_CONTACT}</div>
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" style={{ color: '#1d4ed8', fontWeight: 700 }}>
            🔒 Политика конфиденциальности · Сиёсати махфият
          </a>
          <a href={TERMS_URL} target="_blank" rel="noreferrer" style={{ color: '#1d4ed8', fontWeight: 700 }}>
            📄 Пользовательское соглашение · Шартномаи корбар
          </a>
        </div>
      </div>

      {/* Программа для ПК: продавец скачивает EXE прямо из панели. */}
      <DesktopDownload />

      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>Статус магазина</h3>
        <div className="panel-sub">Данные из базы: тариф выдаёт Парвиз, остальное заполняете вы</div>
        <div className="form-grid">
          <div className="field">
            <label>Магазин в базе</label>
            <input value={`№ ${p.store.id} · ${p.store.name}`} disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Тариф</label>
            <input
              value={`${p.store.plan === 'trial' ? 'Пробный' : p.store.plan} · ${ACCESS_LABELS[p.store.access]}`}
              disabled
              style={{ background: '#f8fafc', color: '#64748b' }}
            />
          </div>
          <div className="field">
            <label>Доступ до</label>
            <input value={fmtDate(p.store.paidUntil)} disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Магазин открыт с</label>
            <input value={fmtDate(p.store.joined)} disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
        </div>
        {(p.store.access === 'pending' || p.store.access === 'paused') && (
          <div className="note-box" style={{ background: '#fffbeb', borderColor: '#fde68a', color: '#92400e' }}>
            Доступ {p.store.access === 'pending' ? 'ещё не подтверждён' : 'на паузе'} — товары не видны покупателям.
            Откройте раздел «Мой тариф» и отправьте чек об оплате.
          </div>
        )}
      </div>

      <div className="panel" style={{ maxWidth: 760 }}>
        <h3>Вторая программа</h3>
        <div className="panel-sub">
          BozorTJ — одно приложение: покупатель и продавец живут вместе. Переключиться можно здесь.
        </div>
        <div
          className="role-switch"
          role="button"
          tabIndex={0}
          onClick={() => goToRole('buyer')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') goToRole('buyer') }}
        >
          <span className="rs-ic">🛒</span>
          <span className="rs-txt">
            <b>Открыть магазин покупателя</b>
            <small>Каталог, корзина и заказы — глазами вашего клиента</small>
          </span>
          <span className="rs-go">›</span>
        </div>
      </div>
    </>
  )
}

/* ---------------- Филиалы ---------------- */

function BranchesPage(p: {
  chain: Store[]
  headId: number
  currentStoreId: number
  products: Product[]
  notify: (m: string) => void
  onCreateBranch: (input: BranchInput) => Promise<{ ok: boolean; error?: string; storeId?: number; login?: string }>
  onSetFlags: (storeId: number, flags: { showBranches?: boolean; acceptBranchOrders?: boolean }) => void
  onRefresh: () => void
  onOpenStore: (id: number) => void
}) {
  const head = p.chain.find((s) => s.id === p.headId) || p.chain[0]
  const branches = p.chain.filter((s) => s.parentId === p.headId)
  const [form, setForm] = useState<BranchInput | null>(null)
  const [address, setAddress] = useState<AddressValue | null>(null)
  const [addrOpen, setAddrOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<{ name: string; login: string } | null>(null)

  function openForm() {
    setError('')
    setAddress(null)
    setForm({ name: '', login: '', password: '', phone: '', city: '', address: '' })
  }

  async function submit() {
    if (!form) return
    setError('')
    if (form.name.trim().length < 2) return setError('Напиши название филиала.')
    if (form.login.trim().length < 3) return setError('Логин филиала — минимум 3 символа.')
    if (form.password.length < 6) return setError('Пароль — минимум 6 символов.')
    setBusy(true)
    const res = await p.onCreateBranch({
      ...form,
      city: address?.settlement || form.city || head?.city || '',
      address: address ? formatAddress({ ...address, street: '' }) : form.address || '',
      region: address?.region,
      district: address?.district,
      settlement: address?.settlement,
      lat: address?.lat ?? null,
      lon: address?.lon ?? null,
      parentStoreId: p.headId,
    })
    setBusy(false)
    if (!res.ok) {
      setError(res.error || 'Не удалось создать филиал.')
      return
    }
    setCreated({ name: form.name.trim(), login: res.login || form.login.trim() })
    setForm(null)
    p.notify('✅ Филиал создан — у него свой логин и пароль')
    p.onRefresh()
  }

  const countFor = (id: number) => p.products.filter((x) => x.storeId === id && x.active).length

  return (
    <div className="panel">
      <div className="panel-head-row">
        <div>
          <h3>🏬 Сеть магазинов</h3>
          <div className="panel-sub">
            Головной магазин — <b>{head?.name || '—'}</b>. У каждого филиала свой логин и пароль,
            свой адрес и свой склад.
          </div>
        </div>
        <button className="btn-add" onClick={openForm}>＋ Добавить филиал</button>
      </div>

      {created && (
        <div className="note-box" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}>
          ✅ Филиал «{created.name}» создан. Логин: <b>{created.login}</b> — передай его филиалу вместе с паролем.
          <button className="link-btn" onClick={() => setCreated(null)}>ок</button>
        </div>
      )}

      <div className="branch-list">
        {p.chain.map((b) => {
          const isHead = b.id === p.headId
          return (
            <div className={`branch-card ${b.id === p.currentStoreId ? 'on' : ''}`} key={b.id}>
              <span className="branch-card-ic">{isHead ? '🏪' : '🏬'}</span>
              <div className="branch-card-main">
                <b>{b.name} {isHead && <span className="tag-main">главный</span>}</b>
                <small>📍 {b.address || b.city || 'адрес не указан'} {b.settlement ? `· ${b.settlement}` : ''}</small>
                <small>📞 {b.phone || 'телефон не указан'} · 📦 {countFor(b.id)} товаров</small>
              </div>
              <div className="branch-card-right">
                <button className="btn-view-shop" onClick={() => p.onOpenStore(b.id)}>
                  {b.id === p.currentStoreId ? 'открыт' : 'открыть'}
                </button>
              </div>
            </div>
          )
        })}
        {branches.length === 0 && (
          <div className="empty-hint">
            Пока один магазин. Добавь филиал — и он сможет продавать со своего склада,
            а покупатель увидит ближайший филиал с товаром.
          </div>
        )}
      </div>

      {head && (
        <div className="flags-card">
          <div className="flags-row">
            <div>
              <b>Показывать филиалы покупателям</b>
              <small>В магазине появится список филиалов с адресами и расстоянием</small>
            </div>
            <button
              className={`toggle ${head.showBranches ? 'on' : ''}`}
              onClick={() => { p.onSetFlags(head.id, { showBranches: !head.showBranches }); p.notify(head.showBranches ? 'Филиалы скрыты от покупателей' : '✅ Покупатели увидят филиалы') }}
            />
          </div>
          <div className="flags-row">
            <div>
              <b>Принимать заказы из филиала</b>
              <small>Покупатель сможет заказать товар из ближайшего филиала</small>
            </div>
            <button
              className={`toggle ${head.acceptBranchOrders ? 'on' : ''}`}
              onClick={() => { p.onSetFlags(head.id, { acceptBranchOrders: !head.acceptBranchOrders }); p.notify(head.acceptBranchOrders ? 'Заказы из филиалов закрыты' : '✅ Заказы из филиалов разрешены') }}
            />
          </div>
        </div>
      )}

      {form && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setForm(null)}>
          <div className="modal sm">
            <div className="modal-head">
              <div>
                <h2>＋ Новый филиал</h2>
                <p>Филиал — отдельный магазин со своим логином, адресом и складом.</p>
              </div>
              <button className="x-btn" onClick={() => setForm(null)}>✕</button>
            </div>

            <div className="field">
              <label>Название филиала</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Филиал на Рудаки" />
            </div>
            <div className="form-grid">
              <div className="field">
                <label>Логин филиала</label>
                <input value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} placeholder="filial.rudaki" autoCapitalize="none" />
              </div>
              <div className="field">
                <label>Пароль</label>
                <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="минимум 6 символов" />
              </div>
            </div>
            <div className="field">
              <label>Телефон филиала</label>
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+992 90 000 00 00" />
            </div>
            <div className="field">
              <label>Адрес из справочника</label>
              <button type="button" className="addr-btn" onClick={() => setAddrOpen(true)}>
                {address ? `📍 ${formatAddress({ ...address, street: '' })}` : '📍 Выбрать регион, район и населённый пункт'}
              </button>
              <input
                style={{ marginTop: 8 }}
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="Улица, дом (например: ул. Рудаки, 56)"
              />
            </div>

            {error && <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {error}</div>}

            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setForm(null)}>Отмена</button>
              <button className="btn-primary" disabled={busy} onClick={submit}>{busy ? 'Создаём…' : 'Создать филиал'}</button>
            </div>
          </div>
        </div>
      )}

      {addrOpen && (
        <LocationSheet
          value={address}
          title="Адрес филиала"
          notify={p.notify}
          onClose={() => setAddrOpen(false)}
          onSave={(a) => { setAddress(a); setAddrOpen(false) }}
        />
      )}
    </div>
  )
}

/* ---------------- Склад ---------------- */

function StockPage(p: {
  products: Product[]
  chain: Store[]
  stock: Record<number, Record<number, number>>
  moves: StockMove[]
  storeId: number
  notify: (m: string) => void
  onSetStock: (productId: number, storeId: number, stock: number) => Promise<{ ok: boolean; error?: string }>
  onDelta: (productId: number, storeId: number, delta: number) => Promise<{ ok: boolean; error?: string }>
  onAddProduct: () => void
}) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const total = (id: number) => p.chain.reduce((sum, b) => sum + (p.stock[id]?.[b.id] ?? 0), 0)

  const list = p.products.filter((x) =>
    !search.trim() ? true : `${x.name} ${x.brand}`.toLowerCase().includes(search.trim().toLowerCase()),
  )

  async function commit(productId: number, storeId: number) {
    const key = `${productId}:${storeId}`
    const raw = draft[key]
    if (raw == null) return
    const value = Math.max(0, Number(raw) || 0)
    const res = await p.onSetStock(productId, storeId, value)
    setDraft((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    if (!res.ok) p.notify(`⚠️ ${res.error || 'Не удалось сохранить остаток'}`)
  }

  return (
    <>
      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>📦 Остатки по филиалам</h3>
            <div className="panel-sub">
              Нажми «＋» или «−» — количество сохранится сразу. Можно вписать число руками. Где 0 — товар там не продаётся.
            </div>
          </div>
          <button className="btn-add" onClick={p.onAddProduct}>＋ Добавить товар</button>
        </div>

        <div className="stock-toolbar">
          <div className="stock-search">
            <span>🔍</span>
            <input placeholder="Найти товар…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="stock-summary">
            <span><b>{list.length}</b> товаров</span>
            <span><b>{list.reduce((sum, x) => sum + total(x.id), 0)}</b> шт на складе</span>
            <span><b>{list.filter((x) => total(x.id) === 0).length}</b> нет в наличии</span>
          </div>
        </div>

        <div className="stock-cards">
          {list.map((x) => {
            const sum = total(x.id)
            return (
              <div className={`stock-card ${sum === 0 ? 'out' : sum <= 5 ? 'low' : ''}`} key={x.id}>
                <div className="sc-head">
                  <img src={x.image} alt="" loading="lazy" />
                  <div className="sc-info">
                    <b>{x.name}</b>
                    <small>{x.brand || '—'} · {fmt(effPrice(x))} с. · {x.sku || 'без артикула'}</small>
                  </div>
                  <span className={`sc-total ${sum === 0 ? 'out' : sum <= 5 ? 'low' : 'ok'}`}>
                    {sum === 0 ? 'нет в наличии' : `${sum} шт`}
                  </span>
                </div>

                <div className="sc-rows">
                  {p.chain.map((b) => {
                    const key = `${x.id}:${b.id}`
                    const qty = p.stock[x.id]?.[b.id] ?? 0
                    return (
                      <div className="sc-row" key={b.id}>
                        <span className="sc-branch">{b.isBranch ? '🏬' : '🏪'} {b.name}</span>
                        <div className="sc-step">
                          <button
                            type="button"
                            className="sc-minus"
                            title="Убрать 1"
                            onClick={async () => { if (qty > 0) { await p.onDelta(x.id, b.id, -1); p.notify(`📤 ${x.name}: −1 шт`) } }}
                          >−</button>
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            value={draft[key] ?? String(qty)}
                            onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                            onBlur={() => commit(x.id, b.id)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            className={qty === 0 ? 'zero' : ''}
                          />
                          <button
                            type="button"
                            className="sc-plus"
                            title="Добавить 1"
                            onClick={async () => { await p.onDelta(x.id, b.id, 1); p.notify(`📥 ${x.name}: +1 шт`) }}
                          >＋</button>
                          <button
                            type="button"
                            className="sc-plus"
                            title="Добавить 5"
                            onClick={async () => { await p.onDelta(x.id, b.id, 5); p.notify(`📥 ${x.name}: +5 шт`) }}
                          >+5</button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          {list.length === 0 && (
            <div className="stock-empty">
              Пока нет товаров. Добавь первый товар — и укажи, сколько его в каждом филиале.
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <h3>🕒 История склада</h3>
        <div className="panel-sub">Кто и когда менял остатки · хранится 14 дней</div>
        {p.moves.length === 0 && <div className="empty-hint">Движений пока не было.</div>}
        {p.moves.map((m, i) => {
          const product = p.products.find((x) => x.id === m.productId)
          const store = p.chain.find((s) => s.id === m.storeId)
          return (
            <div className="move-row" key={`${m.productId}-${m.storeId}-${i}`}>
              <span className={m.delta >= 0 ? 'mv plus' : 'mv minus'}>{m.delta >= 0 ? `+${m.delta}` : m.delta}</span>
              <div>
                <b>{product?.name || `Товар №${m.productId}`}</b>
                <small>{store?.name || `Магазин №${m.storeId}`} · стало {m.stockAfter} шт · {m.reason}</small>
              </div>
              <span className="mv-date">{m.date}</span>
            </div>
          )
        })}
      </div>
    </>
  )
}


/* ---------------- Уведомления (этап 6) ---------------- */

const NOTIFY_ICONS: Record<string, string> = {
  payment_approved: '✅',
  payment_rejected: '❌',
  payment_underpaid: '💸',
  payment_new: '🧾',
  plan_expiring: '⏳',
  info: '🔔',
}

/** Звоночек в шапке: что ответил Парвиз по чекам и когда кончается тариф. */
export function NotificationsBell() {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const [items, setItems] = useState<store.AppNotification[]>([])
  const [unread, setUnread] = useState(0)
  const bellRef = useRef<HTMLButtonElement>(null)
  const dropRef = useRef<HTMLDivElement>(null)

  const reload = useCallback(() => {
    store.loadMyNotifications(30).then((list) => {
      setItems(list)
      setUnread(list.filter((n) => !n.read).length)
    })
  }, [])

  const closeDrop = useCallback(() => {
    setOpen(false)
    setPos(null)
  }, [])

  useEffect(() => {
    reload()
    store.loadUnreadNotifications().then(setUnread)
    // Без фоновых опросов: список обновляется, когда человек открывает колокольчик,
    // и при возврате на вкладку (это дешевле для сервера).
    const onFocus = () => { reload() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reload])

  // Список открыт: закрытие по клику мимо, по Esc, а также при прокрутке или
  // изменении окна (позиция фиксированная — иначе список «уедет» с кнопки).
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (dropRef.current?.contains(t) || bellRef.current?.contains(t)) return
      closeDrop()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDrop() }
    const onScroll = (e: Event) => {
      // прокрутка внутри самого списка — не повод закрывать
      if (dropRef.current && e.target instanceof Node && dropRef.current.contains(e.target)) return
      closeDrop()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', closeDrop)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', closeDrop)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, closeDrop])

  async function readAll() {
    await store.markNotificationsRead()
    setItems((prev) => prev.map((n) => ({ ...n, read: true })))
    setUnread(0)
  }

  function toggle() {
    const next = !open
    if (!next) { closeDrop(); return }
    // Позиция по кнопке: список рендерится порталом в body (position: fixed),
    // поэтому любые панели/таблицы внутри страницы не могут его перекрыть.
    const r = bellRef.current?.getBoundingClientRect()
    setPos(r ? { top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) } : { top: 56, right: 12 })
    setOpen(true)
    reload()
    // Колокольчик открыли — значит уведомления увидели: счётчик больше не висит.
    store.markNotificationsRead().then(() => { setUnread(0); setItems((prev) => prev.map((n) => ({ ...n, read: true }))) }).catch(() => {})
  }

  return (
    <div className="bell-wrap">
      <button
        ref={bellRef}
        className={`bell-btn ${unread > 0 ? 'has' : ''}`}
        onClick={toggle}
        title="Уведомления"
      >
        🔔{unread > 0 && <span className="bell-cnt">{unread}</span>}
      </button>
      {open && pos && createPortal(
        <div className="bell-drop" ref={dropRef} style={{ position: 'fixed', top: pos.top, right: pos.right, maxWidth: 'calc(100vw - 16px)' }}>
          <div className="bell-head">
            <b>Уведомления</b>
            <span style={{ display: 'flex', gap: 10 }}>
              {unread > 0 && <button className="link-mini" onClick={readAll}>Прочитать все</button>}
              {items.length > 0 && (
                <button
                  className="link-mini"
                  onClick={async () => {
                    await store.clearMyNotifications()
                    setItems([])
                    setUnread(0)
                  }}
                  title="Удалить все уведомления, чтобы база не росла"
                >
                  🗑 Очистить
                </button>
              )}
            </span>
          </div>
          {items.length === 0 ? (
            <div className="empty-hint">Пока тихо. Здесь появятся ответы по чекам и напоминания об оплате.</div>
          ) : (
            <div className="bell-list">
              {items.slice(0, 20).map((n) => (
                <div className={`bell-item ${n.read ? '' : 'unread'}`} key={n.id}>
                  <span className="bi-ic">{NOTIFY_ICONS[n.kind] || '🔔'}</span>
                  <div>
                    <b>{n.title}</b>
                    {n.body && <small>{n.body}</small>}
                    <em>{n.createdAt}</em>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}

/* ---------------- Мой тариф ---------------- */

function PlanPage(p: { store: Store; headStore: Store; notify: (m: string) => void }) {
  // Тариф и срок оплаты считаются на головной магазин: филиалы работают на нём же.
  const head = p.headStore
  const [plans, setPlans] = useState<store.PlanRow[]>([])
  const [payments, setPayments] = useState<store.SellerPayment[]>([])
  const [cards, setCards] = useState<store.PaymentCard[]>([])
  const [subs, setSubs] = useState<store.Subscription[]>([])
  const [payPlan, setPayPlan] = useState<store.PlanRow | null>(null)
  const [receipt, setReceipt] = useState({ url: '', preview: '', text: '', note: '', cardId: 0 })
  const [receiptUploading, setReceiptUploading] = useState(false)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(() => {
    store.loadPlans().then(setPlans)
    store.loadMySellerPayments(head.id).then(setPayments)
    store.loadMySubscriptions(head.id).then(setSubs)
    store.loadPaymentCards().then((list) => setCards(list.filter((c) => c.active)))
  }, [head.id])

  useEffect(() => { reload() }, [reload])

  // Автопроверка: то же, что увидит Парвиз в очереди чеков.
  const check = payPlan && receipt.text.trim() ? checkReceipt(receipt.text, payPlan.price) : null

  /** Фото чека: сжимаем в браузере и кладём в Storage — Парвиз откроет его в очереди. */
  async function onReceiptFile(files: FileList | null) {
    const file = files?.[0]
    if (!file) return
    setReceiptUploading(true)
    const r = await store.uploadReceiptPhoto(head.id, file, file.name)
    setReceiptUploading(false)
    if (!r.ok || !r.url) {
      p.notify('⚠️ ' + (r.error || 'Не удалось загрузить чек'))
      return
    }
    setReceipt((prev) => ({ ...prev, url: r.url as string, preview: r.previewUrl || (r.url as string) }))
    p.notify(`🧾 Чек прикреплён${r.bytes ? ` (${humanBytes(r.bytes)})` : ''} — Парвиз увидит его в очереди`)
  }

  async function sendReceipt() {
    if (!payPlan) return
    if (!receipt.url && !receipt.text.trim()) {
      p.notify('⚠️ Прикрепи фото чека')
      return
    }
    setBusy(true)
    const r = await store.submitSellerPayment({
      storeId: head.id,
      planCode: payPlan.code,
      receiptUrl: receipt.url.trim(),
      receiptText: receipt.text.trim(),
      note: receipt.note.trim(),
      cardId: receipt.cardId || null,
      autoCheck: check ? receiptAutoCheck(check) : {},
    })
    setBusy(false)
    if (!r.ok) { p.notify('⚠️ ' + (r.error || 'Не удалось отправить чек')); return }
    p.notify('🧾 Чек отправлен — Парвиз проверит и включит доступ')
    setPayPlan(null)
    setReceipt({ url: '', preview: '', text: '', note: '', cardId: 0 })
    reload()
  }

  function copyCard(card: store.PaymentCard) {
    const value = card.cardNumber || card.phone
    try {
      navigator.clipboard?.writeText(value)
      p.notify('📋 Скопировано: ' + value)
    } catch {
      p.notify('Номер: ' + value)
    }
  }

  const daysLeft = (() => {
    const raw = head.paidUntil
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw || '')
    if (!m) return null
    const until = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime()
    const diff = Math.ceil((until - Date.now()) / 86400000)
    return Number.isFinite(diff) ? diff : null
  })()

  const current = plans.find((x) => x.code === head.plan)
  const pending = payments.filter((x) => x.status === 'pending').length

  return (
    <>
      <div className="panel">
        <h3>💳 Мой тариф</h3>
        <div className="panel-sub">Магазин и все его филиалы работают на одном тарифе.</div>
        <div className="plan-current">
          <div>
            <b>{current?.name || head.plan || 'Пробный'}</b>
            <small>
              {head.access === 'active'
                ? 'Доступ активен'
                : head.access === 'trial' && head.plan !== 'trial'
                  ? 'Тариф выбран — ждём оплату, доступ пока пробный'
                  : head.access === 'trial'
                    ? 'Пробный период'
                    : head.access === 'paused'
                      ? 'Пауза — оплатите тариф'
                      : 'Требует оплаты'}
            </small>
          </div>
          <div className="plan-until">
            {head.paidUntil && head.paidUntil !== '—'
              ? <>оплачено до <b>{head.paidUntil}</b>{daysLeft != null && <span className={daysLeft <= 5 ? 'soon' : ''}>{daysLeft >= 0 ? ` · осталось ${daysLeft} дн.` : ' · срок истёк'}</span>}</>
              : <span>дата окончания не указана</span>}
          </div>
        </div>
        {daysLeft != null && daysLeft <= 5 && (
          <div className="note-box warn">
            ⏳ {daysLeft >= 0 ? `Осталось ${daysLeft} дн.` : 'Срок оплаты истёк.'} Продлите тариф — иначе магазин закроется и товары исчезнут из каталога.
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Тарифы BozorTJ</h3>
        <div className="panel-sub">Цены и условия задаёт Парвиз — здесь всегда актуальные. Оплата — переводом, чек проверяет Парвиз.</div>
        <div className="tariff-row">
          {plans.map((t) => (
            <div className={`tariff-card ${head.plan === t.code ? 'on' : ''}`} key={t.code}>
              {t.badge ? <span className="plan-badge">{t.badge}</span> : null}
              <b>{t.name}</b>
              <div className="tariff-price">{t.price === 0 ? '0' : fmt(t.price)} <small>с. / {t.days} дн.</small></div>
              <span>{t.period}</span>
              {t.features.length > 0 && (
                <ul className="tariff-features">
                  {t.features.map((f) => <li key={f}>{f}</li>)}
                </ul>
              )}
              <button className="btn-view-shop" onClick={() => { setPayPlan(t); setReceipt({ url: '', preview: '', text: '', note: '', cardId: cards[0]?.id || 0 }) }}>
                {head.plan === t.code ? 'Продлить' : `Перейти на «${t.name}»`}
              </button>
            </div>
          ))}
          {plans.length === 0 && <div className="empty-hint">Тарифы загружаются…</div>}
        </div>
      </div>

      <div className="panel">
        <h3>🧾 Мои чеки за тариф {pending > 0 && <span className="cnt">{pending}</span>}</h3>
        <div className="panel-sub">Отправил чек — Парвиз подтверждает его в админке, доступ продлевается автоматически, а ответ приходит уведомлением.</div>
        {payments.length === 0 ? (
          <div className="empty-hint">Чеков пока нет. Нажми «Продлить» у нужного тарифа и пришли чек банка.</div>
        ) : (
          <div className="my-payments">
            {payments.map((x) => (
              <div className="my-pay-row" key={x.id}>
                <span className={`pill ${x.status === 'approved' ? 'paid' : x.status === 'rejected' ? 'cancelled' : x.status === 'underpaid' ? 'new' : 'new'}`}>
                  {x.status === 'approved' ? '✓ Подтверждён' : x.status === 'rejected' ? '❌ Отклонён' : x.status === 'underpaid' ? '💸 Недоплата' : '⏳ На проверке'}
                </span>
                <div className="my-pay-main">
                  <b>{plans.find((pl) => pl.code === x.planCode)?.name || x.planCode} · {fmt(x.amount)} с.</b>
                  <small>
                    {x.createdAt}
                    {x.autoAmount != null && ` · в чеке ${fmt(x.autoAmount)} с.`}
                    {x.reviewNote ? ` · ${x.reviewNote}` : ''}
                  </small>
                </div>
                {x.receiptUrl && <a className="receipt-link" href={x.receiptUrl} target="_blank" rel="noreferrer">чек</a>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <h3>📚 История подписок</h3>
        <div className="panel-sub">Что оплачено, на какой срок и до какой даты действует доступ.</div>
        {subs.length === 0 ? (
          <div className="empty-hint">Пока пусто — первая подписка появится после подтверждения первого чека.</div>
        ) : (
          <div className="subs-list">
            {subs.map((s) => (
              <div className="sub-row" key={s.id}>
                <span className="sub-ic">{s.source === 'manual' ? '✍️' : '🧾'}</span>
                <div className="sub-main">
                  <b>{s.planName || s.planCode} · {fmt(s.amount)} с. / {s.days} дн.</b>
                  <small>
                    {s.startsOn} → {s.endsOn} · {s.source === 'manual' ? 'выдал Парвиз' : s.source === 'receipt' ? 'по чеку' : s.source}
                  </small>
                </div>
                <span className="pill paid">{s.endsOn}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {payPlan && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setPayPlan(null)}>
          <div className="modal sm">
            <div className="modal-head">
              <div>
                <h2>💳 Оплата тарифа «{payPlan.name}»</h2>
                <p>{payPlan.price === 0 ? 'Бесплатно' : `${fmt(payPlan.price)} с.`} за {payPlan.days} дней. После проверки чека доступ продлится автоматически.</p>
              </div>
              <button className="x-btn" onClick={() => setPayPlan(null)}>✕</button>
            </div>

            <div className="pay-step">
              <span>1</span>
              <div>
                <b>Переведи {payPlan.price === 0 ? '0' : fmt(payPlan.price)} с.</b>
                <small>на реквизиты BozorTJ — выбери удобные</small>
              </div>
            </div>
            {cards.length === 0 ? (
              <div className="note-box warn">
                💳 Реквизиты ещё не заполнены. Спросите у Парвиза номер карты — и пришлите чек ниже.
              </div>
            ) : (
              <div className="pay-cards">
                {cards.map((c) => (
                  <button
                    key={c.id}
                    className={`pay-card ${receipt.cardId === c.id ? 'on' : ''}`}
                    onClick={() => setReceipt({ ...receipt, cardId: c.id })}
                  >
                    <span className="pc-ic">💳</span>
                    <span className="pc-main">
                      <b>{c.title}</b>
                      <small>{c.cardNumber ? prettyCardNumber(c.cardNumber) : c.phone}{c.holder ? ` · ${c.holder}` : ''}</small>
                      {c.note && <small className="pc-note">{c.note}</small>}
                    </span>
                    <span
                      className="pc-copy"
                      onClick={(e) => { e.stopPropagation(); copyCard(c) }}
                      title="Скопировать номер"
                    >📋</span>
                  </button>
                ))}
              </div>
            )}

            <div className="pay-step">
              <span>2</span>
              <div>
                <b>Прикрепи фото чека</b>
                <small>сфотографируй экран банка или квитанцию — этого достаточно, ссылку искать не нужно</small>
              </div>
            </div>

            <div className="field">
              <label>Фото чека</label>
              <label className="photo-drop">
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  disabled={receiptUploading}
                  onChange={(e) => onReceiptFile(e.target.files)}
                />
                <div className="big">{receiptUploading ? '⏳' : receipt.url ? '✅' : '🧾'}</div>
                <b>
                  {receiptUploading
                    ? 'Загружаем чек…'
                    : receipt.url
                      ? 'Чек прикреплён — нажми, чтобы заменить'
                      : 'Нажми и выбери фото чека'}
                </b>
                <span>фото сжимается автоматически · можно снять камерой</span>
              </label>
              {receipt.url && (
                <div className="photo-previews">
                  <span className="pp">
                    <img src={receipt.preview || receipt.url} alt="Чек" />
                    <button type="button" onClick={() => setReceipt({ ...receipt, url: '' })}>✕</button>
                  </span>
                </div>
              )}
            </div>
            <div className="field">
              <label>Текст перевода — по желанию</label>
              <textarea
                rows={2}
                value={receipt.text}
                onChange={(e) => setReceipt({ ...receipt, text: e.target.value })}
                placeholder="Перевод 149 с. на карту 5100 **** 4567, 29.12.2026, статус: успешный"
              />
              <div className="hint">Если фото не получилось — хватит и текста перевода.</div>
            </div>

            {check && (
              <div className={`receipt-check ${check.verdict === 'ok' ? 'ok' : check.verdict === 'underpaid' ? 'bad' : 'warn'}`}>
                <b>{check.summary}</b>
                <div className="rc-meta">
                  {check.statusConfirmed ? '✓ операция успешна' : 'операция не подтверждена'}
                  {check.date ? ` · ${check.date}` : ''}
                  {check.cardLast4 ? ` · карта **** ${check.cardLast4}` : ''}
                  {check.provider ? ` · ${providerLabel(check.provider)}` : ''}
                </div>
                {check.warnings.length > 0 && (
                  <ul className="rc-warn">
                    {check.warnings.map((w) => <li key={w}>{w}</li>)}
                  </ul>
                )}
              </div>
            )}

            <div className="field">
              <label>Комментарий</label>
              <input value={receipt.note} onChange={(e) => setReceipt({ ...receipt, note: e.target.value })} placeholder="оплатил с карты Дилноза" />
            </div>
            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setPayPlan(null)}>Отмена</button>
              <button
                className="btn-primary"
                disabled={busy || receiptUploading || (!receipt.url && !receipt.text.trim())}
                onClick={sendReceipt}
              >
                {busy ? 'Отправляю…' : 'Отправить чек на проверку'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/* ---------------- Отзывы покупателей ---------------- */

function SellerReviewsPage(p: { notify: (m: string) => void }) {
  const [rows, setRows] = useState<store.ProductReview[]>([])
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(0)

  useEffect(() => {
    let alive = true
    store.loadSellerReviews(30)
      .then((list) => { if (alive) { setRows(list); setLoading(false) } })
      .catch(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  const send = async (id: number) => {
    const text = (draft[id] || '').trim()
    if (!text) return
    setBusy(id)
    const r = await store.replySellerReview(id, text)
    setBusy(0)
    if (!r.ok) { p.notify('⚠️ ' + (r.error || 'Не удалось отправить ответ')); return }
    setRows((list) => list.map((x) => (x.id === id ? { ...x, reply: text } : x)))
    setDraft((d) => ({ ...d, [id]: '' }))
    p.notify('✅ Ответ отправлен покупателю')
  }

  return (
    <div className="panel" style={{ maxWidth: 760 }}>
      <h3>⭐ Отзывы покупателей</h3>
      <div className="panel-sub">Отзыв может оставить только тот, кто получил товар. Здесь вы отвечаете покупателю — ответ увидят все.</div>
      {loading && <div className="hint">Загружаю отзывы…</div>}
      {!loading && rows.length === 0 && <div className="empty-state"><div className="big">⭐</div><h3>Отзывов пока нет</h3><p>Они появятся, когда покупатели получат заказы и нажмут «Получил».</p></div>}
      {rows.map((r) => (
        <div className="rev-item" key={r.id} style={{ marginTop: 8 }}>
          <div className="rev-top">
            <b>{r.author}</b>
            <span className="rev-stars">{'★'.repeat(r.rating)}</span>
            <span className="rev-date">{r.createdAt}</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>{r.productName}</div>
          {r.text ? <div className="rev-text">{r.text}</div> : null}
          {r.reply ? (
            <div className="rev-reply"><b>Ваш ответ:</b> {r.reply}</div>
          ) : (
            <div className="rev-reply-row">
              <input
                className="rev-input"
                placeholder="Ответить покупателю…"
                value={draft[r.id] || ''}
                maxLength={600}
                onChange={(e) => setDraft((d) => ({ ...d, [r.id]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === 'Enter') send(r.id) }}
              />
              <button className="rev-send" disabled={busy === r.id || !(draft[r.id] || '').trim()} onClick={() => send(r.id)}>
                {busy === r.id ? '…' : 'Ответить'}
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
