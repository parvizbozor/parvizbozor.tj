import { useMemo, useState } from 'react'
import type { Category, DemoOrder, Product, Promo, StatusKey, Store, Zone } from './data'
import { STATUS_FLOW, STATUS_LABELS, effPrice, fmt } from './data'

export const ACCESS_LABELS: Record<Store['access'], string> = {
  active: 'Доступ активен',
  trial: 'Пробный доступ',
  pending: 'Ждёт одобрения',
  paused: 'Пауза (не оплачено)',
  blocked: 'Заблокирован',
}

type AdminPage = 'dash' | 'products' | 'orders' | 'promos' | 'delivery' | 'settings'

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
  onSaveProduct: (p: Product, isNew: boolean) => void
  onDeleteProduct: (id: number) => void
  onToggleProduct: (id: number) => void
  onStockDelta: (id: number, delta: number) => void
  onUpdateOrder: (id: number, patch: Partial<DemoOrder>) => void
  onAddPromo: (p: Omit<Promo, 'id' | 'used'>) => void
  onTogglePromo: (id: number) => void
  onDeletePromo: (id: number) => void
  onUpdateZone: (z: Zone) => void
  onAddZone: (z: Omit<Zone, 'id'>) => void
  onDeleteZone: (id: number) => void
  onSaveSettings: (name: string, phone: string) => void
}

const PAGE_TITLES: Record<AdminPage, { title: string; sub: string }> = {
  dash: { title: 'Обзор магазина', sub: 'Главные цифры и последние заказы' },
  products: { title: 'Товары', sub: 'Добавляй товар, фото, цену и скидку — он сразу появится в магазине' },
  orders: { title: 'Заказы', sub: 'Принимай заказы и меняй статусы — покупатель увидит изменения' },
  promos: { title: 'Акции и промокоды', sub: 'Скидки для покупателей без помощи программиста' },
  delivery: { title: 'Доставка', sub: 'Города Таджикистана, стоимость и бесплатная доставка от суммы' },
  settings: { title: 'Настройки магазина', sub: 'Название, телефон и контакты — видно в магазине' },
}

const catName = (slug: string, list: Category[]) => list.find((c) => c.slug === slug)?.name || slug
const payMethodLabel = (m: DemoOrder['paymentMethod']) => (m === 'cash' ? 'При получении' : 'Онлайн (чек)')
const payStatusLabel = (s: DemoOrder['paymentStatus']) =>
  s === 'paid' ? '✓ Оплачен' : s === 'underpaid' ? '⚠ Недоплата' : s === 'pending' ? '⏳ Ожидание' : s === 'refunded' ? '↩ Возвращён' : 'Не оплачен'

export default function Admin(props: AdminProps) {
  const [page, setPage] = useState<AdminPage>('dash')
  const [globalQuery, setGlobalQuery] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null)
  const [editing, setEditing] = useState<Product | null>(null)
  const [showForm, setShowForm] = useState(false)
  const { products, orders, promos, zones } = props
  const selectedStore = props.stores.find((s) => s.id === props.storeId) || props.stores[0]
  const storeProducts = useMemo(
    () => products.filter((p) => p.storeId === selectedStore?.id),
    [products, selectedStore?.id],
  )
  const sellerOrders = useMemo<DemoOrder[]>(() => {
    const list: DemoOrder[] = []
    for (const o of orders) {
      const items = o.items.filter((it) => products.find((p) => p.id === it.productId)?.storeId === selectedStore?.id)
      if (!items.length) continue
      const subtotal = items.reduce((sum, it) => sum + it.price * it.qty, 0)
      const discount = o.subtotal > 0 ? Math.round((o.discount * subtotal) / o.subtotal) : 0
      const delivery = items.length === o.items.length ? o.delivery : 0
      list.push({ ...o, items, subtotal, discount, delivery, total: subtotal - discount + delivery })
    }
    return list
  }, [orders, products, selectedStore?.id])

  const newCount = sellerOrders.filter((o) => o.status === 'new').length
  const revenue = sellerOrders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + o.total, 0)
  const lowStock = storeProducts.filter((p) => p.active && p.stock <= 5)
  const topProducts = [...storeProducts].sort((a, b) => b.sales - a.sales).slice(0, 5)
  const maxSales = topProducts[0]?.sales || 1
  const selectedOrder = sellerOrders.find((o) => o.id === selectedOrderId) || orders.find((o) => o.id === selectedOrderId) || null

  const nav: { key: AdminPage; icon: string; label: string; badge?: number }[] = [
    { key: 'dash', icon: '📊', label: 'Обзор' },
    { key: 'products', icon: '📦', label: 'Товары' },
    { key: 'orders', icon: '🛒', label: 'Заказы', badge: newCount },
    { key: 'promos', icon: '🎁', label: 'Акции и промокоды' },
    { key: 'delivery', icon: '🚚', label: 'Доставка' },
    { key: 'settings', icon: '⚙️', label: 'Настройки' },
  ]

  return (
    <div className="admin-shell">
      <aside className="admin-side">
        <div className="logo"><img className="side-icon" src="./bozortj-icon.png" alt="" />{(() => { const m = props.shopName.match(/^(.*?)(TJ|ТЈ)$/i); return m ? <>{m[1]}<b>{m[2]}</b></> : props.shopName })()}<small>Панель магазина</small></div>
        <nav className="side-nav">
          {nav.map((n) => (
            <button key={n.key} className={page === n.key ? 'on' : ''} onClick={() => setPage(n.key)}>
              {n.icon} {n.label}
              {n.badge != null && n.badge > 0 && <span className="cnt">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <div className="side-user">
          <div className="ava">В</div>
          <div><b>Владелец</b><span>Главный админ</span></div>
          <button title="Выйти" onClick={props.onLogout}>⏻</button>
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
                📍 {selectedStore.city} · доступ оплачен до {selectedStore.paidUntil} · тариф «{selectedStore.plan}» · комиссия платформы {selectedStore.commission}%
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
          <div>
            <h1>{PAGE_TITLES[page].title}</h1>
            <div className="sub">{PAGE_TITLES[page].sub}</div>
          </div>
          <div className="top-search">
            <span>🔍</span>
            <input placeholder="Поиск по товарам и заказам…" value={globalQuery} onChange={(e) => setGlobalQuery(e.target.value)} />
          </div>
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
                <div className="sl">Выручка по заказам</div>
                <div className="sd">▲ {sellerOrders.filter((o) => o.status !== 'cancelled').length} завершённых заказов</div>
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
          />
        )}

        {page === 'orders' && (
          <OrdersPage
            orders={sellerOrders}
            query={globalQuery}
            onOpen={(id) => setSelectedOrderId(id)}
          />
        )}

        {page === 'promos' && (
          <PromosPage promos={promos} notify={props.notify} onAdd={props.onAddPromo} onToggle={props.onTogglePromo} onDelete={props.onDeletePromo} />
        )}

        {page === 'delivery' && (
          <DeliveryPage zones={zones} notify={props.notify} onUpdate={props.onUpdateZone} onAdd={props.onAddZone} onDelete={props.onDeleteZone} />
        )}

        {page === 'settings' && selectedStore && (
          <SettingsPage
            key={selectedStore.id}
            shopName={selectedStore.name}
            shopPhone={selectedStore.phone}
            notify={props.notify}
            onSave={(name, phone) => props.onUpdateStore(selectedStore.id, { name, phone })}
          />
        )}
      </main>

      {showForm && (
        <ProductFormModal
          initial={editing}
          categories={props.categories}
          notify={props.notify}
          onClose={() => setShowForm(false)}
          onSave={(p, isNew) => {
            props.onSaveProduct({ ...p, storeId: isNew ? selectedStore.id : p.storeId || selectedStore.id }, isNew)
            setShowForm(false)
          }}
        />
      )}

      {selectedOrder && (
        <OrderDetailModal
          order={selectedOrder}
          notify={props.notify}
          onClose={() => setSelectedOrderId(null)}
          onUpdate={(patch) => props.onUpdateOrder(selectedOrder.id, patch)}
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
                </td>
                <td><button className={`toggle ${x.active ? 'on' : ''}`} title={x.active ? 'Показывается в магазине' : 'Скрыт из магазина'} onClick={() => p.onToggle(x.id)} /></td>
                <td>
                  <div className="row-actions">
                    <button className="icon-act" title="Изменить" onClick={() => p.onEdit(x)}>✏️</button>
                    <button className="icon-act danger" title="Удалить" onClick={() => { if (window.confirm('Удалить этот товар из дизайна?')) { p.onDelete(x.id); p.notify('🗑 Товар удалён (дизайн)') } }}>🗑</button>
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
    stock: 10, image: '', images: [], rating: 5, reviews: 0, sales: 0, description: '', specs: {}, active: true,
  }
}

function ProductFormModal(p: {
  initial: Product | null; categories: Category[]; notify: (m: string) => void
  onClose: () => void; onSave: (prod: Product, isNew: boolean) => void
}) {
  const isNew = !p.initial
  const [d, setD] = useState<Product>(() => (p.initial ? { ...p.initial, images: [...p.initial.images] } : blankProduct()))
  const [specsText, setSpecsText] = useState(() =>
    p.initial ? Object.entries(p.initial.specs).map(([k, v]) => `${k}: ${v}`).join('\n') : 'Экран: \nПамять: \nКамера: ',
  )
  const [imgUrl, setImgUrl] = useState('')
  const [error, setError] = useState('')

  const set = (patch: Partial<Product>) => setD((prev) => ({ ...prev, ...patch }))

  function onFiles(files: FileList | null) {
    if (!files) return
    Array.from(files).forEach((file) => {
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result)
        setD((prev) => ({ ...prev, images: [...prev.images, url], image: prev.image || url }))
      }
      reader.readAsDataURL(file)
    })
    p.notify('🖼 Фото добавлено в дизайн (пока без сервера)')
  }

  function save() {
    if (!d.name.trim()) return setError('Заполни название товара.')
    if (!(d.price > 0)) return setError('Укажи цену больше нуля.')
    const specs: Record<string, string> = {}
    specsText.split('\n').forEach((line) => {
      const idx = line.indexOf(':')
      if (idx > 0) specs[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
    })
    p.onSave(
      { ...d, name: d.name.trim(), images: d.images.length ? d.images : d.image ? [d.image] : [], image: d.images[0] || d.image, specs },
      isNew,
    )
    p.notify(isNew ? '✅ Товар добавлен — он уже в магазине!' : '✅ Товар обновлён')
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
            <input type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.target.files)} />
            <div className="big">🖼️</div>
            <b>Нажми и загрузи фото с компьютера</b>
            <span>можно несколько · первое фото — главное</span>
          </label>
          <div style={{ display: 'flex', gap: 8, marginTop: 9 }}>
            <input style={{ flex: 1, border: '1.5px solid var(--line)', borderRadius: 11, padding: '9px 11px', fontSize: 13 }} placeholder="…или вставь ссылку на фото (URL)" value={imgUrl} onChange={(e) => setImgUrl(e.target.value)} />
            <button type="button" className="btn-view-shop" onClick={() => { if (imgUrl.trim()) { setD((prev) => ({ ...prev, images: [...prev.images, imgUrl.trim()], image: prev.image || imgUrl.trim() })); setImgUrl('') } }}>Добавить</button>
          </div>
          {d.images.length > 0 && (
            <div className="photo-previews">
              {d.images.map((im, i) => (
                <span className="pp" key={i}>
                  <img src={im} alt="" />
                  <button type="button" onClick={() => setD((prev) => ({ ...prev, images: prev.images.filter((_, x) => x !== i), image: prev.images.find((_, x) => x !== i) || '' }))}>✕</button>
                  {i === 0 && <span style={{ position: 'absolute', bottom: -6, left: 0, right: 0, textAlign: 'center', fontSize: 9.5, fontWeight: 800, color: '#2563eb' }}>ГЛАВНОЕ</span>}
                </span>
              ))}
            </div>
          )}
          <div className="hint">В рабочей версии фото загрузятся на сервер и будут доступны покупателям. Сейчас — только превью на экране.</div>
        </div>

        <div className="form-grid">
          <div className="field full">
            <label>Название товара *</label>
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
            <label>Цена, сомони *</label>
            <input type="number" min={0} placeholder="4200" value={d.price || ''} onChange={(e) => set({ price: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label>Артикул (SKU)</label>
            <input placeholder="SAM-S24-128" value={d.sku} onChange={(e) => set({ sku: e.target.value })} />
          </div>
          <div className="field">
            <label>Количество на складе</label>
            <input type="number" min={0} value={d.stock} onChange={(e) => set({ stock: Math.max(0, Number(e.target.value)) })} />
            <div className="hint">Когда станет 0 — товар покажет «Нет в наличии»</div>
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
          <button className="btn-primary" onClick={save}>{isNew ? 'Добавить товар' : 'Сохранить изменения'}</button>
        </div>
      </div>
    </div>
  )
}

/* ---------------- Заказы ---------------- */

function OrdersPage(p: { orders: DemoOrder[]; query: string; onOpen: (id: number) => void }) {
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
          <thead><tr><th>Заказ</th><th>Покупатель</th><th>Город</th><th>Товары</th><th>Сумма</th><th>Оплата</th><th>Статус</th><th /></tr></thead>
          <tbody>
            {filtered.sort((a, b) => b.number - a.number).map((o) => (
              <tr key={o.id} className="clickable" onClick={() => p.onOpen(o.id)}>
                <td><b style={{ color: o.status === 'new' ? '#2563eb' : undefined }}>№ {o.number}</b><div className="muted">{o.date}</div></td>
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
            {filtered.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', color: '#64748b', padding: '26px 0' }}>Заказов нет в этой категории.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function OrderDetailModal(p: { order: DemoOrder; notify: (m: string) => void; onClose: () => void; onUpdate: (patch: Partial<DemoOrder>) => void }) {
  const o = p.order
  const curIdx = STATUS_FLOW.indexOf(o.status)
  return (
    <div className="modal-bg" onClick={p.onClose}>
      <div className="modal sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Заказ № {o.number} <span className={`pill ${o.status}`} style={{ verticalAlign: 'middle', marginLeft: 6 }}>{STATUS_LABELS[o.status]}</span></h2>
            <p>{o.date} · покупатель увидит этот статус в своём приложении</p>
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

        <h3 style={{ fontSize: 15, margin: '18px 0 4px' }}>Статус заказа</h3>
        <div className="status-flow-btns">
          {STATUS_FLOW.map((s, i) => (
            <button
              key={s}
              className={`sf-btn ${o.status === s ? 'cur' : i === curIdx + 1 ? 'next' : ''}`}
              onClick={() => { p.onUpdate({ status: s }); p.notify(`✅ Заказ №${o.number}: статус «${STATUS_LABELS[s]}» — покупатель получит уведомление`) }}
            >
              {s === o.status ? '● ' : i === curIdx + 1 ? '→ ' : ''}{STATUS_LABELS[s]}
            </button>
          ))}
          <button className="sf-btn" style={{ color: '#991b1b', borderColor: '#fecaca' }} onClick={() => { p.onUpdate({ status: 'cancelled' }); p.notify(`❌ Заказ №${o.number} отменён`) }}>Отменить заказ</button>
        </div>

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
                <td><button className="icon-act danger" onClick={() => { if (window.confirm(`Удалить промокод ${x.code}?`)) p.onDelete(x.id) }}>🗑</button></td>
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

function DeliveryPage(p: {
  zones: Zone[]; notify: (m: string) => void
  onUpdate: (z: Zone) => void; onAdd: (z: Omit<Zone, 'id'>) => void; onDelete: (id: number) => void
}) {
  const [city, setCity] = useState('')
  const [cost, setCost] = useState('')
  const [freeFrom, setFreeFrom] = useState('')
  const [days, setDays] = useState('2–3 дня')
  return (
    <>
      <div className="panel">
        <h3>Города и стоимость доставки</h3>
        <div className="panel-sub">Эти цены покупатель увидит при оформлении. Изменения применяются сразу — проверь после сохранения в магазине.</div>
        <table className="tbl">
          <thead><tr><th>Город</th><th>Стоимость, с.</th><th>Бесплатно от, с.</th><th>Срок</th><th /></tr></thead>
          <tbody>
            {p.zones.map((z) => (
              <tr key={z.id}>
                <td><b>{z.city}</b></td>
                <td><input className="inline-num" type="number" value={z.cost} onChange={(e) => p.onUpdate({ ...z, cost: Number(e.target.value) })} /></td>
                <td><input className="inline-num" type="number" value={z.freeFrom ?? ''} placeholder="—" onChange={(e) => p.onUpdate({ ...z, freeFrom: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                <td><input style={{ border: '1.5px solid var(--line)', borderRadius: 9, padding: '6px 9px', fontSize: 13, fontWeight: 600, width: 130 }} value={z.days} onChange={(e) => p.onUpdate({ ...z, days: e.target.value })} /></td>
                <td><button className="icon-act danger" onClick={() => { if (window.confirm(`Убрать город ${z.city} из доставки?`)) p.onDelete(z.id) }}>🗑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h3>Добавить город</h3>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', marginTop: 10 }}>
          <input style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, flex: 1, minWidth: 180 }} placeholder="Город, напр. Вандж" value={city} onChange={(e) => setCity(e.target.value)} />
          <input type="number" style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, width: 150 }} placeholder="Доставка, с." value={cost} onChange={(e) => setCost(e.target.value)} />
          <input type="number" style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, width: 170 }} placeholder="Бесплатно от, с." value={freeFrom} onChange={(e) => setFreeFrom(e.target.value)} />
          <input style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: '11px 13px', fontSize: 14, width: 140 }} placeholder="Срок" value={days} onChange={(e) => setDays(e.target.value)} />
          <button className="btn-add" onClick={() => {
            if (!city.trim() || cost === '') return p.notify('⚠️ Укажи город и стоимость доставки')
            p.onAdd({ city: city.trim(), cost: Number(cost), freeFrom: freeFrom === '' ? null : Number(freeFrom), days: days.trim() || '2–3 дня' })
            setCity(''); setCost(''); setFreeFrom('')
            p.notify('🚚 Город добавлен в доставку')
          }}>＋ Добавить</button>
        </div>
      </div>
    </>
  )
}

/* ---------------- Настройки ---------------- */

function SettingsPage(p: {
  shopName: string; shopPhone: string; notify: (m: string) => void
  onSave: (name: string, phone: string) => void
}) {
  const [name, setName] = useState(p.shopName)
  const [phone, setPhone] = useState(p.shopPhone)
  const [email, setEmail] = useState('info@bozortj.tj')
  const [address, setAddress] = useState('г. Душанбе, пр. Рудаки, 12')
  const [hours, setHours] = useState('Пн–Сб 09:00–20:00')
  return (
    <>
      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>Основное</h3>
        <div className="panel-sub">Название и телефон магазина покупатель увидит на карточках его товаров в BozorTJ</div>
        <div className="form-grid">
          <div className="field">
            <label>Название магазина</label>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>Телефон магазина</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="field">
            <label>Email</label>
            <input value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label>Валюта</label>
            <input value="Сомони (TJS)" disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Адрес магазина</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="field">
            <label>Время работы</label>
            <input value={hours} onChange={(e) => setHours(e.target.value)} />
          </div>
        </div>
        <button className="btn-primary" style={{ flex: 'none', padding: '13px 30px', marginTop: 6 }} onClick={() => { p.onSave(name.trim() || p.shopName, phone); p.notify('✅ Настройки сохранены — посмотри магазин!') }}>
          Сохранить настройки
        </button>
      </div>

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🧩 Что подключим после дизайна</h3>
        <div className="panel-sub">Сейчас это только внешний вид, данные живут в браузере</div>
        {[
          ['🗄️ База данных (SQL в Supabase)', 'ты сделаешь сам позже — структура таблиц уже описана в плане'],
          ['💳 Твой способ оплаты', 'расскажешь следующим сообщением — подключим вместо карточки «Скоро»'],
          ['🔐 Настоящий вход админа', 'логин и пароль будут защищать панель от чужих людей'],
          ['🔔 Уведомления', 'push покупателю о статусе заказа и сообщение тебе о новом заказе'],
          ['📱 Файл приложения Android', 'соберём установщик из этого дизайна для Google Play'],
        ].map(([t, d]) => (
          <div className="low-item" key={t}>
            <div>
              <div style={{ fontWeight: 700 }}>{t}</div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{d}</div>
            </div>
            <span className="pill unpaid" style={{ marginLeft: 'auto' }}>потом</span>
          </div>
        ))}
      </div>
    </>
  )
}
