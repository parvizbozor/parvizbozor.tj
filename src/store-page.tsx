// BozorTJ · программа покупателя — страница магазина.
//
// Открывается тапом по названию магазина в карточке товара (или на странице товара).
// Показывает: визитку магазина, все его товары с фильтром и сортировкой,
// список филиалов с расстоянием от выбранного покупателем адреса.
import { useMemo, useState } from 'react'
import type { Category, Product, Store } from './data'
import { effPrice, fmt } from './data'
import { distanceKm, type AddressValue } from './lib/locations'

type SortKey = 'popular' | 'cheap' | 'expensive' | 'new'

interface Props {
  store: Store
  stores: Store[]
  products: Product[]
  categories: Category[]
  address: AddressValue | null
  /** Остатки по филиалам: { productId: { storeId: stock } } — этап 4. */
  stockByBranch?: Record<number, Record<number, number>>
  favs: number[]
  onAddToCart: (id: number, qty?: number) => void
  onToggleFav: (id: number) => void
  onOpenProduct: (id: number) => void
  onOpenStore: (id: number) => void
  onBack: () => void
  notify: (msg: string) => void
  onAddress: () => void
}

export default function StorePage(props: Props) {
  const { store, notify } = props
  const [cat, setCat] = useState('all')
  const [sort, setSort] = useState<SortKey>('popular')
  const [onlyHere, setOnlyHere] = useState(false)

  const headId = store.parentId ?? store.id
  const head = props.stores.find((s) => s.id === headId) || store
  const branches = useMemo(() => {
    return props.stores.filter((s) => s.id === headId || s.parentId === headId)
  }, [props.stores, headId])

  // 4.3: выключенный флаг «показывать филиалы покупателям» → обычный магазин.
  const branchMode = !!head.showBranches && branches.length > 1

  /** Сколько товара этого наименования есть в открытом филиале. */
  const stockHere = (productId: number): number | null => {
    const value = props.stockByBranch?.[productId]?.[store.id]
    return value === undefined ? null : value
  }

  const own = useMemo(() => props.products.filter((p) => p.storeId === store.id && p.active !== false), [props.products, store.id])

  const catCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const p of own) map.set(p.category, (map.get(p.category) || 0) + 1)
    return map
  }, [own])

  const shown = useMemo(() => {
    let list = own
    if (cat !== 'all') list = list.filter((p) => p.category === cat)
    if (onlyHere) list = list.filter((p) => (props.stockByBranch?.[p.id]?.[store.id] ?? p.stock) > 0)
    const arr = [...list]
    if (sort === 'popular') arr.sort((a, b) => b.sales - a.sales)
    if (sort === 'cheap') arr.sort((a, b) => effPrice(a) - effPrice(b))
    if (sort === 'expensive') arr.sort((a, b) => effPrice(b) - effPrice(a))
    if (sort === 'new') arr.sort((a, b) => Number(!!b.is_new) - Number(!!a.is_new))
    return arr
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [own, cat, sort, onlyHere, props.stockByBranch, store.id])

  const myLat = props.address?.lat ?? null
  const myLon = props.address?.lon ?? null

  return (
    <div className="store-page">
      <div className="back-row">
        <button onClick={props.onBack}>←</button>
        <h3>{store.name}</h3>
      </div>

      <div className="store-hero">
        <div className="store-hero-top">
          <div className="store-avatar" style={{ background: store.color || undefined }}>{store.emoji || '🏪'}</div>
          <div className="store-hero-main">
            <h2>{store.name}</h2>
            <div className="store-meta">
              <span className="store-rate">★ {store.rating || '—'}</span>
              <span>{own.length} товаров</span>
              {store.isBranch ? <span className="store-badge">филиал</span> : null}
              {branchMode ? <span className="store-badge branches">{branches.length} филиалов</span> : null}
            </div>
            <div className="store-city">📍 {store.address || store.city || 'Таджикистан'}</div>
            {store.phone ? <a className="store-phone" href={`tel:${store.phone.replace(/\s/g, '')}`}>📞 {store.phone}</a> : null}
          </div>
        </div>

        <button className="store-loc" onClick={props.onAddress}>
          {props.address?.settlement ? `📍 ${props.address.settlement} — изменить` : '📍 Указать свой город, чтобы видеть расстояние до филиалов'}
        </button>
      </div>

      <div className="cat-row">
        <button className={`cat-chip ${cat === 'all' ? 'on' : ''}`} onClick={() => setCat('all')}>
          <span className="cat-ic">🧱</span><span>Все ({own.length})</span>
        </button>
        {[...catCounts.entries()].map(([slug, count]) => {
          const c = props.categories.find((x) => x.slug === slug)
          return (
            <button key={slug} className={`cat-chip ${cat === slug ? 'on' : ''}`} onClick={() => setCat(slug)}>
              <span className="cat-ic">{c?.icon || '📦'}</span><span>{c?.name || slug} ({count})</span>
            </button>
          )
        })}
      </div>

      {branchMode && (
        <button className={`only-here-chip ${onlyHere ? 'on' : ''}`} onClick={() => setOnlyHere((v) => !v)}>
          {onlyHere ? '✓' : '○'} Только то, что есть в этом филиале
        </button>
      )}

      <div className="section-head">
        <h2>Товары магазина</h2>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="popular">Сначала популярные</option>
          <option value="cheap">Сначала дешевле</option>
          <option value="expensive">Сначала дороже</option>
          <option value="new">Сначала новинки</option>
        </select>
      </div>

      {shown.length === 0 ? (
        <div className="empty-state">
          <div className="big">🏪</div>
          <h3>В этом магазине пока нет товаров</h3>
          <p>Загляни позже — продавец как раз добавляет товары.</p>
        </div>
      ) : (
        <div className="grid2">
          {shown.map((p) => (
            <div className="p-card" key={p.id}>
              <div className="p-imgwrap">
                <img src={p.image} alt={p.name} loading="lazy" onClick={() => props.onOpenProduct(p.id)} style={{ cursor: 'pointer' }} />
                {p.discount > 0 && <span className="badge-sale">−{p.discount}%</span>}
                <button className="fav-btn" onClick={() => props.onToggleFav(p.id)}>{props.favs.includes(p.id) ? '❤️' : '🤍'}</button>
                <span className={`badge-stock ${(stockHere(p.id) ?? p.stock) === 0 ? 'out' : (stockHere(p.id) ?? p.stock) <= 5 ? 'low' : ''}`}>
                  {(() => {
                    const here = stockHere(p.id)
                    if (here === null) return p.stock === 0 ? 'Нет в наличии' : p.stock <= 5 ? `Осталось ${p.stock} шт` : 'В наличии'
                    return here === 0 ? 'Нет в этом филиале' : here <= 5 ? `Здесь ${here} шт` : 'Есть в филиале'
                  })()}
                </span>
              </div>
              <div className="p-body">
                <div className="p-brand">{p.brand || store.name}</div>
                <div className="p-name" onClick={() => props.onOpenProduct(p.id)}>{p.name}</div>
                <div className="p-rate">★ {p.rating} <span>· {p.reviews} отзывов</span></div>
                <div className="p-price-row">
                  <span className="p-price">{fmt(effPrice(p))} <small>с.</small></span>
                  {p.discount > 0 && <span className="p-old">{fmt(p.price)} с.</span>}
                </div>
                <button
                  className="add-btn"
                  disabled={p.stock === 0}
                  onClick={() => { props.onAddToCart(p.id, 1); notify(`🛒 ${p.name} — в корзине`) }}
                >
                  {p.stock === 0 ? 'Нет в наличии' : 'В корзину'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {branchMode && (
        <div className="store-branches">
          <div className="section-head"><h2>🏬 Филиалы сети</h2><span className="store-count">{branches.length}</span></div>
          {branches.map((b) => {
            const d = myLat != null && myLon != null && b.lat != null && b.lon != null ? distanceKm(myLat, myLon, b.lat, b.lon) : null
            const current = b.id === store.id
            // сколько товаров этой сети реально есть в филиале
            const count = props.products.filter((p) => (props.stockByBranch?.[p.id]?.[b.id] ?? 0) > 0).length
            return (
              <button key={b.id} className={`branch-row ${current ? 'on' : ''}`} onClick={() => !current && props.onOpenStore(b.id)}>
                <span className="branch-ic">{b.isBranch ? '🏬' : '🏪'}</span>
                <span className="branch-text">
                  <b>{b.name}{b.id === headId ? ' · главный' : ''}</b>
                  <small>{b.address || b.city || '—'}</small>
                </span>
                <span className="branch-right">
                  {count > 0 && <span className="branch-count">{count}</span>}
                  {d != null ? <span className="branch-dist">{d} км</span> : null}
                  {current ? <span className="branch-here">здесь</span> : <span className="pr-arrow">›</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div style={{ height: 18 }} />
    </div>
  )
}
