import { Icon } from './icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Category, DemoOrder, Product, Promo, Store, Zone } from './data'
import { STATUS_FLOW, STATUS_LABELS, effPrice, fmt } from './data'
import * as store from './store'
import { t } from './lib/i18n'
import BuyerProfile from './buyer-profile'
import StorePage from './store-page'
import PhotoStrip from './components/photo-strip'
import { askConfirm } from './components/ask'
import { BranchSheet, BranchesBlock, type BranchChoice } from './components/branch-picker'
import LocationSheet from './components/location-sheet'
import { deliveryCity, distanceKm as distanceBetween, formatAddress, loadSavedAddress, saveAddress, type AddressValue } from './lib/locations'
import { goToRole } from './lib/role'
import { useTheme } from './lib/use-theme'

export interface NewOrderPayload {
  customer: string
  phone: string
  city: string
  address: string
  comment: string
  email: string
  paymentMethod: 'cash' | 'online_pending'
  /** Филиал, куда приходит заказ (этап 4). */
  storeId?: number
  items: { productId: number; name: string; qty: number; price: number }[]
  subtotal: number
  discount: number
  promo?: string
  delivery: number
  total: number
}

interface ShopProps {
  shopName: string
  products: Product[]
  zones: Zone[]
  stores: Store[]
  categories: Category[]
  promos: Promo[]
  orders: DemoOrder[]
  /** Остатки по филиалам: { productId: { storeId: stock } } — этап 4. */
  stockByBranch?: Record<number, Record<number, number>>
  cart: Record<number, number>
  favs: number[]
  onAddToCart: (id: number, qty?: number) => void
  onSetCartQty: (id: number, qty: number) => void
  onClearCart: () => void
  onToggleFav: (id: number) => void
  onCreateOrder: (p: NewOrderPayload) => Promise<{ ok: boolean; number: number; id?: number; paymentCode?: string; error?: string }>
  notify: (msg: string) => void
  onRefresh: () => void | Promise<void>
}

/** Города доставки по умолчанию: если в базе зоны не заполнены, покупатель всё равно выберет свой город. */
const DEFAULT_ZONES: Zone[] = [
  { id: -1, city: 'Душанбе', cost: 15, freeFrom: 1000, days: 'в день заказа' },
  { id: -2, city: 'Данғара', cost: 25, freeFrom: 1500, days: '1–2 дня' },
  { id: -3, city: 'Бохтар', cost: 35, freeFrom: 2000, days: '1–2 дня' },
  { id: -4, city: 'Куляб', cost: 35, freeFrom: 2000, days: '2 дня' },
  { id: -5, city: 'Худжанд', cost: 45, freeFrom: 2500, days: '2–3 дня' },
  { id: -6, city: 'Истаравшан', cost: 45, freeFrom: 2500, days: '2–3 дня' },
  { id: -7, city: 'Турсунзаде', cost: 25, freeFrom: 1500, days: '1–2 дня' },
  { id: -8, city: 'Вахдат', cost: 20, freeFrom: 1200, days: '1 день' },
  { id: -9, city: 'Гиссар', cost: 20, freeFrom: 1200, days: '1 день' },
]

type Screen = 'home' | 'detail' | 'cart' | 'checkout' | 'orders' | 'success' | 'catalog' | 'pay' | 'profile' | 'store' | 'favs'
type SortKey = 'popular' | 'cheap' | 'expensive' | 'discount'

const SHORT_STATUS = ['Новый', 'Принят', 'Сборка', 'Доставка', 'Готово']

/** Бесплатная доставка по Душанбе — как в макете (от 1 000 с.). */
const FREE_DELIVERY_FROM = 1000

/** Финансовое правило: переплата больше 3 с. — красное предупреждение покупателю. */
const PAY_OVER_LIMIT = 3

/** «0 отзывов» / «1 отзыв» / «2 отзыва» — и «нет отзывов», когда отзывов нет. */
function reviewsLabel(n: number): string {
  const count = Math.max(0, Math.round(n || 0))
  if (count === 0) return 'нет отзывов'
  const mod10 = count % 10
  const mod100 = count % 100
  const word = mod10 === 1 && mod100 !== 11 ? 'отзыв' : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'отзыва' : 'отзывов'
  return `${count} ${word}`
}

/** Слайд главного баннера. Собирается из данных: город, лучшая скидка, лучший промокод. */
interface HeroSlide {
  kicker: string
  title: string
  text: string
  grad: string
  cta: 'promo' | 'catalog'
  promoCode?: string
}

/**
 * Три окна обновлений главной — из данных магазина, без хардкода:
 *   1) город и доставка;
 *   2) лучшая скидка (самый большой процент скидки на товар);
 *   3) лучший промокод (самый большой процент), а если промокодов нет —
 *      «товар дня» (новинка в наличии).
 * Если активных поводов меньше трёх — слайдов меньше, карусель не крутится.
 */
function buildHeroSlides(products: Product[], promos: Promo[], city?: string): HeroSlide[] {
  const list: HeroSlide[] = [
    {
      kicker: `${city || 'Таджикистан'} · маркетплейс`,
      title: city ? `Всё нужное рядом — ${city}` : 'Всё нужное рядом',
      text: 'Заказывайте из своего города, не выходя из дома.',
      grad: 'linear-gradient(130deg, #0a7cc9, #14c4c4)',
      cta: 'catalog',
    },
  ]

  const live = products.filter((p) => p.active !== false && p.stock > 0)
  const discounted = live.filter((p) => p.discount > 0).sort((a, b) => b.discount - a.discount)[0]
  if (discounted) {
    list.push({
      kicker: 'Лучшая скидка сегодня',
      title: `${discounted.name} — скидка ${discounted.discount}%`,
      text: `${fmt(Math.round(discounted.price * (100 - discounted.discount) / 100))} с. вместо ${fmt(discounted.price)} с. Успейте, пока есть в наличии.`,
      grad: 'linear-gradient(130deg, #be123c, #f97316)',
      cta: 'catalog',
    })
  }

  const activePromos = promos.filter((p) => p.active && p.percent > 0).sort((a, b) => b.percent - a.percent)
  if (activePromos.length) {
    const best = activePromos[0]
    list.push({
      kicker: 'Промокод дня',
      title: `Скидка ${best.percent}% по промокоду ${best.code}`,
      text: best.description || 'Введите промокод в корзине — и платите меньше.',
      grad: 'linear-gradient(130deg, #6d28d9, #db2777)',
      cta: 'promo',
      promoCode: best.code,
    })
  } else if (live.length) {
    const fresh = live.filter((p) => p.is_new)[0] || live[0]
    list.push({
      kicker: 'Товар дня',
      title: fresh.name,
      text: `${fmt(Math.round(fresh.price * (100 - fresh.discount) / 100))} с. · есть в наличии, доставим по городу.`,
      grad: 'linear-gradient(130deg, #0f766e, #16a34a)',
      cta: 'catalog',
    })
  }

  return list
}

function Logo({ name }: { name: string }) {
  const m = name.match(/^(.*?)(TJ|ТЈ)$/i)
  return (
    <div className="brand-row">
      <img className="brand-icon" src="./bozortj-icon.png" alt="BozorTJ" />
      <div className="logo">
        {m ? <>{m[1]}<b>{m[2]}</b></> : name}
        <small>Маркетплейс · всё в одном месте</small>
      </div>
    </div>
  )
}

export default function Shop(props: ShopProps) {
  const { products, zones, promos, orders, cart, favs, notify } = props
  const [screen, setScreen] = useState<Screen>('home')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [galleryIdx, setGalleryIdx] = useState(0)
  const [detailQty, setDetailQty] = useState(1)
  const [search, setSearch] = useState('')
  const [cat, setCat] = useState('all')
  const [sort, setSort] = useState<SortKey>('popular')
  const [promoInput, setPromoInput] = useState('')
  const [appliedPromo, setAppliedPromo] = useState<Promo | null>(null)
  const [promoError, setPromoError] = useState('')
  // оформление
  const [fName, setFName] = useState('')
  const [fPhone, setFPhone] = useState('')
  const [fCity, setFCity] = useState('Душанбе')
  const [fAddress, setFAddress] = useState('')
  const [fComment, setFComment] = useState('')
  const [fEmail, setFEmail] = useState('') // legacy: остаётся для демо-режима, в живом режиме используется email профиля
  const [fPayment, setFPayment] = useState<'cash' | 'online_pending'>('cash')
  const [formError, setFormError] = useState('')
  const [lastOrderNumber, setLastOrderNumber] = useState<number | null>(null)
  /** id строки заказа в базе — именно он нужен оплате (номер заказа ≠ id). */
  const [lastOrderId, setLastOrderId] = useState<number | null>(null)
  const [payMethod, setPayMethod] = useState<'dcity' | 'amonat' | 'alif' | 'eskhata'>('dcity')
  const [payAmount, setPayAmount] = useState('')
  const [payBusy, setPayBusy] = useState(false)
  type PayResultStatus = 'pending' | 'paid' | 'underpaid' | 'error' | 'mismatch'
  const [payResult, setPayResult] = useState<PayResultStatus | null>(null)
  const [payNote, setPayNote] = useState('')
  const [payError, setPayError] = useState('')
  const [payFile, setPayFile] = useState<string>('')
  const [payPhoto, setPayPhoto] = useState<File | null>(null)
  const [payFileName, setPayFileName] = useState('')
  /** Отпечаток фото: база не даст применить один чек дважды. */
  const [payHash, setPayHash] = useState('')
  /** После успешной оплаты экран блокируется — повторно нажать нельзя. */
  const [payDone, setPayDone] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [catalogCat, setCatalogCat] = useState<string | null>(null)
  const [onlyDiscount, setOnlyDiscount] = useState(false)
  const [storeFilter, setStoreFilter] = useState<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [address, setAddress] = useState<AddressValue | null>(() => loadSavedAddress())
  const [addrOpen, setAddrOpen] = useState(false)
  const [activeStoreId, setActiveStoreId] = useState<number | null>(null)
  // Филиалы (этап 4): где есть товар и откуда заказать.
  const [branches, setBranches] = useState<store.BranchOption[]>([])
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [orderBranch, setOrderBranch] = useState<number | null>(null)
  const [branchSheetOpen, setBranchSheetOpen] = useState(false)
  // Баннер-карусель главной (дизайн-макет BozorTJ.html): три слайда, автоповорот.
  const [slide, setSlide] = useState(0)
  const heroSlides = buildHeroSlides(props.products, props.promos, address?.settlement)
  const heroIndex = heroSlides.length ? slide % heroSlides.length : 0
  const activePromoBest = props.promos.filter((x) => x.active && x.percent > 0).sort((a, b) => b.percent - a.percent)[0] || null
  const { theme, toggle: toggleTheme } = useTheme()

  // ============ Аккаунт покупателя ============
  const [buyer, setBuyer] = useState<store.BuyerProfile | null>(null)
  const [accOpen, setAccOpen] = useState(false)
  const [accMode, setAccMode] = useState<'login' | 'register'>('login')
  const [aLogin, setALogin] = useState('')
  const [aPassword, setAPassword] = useState('')
  const [aName, setAName] = useState('')
  const [aSurname, setASurname] = useState('')
  const [aPhone, setAPhone] = useState('')
  const [accBusy, setAccBusy] = useState(false)
  const [accMsg, setAccMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    store.getBuyerProfile().then((b) => {
      if (b) {
        setBuyer(b)
        if (!fName) setFName(b.fullName)
        if (!fPhone) setFPhone(b.phone)
        if (!fEmail) setFEmail(b.email)
      }
    })
  }, [])

  async function doAcc() {
    setAccBusy(true); setAccMsg(null)
    try {
      if (accMode === 'register') {
        if (!aName.trim() || !aSurname.trim() || !aPhone.trim() || !aLogin.trim() || !aPassword.trim()) {
          setAccMsg({ type: 'err', text: 'Заполни все поля: имя, фамилия, телефон, логин и пароль.' }); setAccBusy(false); return
        }
        const r = await store.registerBuyer(aLogin.trim(), aPassword, `${aName.trim()} ${aSurname.trim()}`, aPhone.trim())
        if (!r.ok) { setAccMsg({ type: 'err', text: r.error || 'Регистрация не прошла. Попробуй ещё раз.' }); setAccBusy(false); return }
        const p = await store.getBuyerProfile()
        if (p) {
          setBuyer(p); setFName(p.fullName.split(' ')[0] || p.fullName); setFPhone(p.phone); setFEmail(p.email)
          setAccMsg({ type: 'ok', text: 'Аккаунт создан! Теперь ты в своей учётке.' })
        } else {
          setAccMode('login')
          setAccMsg({ type: 'ok', text: 'Аккаунт создан! Войди с этим логином и паролем.' })
        }
        setAPassword('')
      } else if (accMode === 'login') {
        if (!aLogin.trim() || !aPassword.trim()) { setAccMsg({ type: 'err', text: 'Введи логин и пароль.' }); setAccBusy(false); return }
        const r = await store.buyerLogin(aLogin.trim(), aPassword)
        if (!r.ok) { setAccMsg({ type: 'err', text: r.error || 'Неверный логин или пароль.' }); setAccBusy(false); return }
        const p = await store.getBuyerProfile()
        if (p) { setBuyer(p); setFName(p.fullName.split(' ')[0] || p.fullName); setFPhone(p.phone); setFEmail(p.email) }
        setAccMsg({ type: 'ok', text: 'Вы вошли в аккаунт.' })
      }
    } catch {
      setAccMsg({ type: 'err', text: 'Ошибка. Проверь связь с интернетом.' })
    } finally { setAccBusy(false) }
  }

  async function doLogout() {
    await store.buyerLogout()
    setBuyer(null)
    setAccOpen(false)
    notify('Вы вышли из аккаунта — снова гость')
  }

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [screen])

  // Баннер листается сам раз в 5 секунд, пока мы на главной.
  useEffect(() => {
    if (screen !== 'home') return
    const total = Math.max(1, heroSlides.length)
    const t = setInterval(() => setSlide((s) => (s + 1) % total), 5000)
    return () => clearInterval(t)
  }, [screen])

  // Выбранный адрес подставляется в оформление заказа.
  useEffect(() => {
    if (!address) return
    setFCity(deliveryCity(address))
    if (address.street) setFAddress(address.street)
  }, [address])

  const storeOf = (p: Product) => props.stores.find((s) => s.id === p.storeId)
  const visibleCategories = props.categories.filter((c) => c.slug === 'all' || c.active !== false)
  const activeProducts = useMemo(
    () =>
      products.filter((p) => {
        if (!p.active) return false
        const st = props.stores.find((s) => s.id === p.storeId)
        return !st || st.access === 'active' || st.access === 'trial'
      }),
    [products, props.stores],
  )

  const filtered = useMemo(() => {
    let list = activeProducts
    if (cat !== 'all') list = list.filter((p) => p.category === cat)
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      list = list.filter((p) => `${p.name} ${p.brand}`.toLowerCase().includes(q))
    }
    const sorted = [...list]
    if (sort === 'popular') sorted.sort((a, b) => b.sales - a.sales)
    if (sort === 'cheap') sorted.sort((a, b) => effPrice(a) - effPrice(b))
    if (sort === 'expensive') sorted.sort((a, b) => effPrice(b) - effPrice(a))
    if (sort === 'discount') sorted.sort((a, b) => b.discount - a.discount)
    return sorted
  }, [activeProducts, cat, search, sort])

  const cartItems = useMemo(
    () =>
      Object.entries(cart)
        .map(([id, qty]) => ({ product: products.find((p) => p.id === Number(id)), qty }))
        .filter((x) => x.product && x.qty > 0) as { product: Product; qty: number }[],
    [cart, products],
  )
  const cartCount = cartItems.reduce((s, x) => s + x.qty, 0)
  const subtotal = cartItems.reduce((s, x) => s + effPrice(x.product) * x.qty, 0)
  const promoDiscount = appliedPromo ? Math.round((subtotal * appliedPromo.percent) / 100) : 0

  const cityZones = zones.length ? zones : DEFAULT_ZONES
  const zone = cityZones.find((z) => z.city === fCity)
  const zoneCost = zone ? (zone.freeFrom != null && subtotal - promoDiscount >= zone.freeFrom ? 0 : zone.cost) : 30
  // Продавец может указать свою сумму доставки у товара — тогда она важнее цены по городу.
  const productDelivery = cartItems.reduce((sum, x) => sum + Math.max(0, x.product.deliveryPrice || 0) * x.qty, 0)
  // Если продавец задал «доставку по умолчанию» — берём её, а не цену города.
  const storeDelivery = Math.max(
    0,
    ...cartItems.map((x) => props.stores.find((st) => st.id === x.product.storeId)?.deliveryPrice || 0),
  )
  const deliveryCost = productDelivery > 0 ? productDelivery : storeDelivery > 0 ? storeDelivery : zoneCost
  const total = subtotal - promoDiscount + deliveryCost

  const selected = products.find((p) => p.id === selectedId) || null

  const countFor = (slug: string) =>
    slug === 'all' ? activeProducts.length : activeProducts.filter((p) => p.category === slug).length

  const catalogResults = useMemo(() => {
    let list = activeProducts
    if (storeFilter != null) list = list.filter((p) => p.storeId === storeFilter)
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      list = list.filter((p) => `${p.name} ${p.brand} ${storeOf(p)?.name || ''}`.toLowerCase().includes(q))
    } else if (catalogCat && catalogCat !== 'all') {
      list = list.filter((p) => p.category === catalogCat)
    }
    if (onlyDiscount) list = list.filter((p) => p.discount > 0)
    const sorted = [...list]
    if (sort === 'popular') sorted.sort((a, b) => b.sales - a.sales)
    if (sort === 'cheap') sorted.sort((a, b) => effPrice(a) - effPrice(b))
    if (sort === 'expensive') sorted.sort((a, b) => effPrice(b) - effPrice(a))
    if (sort === 'discount') sorted.sort((a, b) => b.discount - a.discount)
    return sorted
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProducts, search, catalogCat, onlyDiscount, storeFilter, sort, props.stores])

  function openProduct(id: number) {
    setSelectedId(id)
    setGalleryIdx(0)
    setDetailQty(1)
    setRevOpen(false)
    setScreen('detail')
  }

  /**
   * «Заказать отсюда» из карточки товара: товар в корзину, заказ — в выбранный
   * филиал, сразу переходим к оформлению.
   */
  function orderFromBranch(storeId: number) {
    if (!selected) return
    setOrderBranch(storeId)
    props.onAddToCart(selected.id, detailQty)
    setScreen('checkout')
    const b = props.stores.find((x) => x.id === storeId)
    notify(`${selected.name} — заказ из «${b?.name || 'филиала'}»`)
  }

  /** Страница магазина: все его товары и филиалы. */
  function openStore(id: number) {
    setActiveStoreId(id)
    setScreen('store')
  }

  const activeStore = activeStoreId != null ? props.stores.find((s) => s.id === activeStoreId) || null : null

  // ============ Филиалы (этап 4) ============
  const stockMap = props.stockByBranch || {}

  /** Головной магазин сети: у филиала parentId указывает на него. */
  const headOfStore = (shop: Store | undefined | null): Store | null => {
    if (!shop) return null
    return props.stores.find((s) => s.id === (shop.parentId ?? shop.id)) || shop
  }

  /** Сеть магазина: головной первым, затем его филиалы. */
  const chainStoresOf = (shop: Store | undefined | null): Store[] => {
    const head = headOfStore(shop)
    if (!head) return []
    const list = props.stores.filter((s) => s.id === head.id || s.parentId === head.id)
    return list.sort((a, b) => (a.id === head.id ? -1 : b.id === head.id ? 1 : 0))
  }

  /**
   * Показываем ли покупателю филиалы (4.3). Решает продавец головного магазина
   * флагом «показывать филиалы покупателям»: выключен — обычный магазин.
   */
  const showsBranches = (shop: Store | undefined | null): boolean => {
    const head = headOfStore(shop)
    if (!head || !head.showBranches) return false
    return chainStoresOf(shop).length > 1
  }

  // Блок «📍 Есть в филиалах» на карточке товара.
  useEffect(() => {
    if (screen !== 'detail' || !selected) return
    const shop = storeOf(selected)
    if (!showsBranches(shop)) { setBranches([]); setBranchesLoading(false); return }
    let alive = true
    setBranchesLoading(true)
    store.loadProductBranches(selected.id, address?.lat ?? null, address?.lon ?? null)
      .then((list) => { if (alive) { setBranches(list); setBranchesLoading(false) } })
      .catch(() => { if (alive) { setBranches([]); setBranchesLoading(false) } })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, selectedId, address?.lat, address?.lon, props.stores])

  /**
   * Сеть, в которую уйдёт текущая корзина (по первому товару).
   * Если продавец выключил «показывать филиалы» или «принимать заказы
   * из филиала» — остаётся только сам магазин (4.3).
   */
  const cartChain = useMemo<Store[]>(() => {
    const first = cartItems[0]?.product
    const shop = first ? storeOf(first) : null
    const head = headOfStore(shop)
    if (!head) return []
    if (!showsBranches(head) || head.acceptBranchOrders === false) return [head]
    return chainStoresOf(head).filter((b) => b.id === head.id || b.acceptBranchOrders !== false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartItems, props.stores])

  /** Варианты филиала для оформления: сколько позиций корзины там есть. */
  const branchChoices = useMemo<BranchChoice[]>(() => {
    const total = cartItems.length
    return cartChain.map((b) => {
      let available = 0
      for (const it of cartItems) {
        const left = stockMap[it.product.id]?.[b.id]
        if (left === undefined || left >= it.qty) available += 1
      }
      const dist = address && b.lat != null && b.lon != null && address.lat != null && address.lon != null
        ? distanceBetween(address.lat, address.lon, b.lat, b.lon)
        : null
      return { storeId: b.id, name: b.name, address: b.address || b.settlement || b.city, distanceKm: dist, available, total }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartChain, cartItems, stockMap, address])

  const chosenBranch = branchChoices.find((c) => c.storeId === orderBranch) || branchChoices[0] || null

  // Зашли в оформление — сразу подставляем ближайший филиал, где есть корзина.
  useEffect(() => {
    if (screen !== 'checkout' || !branchChoices.length) return
    if (orderBranch && branchChoices.some((c) => c.storeId === orderBranch)) return
    const best = [...branchChoices]
      .filter((c) => c.available === c.total)
      .sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9))[0]
      || [...branchChoices].sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9))[0]
    if (best) setOrderBranch(best.storeId)
  }, [screen, branchChoices, orderBranch])

  function applyPromo(codeRaw?: string) {
    const code = (codeRaw ?? promoInput).trim().toUpperCase()
    if (!code) return
    const promo = promos.find((p) => p.code === code && p.active)
    if (promo) {
      setAppliedPromo(promo)
      setPromoInput(promo.code)
      setPromoError('')
      notify(`Промокод ${promo.code}: скидка ${promo.percent}%`)
    } else {
      setAppliedPromo(null)
      setPromoError('Такого промокода нет. Попробуй SALE10')
    }
  }

  async function confirmOrder() {
    if (!fName.trim()) return setFormError('Напиши своё имя, пожалуйста.')
    if (fPhone.trim().length < 7) return setFormError('Проверь номер телефона.')
    if (!fAddress.trim()) return setFormError('Укажи адрес доставки.')
    if (!allowCash && !allowOnline) return setFormError('Магазин пока не включил ни один способ оплаты — позвоните продавцу.')
    setFormError('')
    setPayBusy(true)
    try {
      const res = await props.onCreateOrder({
        customer: fName.trim(),
        phone: fPhone.trim(),
        city: fCity,
        address: fAddress.trim(),
        comment: fComment.trim(),
        email: buyer?.email || fEmail.trim(),
        paymentMethod: fPayment,
        items: cartItems.map((x) => ({ productId: x.product.id, name: x.product.name, qty: x.qty, price: effPrice(x.product) })),
        subtotal,
        discount: promoDiscount,
        promo: appliedPromo?.code,
        delivery: deliveryCost,
        total,
        storeId: chosenBranch?.storeId || headOfStore(cartItems[0] ? storeOf(cartItems[0].product) : null)?.id || 1,
      })
      if (!res.ok) {
        setFormError(res.error || 'Не удалось создать заказ. Проверь данные и попробуй ещё раз.')
        return
      }
      setLastOrderNumber(res.number)
      setLastOrderId(res.id && res.id > 0 ? res.id : res.number)
      props.onClearCart()
      setAppliedPromo(null)
      setPromoInput('')
      setPayResult(null)
      // Сумма заказа уже подставлена: если чек не распознается, оплата всё равно засчитается.
      setPayAmount(String(total))
      setPayPhoto(null)
      setPayFile('')
      setPayFileName('')
      setPayHash('')
      setPayDone(false)
      setScreen(fPayment === 'online_pending' ? 'pay' : 'success')
    } catch {
      setFormError('Ошибка создания заказа. Проверь связь с интернетом.')
    } finally {
      setPayBusy(false)
    }
  }

  async function submitPayment() {
    if (payBusy || payDone) return
    const payOrderId = lastOrderId || lastOrderNumber
    if (!payOrderId) {
      props.notify(t('pay.noOrder'))
      return
    }
    if (!payFile && !payPhoto) {
      props.notify(t('pay.needPhoto'))
      return
    }
    setPayBusy(true)
    try {
      // Фото кладём в хранилище, чтобы продавец видел чек. Если не вышло — не страшно.
      // Магазин берём из заказа: у гостя каталог может быть не загружен, и файл
      // не должен уезжать в папку «0» — иначе продавец не откроет чек.
      let receiptUrl = ''
      const payStoreId = payStoreInfo?.id || payOrder?.store_id || 0
      if (payPhoto) receiptUrl = await store.uploadOrderReceipt(payStoreId, payPhoto)

      let res = await store.submitPayment(
        payOrderId,
        '',
        payAmount ? Number(payAmount) : undefined,
        payMethod,
        payFile,
        receiptUrl,
        payHash,
        lastOrderNumber,
      )
      // Заказ мог остаться со старым номером в памяти программы: пробуем ещё раз
      // по номеру заказа — база ищет и по id, и по номеру.
      if (!res.ok && res.error === 'order_not_found' && lastOrderNumber && payOrderId !== lastOrderNumber) {
        res = await store.submitPayment(
          lastOrderNumber,
          '',
          payAmount ? Number(payAmount) : undefined,
          payMethod,
          payFile,
          receiptUrl,
          payHash,
          lastOrderNumber,
        )
      }
      setPayBusy(false)
      if (res.ok) setPayError('')
      else if (res.error === 'duplicate_own_receipt') {
        setPayError(t('pay.ownReceipt', { n: res.prevOrder || res.usedFor || '—' }))
      } else if (res.error === 'fraud_other_user') {
        setPayError(t('pay.otherReceipt', { n: res.strikeCount || 1 }))
      } else if (res.error === 'receipt_already_sent') {
        setPayError(res.note || t('pay.receiptSent'))
      } else if (res.error === 'receipt_already_used') {
        setPayError(
          res.usedNote || (res.usedFor ? t('pay.receiptUsedFor', { n: res.usedFor }) : t('pay.receiptUsed')),
        )
      } else setPayError(store.paymentErrorText(res.error || '', lastOrderNumber))
      if (res.ok) {
        setPayNote(res.note || '')
        setPayResult(res.mismatch ? 'mismatch' : ((res.status || 'pending') as PayResultStatus))
        // Локальная копия заказа: чек отправлен — помечаем «на проверке», чтобы
        // заказ не выглядел неоплаченным в «Моих заказах» (сервер подтвердит позже).
        const localId = Number(lastOrderId || lastOrderNumber)
        if (localId) {
          store.patchLocalOrder(localId, {
            paymentStatus: res.status === 'paid' ? 'paid' : res.status === 'underpaid' ? 'underpaid' : 'pending',
          })
        }
        if (res.status === 'paid') {
          setPayDone(true)
          setPayPhoto(null)
          setPayFile('')
          setPayFileName('')
          setPayHash('')
          setPayAmount('')
          props.notify(res.alreadyPaid ? t('pay.alreadyPaid') : t('pay.accepted'))
          props.onRefresh()
          // Экран оплаты больше не нужен: покупатель сразу видит статус заказа.
          window.setTimeout(() => {
            setScreen('orders')
            setPayResult(null)
            setPayDone(false)
          }, 1400)
        } else if (res.status === 'underpaid') {
          props.notify(t('pay.less'))
        } else if (res.mismatch) {
          props.notify(t('pay.otherNumber'))
          props.onRefresh()
        } else {
          props.notify(t('pay.waitingSeller'))
          props.onRefresh()
        }
      } else {
        setPayResult('error')
      }
    } catch {
      setPayBusy(false)
      setPayResult('error')
    }
  }

  /** Фото чека: сжимаем сразу в браузере — иначе с телефона уходят мегабайты и проверка падает. */
  async function onPayFile(file: File | null) {
    if (!file) return
    setPayFileName(file.name)
    setPayPhoto(file)
    const base64 = await store.receiptImageBase64(file)
    setPayFile(base64)
    setPayHash(base64 ? await store.receiptImageHash(base64) : '')
    if (base64) props.notify(t('pay.photoAdded'))
    else props.notify(t('pay.photoFailed'))
  }

  // Магазин для оплаты: сначала по заказу (корзина после оформления уже пустая),
  // потом по товару из корзины.
  const payOrder = orders.find((o) => o.number === lastOrderNumber)
  const payStoreFromOrder = payOrder ? props.stores.find((s) => s.id === payOrder.store_id) : undefined
  const payStore = props.stores.find((s) => props.products.some((p) => p.id === cartItems[0]?.product.id && p.storeId === s.id))
  const payStoreInfo = payStoreFromOrder || payStore
  // Обновление «потяни вниз»: новые товары и магазины подтягиваются вручную.
  const [ptrPull, setPtrPull] = useState(0)
  const [ptrBusy, setPtrBusy] = useState(false)
  const ptrStart = useRef<number | null>(null)

  // Сеть пропала — честно говорим, что показываем из кэша, и блокируем оплату.
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false)
  // Отзывы о товаре: список в карточке + форма «как вам товар?».
  // Список свёрнут по умолчанию — раскрывается кнопкой «Показать отзывы».
  const [reviews, setReviews] = useState<store.ProductReview[]>([])
  const [revOpen, setRevOpen] = useState(false)
  const [reviewFor, setReviewFor] = useState<{ order?: DemoOrder; productId?: number; name?: string } | null>(null)
  const [reviewPick, setReviewPick] = useState(0)
  const [reviewStars, setReviewStars] = useState(0)
  const [reviewText, setReviewText] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const reviewProductId = selected?.id || 0
  useEffect(() => {
    if (!reviewProductId) { setReviews([]); return }
    let alive = true
    store.loadProductReviews(reviewProductId, 5).then((rows) => { if (alive) setReviews(rows) }).catch(() => undefined)
    return () => { alive = false }
  }, [reviewProductId])

  // Данные чека прямо на карточке заказа: банк, сумма, номер операции и решение продавца.
  const [receipts, setReceipts] = useState<Record<number, store.OrderReceiptInfo | undefined>>({})
  useEffect(() => {
    if (screen !== 'orders') return
    let alive = true
    for (const o of orders) {
      if (o.paymentMethod !== 'online_pending' || receipts[o.id]) continue
      store.loadOrderReceiptInfo(o.id, buyer?.email || '', o.paymentCode || '')
        .then((info) => { if (alive && info) setReceipts((prev) => ({ ...prev, [o.id]: info })) })
        .catch(() => undefined)
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, orders])

  useEffect(() => {
    const up = () => setOffline(false)
    const down = () => setOffline(true)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down) }
  }, [])

  const ptrOnStart = (y: number) => {
    const el = scrollRef.current
    if (!el || el.scrollTop > 2 || ptrBusy) return
    ptrStart.current = y
  }
  const ptrOnMove = (y: number) => {
    if (ptrStart.current == null) return
    const d = y - ptrStart.current
    if (d > 0) setPtrPull(Math.min(96, d * 0.55))
  }
  const ptrOnEnd = async () => {
    if (ptrStart.current == null) return
    const pull = ptrPull
    ptrStart.current = null
    setPtrPull(0)
    if (pull < 52) return
    setPtrBusy(true)
    try {
      await props.onRefresh()
      notify('Обновили: показаны все актуальные товары')
    } catch {
      notify('Не удалось обновить — проверьте интернет')
    } finally {
      setPtrBusy(false)
    }
  }

  /** «2026-12-29T14:05:00Z» → «29.12, 14:05». */
  const whenText = (iso?: string) => {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const two = (n: number) => String(n).padStart(2, '0')
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}, ${two(d.getHours())}:${two(d.getMinutes())}`
  }

  const [orderBusy, setOrderBusy] = useState<number | null>(null)
  /** Часы для шкалы «сборка → доставка»: тикают локально, сервер не трогаем. */
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 15000)
    return () => window.clearInterval(id)
  }, [])

  /** Покупатель: «получено», «отменить» (пока не приняли) или «удалить» отменённый. */
  const orderAction = async (o: DemoOrder, action: 'received' | 'cancel' | 'delete') => {
    if (action === 'received' && !(await askConfirm('Действительно ли вы получили посылку?', { text: 'Если нажали случайно — «Нет», заказ останется в доставке.', confirmLabel: 'Да, получил', danger: false }))) return
    if (action === 'cancel' && !(await askConfirm(`Отменить заказ №${o.number}?`, { text: 'Магазин получит отмену и не повезёт заказ.', confirmLabel: 'Да, отменить', danger: false }))) return
    if (action === 'delete' && !(await askConfirm('Удалить заказ из списка?', { text: 'Он исчезнет из ваших заказов.', confirmLabel: 'Да, удалить' }))) return
    setOrderBusy(o.id)
    // Гостю сервер заказ не отдаёт: он действует по номеру и коду оплаты.
    const r = await store.buyerOrderAction(o.id, action, buyer?.email || '', o.paymentCode || '')
    setOrderBusy(null)
    if (!r.ok) {
      notify(`⚠️ ${r.error || 'Не получилось'}`)
      return
    }
    if (action === 'received' && o.items.length) {
      // Товар получен — сразу предлагаем оставить отзыв (можно и позже).
      setReviewFor({ order: o })
      setReviewPick(0)
      setReviewStars(0)
      setReviewText('')
    }
    notify(
      action === 'received' ? '✅ Спасибо! Заказ отмечен как полученный'
        : action === 'cancel' ? '❌ Заказ отменён'
        : '🗑 Заказ удалён из списка',
    )
    try { await props.onRefresh() } catch { /* данные обновятся при следующем открытии */ }
  }

  /** Отправка отзыва: сервер сам проверит, что товар действительно получен. */
  const submitReview = async () => {
    if (!reviewFor) return
    if (!reviewStars) { notify('⚠️ Поставьте оценку — от 1 до 5 звёзд'); return }
    const items = reviewFor.order?.items || []
    const target = reviewFor.order ? items[reviewPick] : null
    const productId = reviewFor.order ? target?.productId : reviewFor.productId
    if (!productId) return
    setReviewBusy(true)
    const r = await store.addProductReview(productId, reviewStars, reviewText.trim())
    setReviewBusy(false)
    if (!r.ok) { notify('⚠️ ' + (r.error || 'Не удалось сохранить отзыв')); return }
    notify('✅ Спасибо за отзыв!')
    setReviewFor(null)
    setReviewStars(0)
    setReviewText('')
    setRevOpen(true)
    store.loadProductReviews(productId, 5).then(setReviews).catch(() => undefined)
  }

  /** Гость: статус своего заказа узнаём по номеру и коду оплаты (только по кнопке). */
  const refreshGuestOrder = async (o: DemoOrder) => {
    if (!o.paymentCode) {
      notify('⚠️ У этого заказа не сохранился код оплаты — обновите страницу и попробуйте снова')
      return
    }
    setOrderBusy(o.id)
    const r = await store.getGuestOrder(o.number, o.paymentCode)
    setOrderBusy(null)
    if (!r.ok) {
      // Показываем причину, а не «что-то пошло не так»: так сразу видно, что делать.
      const why: Record<string, string> = {
        too_many_attempts: 'слишком часто — подождите минуту и нажмите ещё раз',
        not_found: 'сервер не нашёл заказ по этому коду — обновите страницу',
        offline: 'нет связи с сервером — проверьте интернет',
      }
      notify(`⚠️ Не удалось обновить статус: ${why[r.error || ''] || 'попробуйте ещё раз'}`)
      return
    }
    store.patchLocalOrder(o.id, {
      status: (r.status as DemoOrder['status']) || o.status,
      paymentStatus: (r.paymentStatus as DemoOrder['paymentStatus']) || o.paymentStatus,
    })
    try { await props.onRefresh() } catch { /* обновится при следующем открытии */ }
    notify('🔄 Статус обновлён')
  }

  const toggleFav = (p: Product) => {
    const was = favs.includes(p.id)
    props.onToggleFav(p.id)
    notify(was ? 'Убрали из избранного' : '❤️ Сохранили в избранное — вкладка «Избранное» внизу')
  }
  const favProducts = useMemo(() => props.products.filter((p) => favs.includes(p.id)), [props.products, favs])
  const [sellerPay, setSellerPay] = useState<store.StorePaymentDetails | null>(null)
  // Способы оплаты магазина: показываем только то, что продавец подтвердил.
  const checkoutStoreId = props.products.find((p) => p.id === cartItems[0]?.product.id)?.storeId ?? null
  const [checkoutStorePay, setCheckoutStorePay] = useState<store.StorePaymentDetails | null>(null)
  useEffect(() => {
    if (screen !== 'checkout' || !checkoutStoreId) return
    let alive = true
    store.loadStorePayment(checkoutStoreId).then((r) => { if (alive) setCheckoutStorePay(r) })
    return () => { alive = false }
  }, [screen, checkoutStoreId])

  const allowCash = checkoutStorePay ? checkoutStorePay.payCash : true
  const allowOnline = checkoutStorePay ? checkoutStorePay.payOnline : true

  // Если выбранный способ магазин не принимает — переключаемся на доступный.
  useEffect(() => {
    if (screen !== 'checkout' || !checkoutStorePay) return
    if (fPayment === 'cash' && !allowCash && allowOnline) setFPayment('online_pending')
    if (fPayment === 'online_pending' && !allowOnline && allowCash) setFPayment('cash')
  }, [screen, checkoutStorePay, allowCash, allowOnline, fPayment])
  useEffect(() => {
    if (screen !== 'pay' || !payStoreInfo) return
    let alive = true
    store.loadStorePayment(payStoreInfo.id).then((r) => { if (alive) setSellerPay(r) }).catch(() => {})
    return () => { alive = false }
  }, [screen, payStoreInfo?.id])

  const copyToClipboard = (text: string) => {
    const value = String(text || '').trim()
    if (!value) return
    const done = () => props.notify(`📋 Скопировано: ${value}`)
    try {
      navigator.clipboard?.writeText(value).then(done).catch(done)
    } catch { done() }
  }

  const payTotal = payOrder?.total ?? total
  // Банки для перевода. У банка продавца сразу виден ЕГО номер карты, чтобы не гадать.
  const payBankOptions = (() => {
    const banks = [
      { key: 'dcity', name: 'Dushanbe City' },
      { key: 'amonat', name: 'Amonat Bank' },
      { key: 'alif', name: 'Alif Bank' },
      { key: 'eskhata', name: 'Eskhata' },
    ]
    const bankName = (sellerPay?.bank || '').toLowerCase()
    const num = sellerPay?.card || sellerPay?.payPhone || ''
    return banks.map((b) => ({
      key: b.key,
      label: num && bankName.includes(b.name.split(' ')[0].toLowerCase()) ? `${b.name} — ${num}` : b.name,
    }))
  })()

  const renderRow = (p: Product) => {
    const st = storeOf(p)
    return (
      <div className="cat-item-row" key={p.id}>
        <div className="crow-img" onClick={() => openProduct(p.id)}>
          <img src={p.image} alt="" loading="lazy" decoding="async" />
          {p.discount > 0 && <span className="badge-sale">−{p.discount}%</span>}
          {(p.images?.length || 0) > 1 && <span className="badge-photos"><Icon e="📷" /> {p.images!.length}</span>}
        </div>
        <div className="crow-mid" onClick={() => openProduct(p.id)}>
          <div className="p-brand">{p.brand}</div>
          {st && <button className="p-store" onClick={() => openStore(st.id)}>{st.emoji} {st.name}</button>}
          <div className="crow-name">{p.name}</div>
          <div className="p-rate">★ {p.rating} <span>· {p.sales} продаж</span></div>
          <div className="crow-stock" style={{ color: p.stock === 0 ? '#dc2626' : p.stock <= 5 ? '#d97706' : '#16a34a' }}>
            {p.stock === 0 ? 'Нет в наличии' : p.stock <= 5 ? `Осталось ${p.stock} шт` : 'В наличии'}
          </div>
        </div>
        <div className="crow-right">
          <span className="crow-price">{fmt(effPrice(p))} с.</span>
          {p.discount > 0 && <span className="p-old" style={{ display: 'block', marginLeft: 0 }}>{fmt(p.price)} с.</span>}
          <button className="crow-add" disabled={p.stock === 0} onClick={() => { props.onAddToCart(p.id, 1); notify(`${p.brand} — в корзине`) }}>
            {p.stock === 0 ? '—' : '＋ В корзину'}
          </button>
        </div>
      </div>
    )
  }

  const navScreen: Screen = screen === 'detail' ? 'home' : screen === 'checkout' ? 'cart' : screen === 'success' ? 'orders' : screen

  return (
    <div className="shop-app">
      <div className="shop-head">
        <div className="shop-head-top">
          <Logo name={props.shopName} />
          <div className="head-actions">
            <button className="city-chip" onClick={() => setAddrOpen(true)}>
              <span className="city-pin"><Icon e="📍" /></span>{address?.settlement || 'Душанбе'} <span className="city-caret"><Icon e="▾" /></span>
            </button>
            <button className="icon-btn" onClick={toggleTheme} aria-label="Светлая или тёмная тема"><Icon e={theme === 'dark' ? '☀️' : '🌙'} /></button>
            <button className="icon-btn" onClick={() => setScreen('profile')} aria-label="Профиль">
              {buyer ? <span className="icon-initial">{(buyer.fullName || buyer.login || '?').trim().charAt(0).toUpperCase()}</span> : <Icon e="👤" />}
            </button>
          </div>
        </div>
        <div className="search-box">
          <span className="s-ic"><Icon e="🔍" /></span>
          <input placeholder="Поиск: телефон, кроссовки, куртка, кофе…" value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && <span className="s-clear" onClick={() => setSearch('')}><Icon e="✕" /></span>}
        </div>
      </div>

      <div
        className="phone-scroll"
        ref={scrollRef}
        onTouchStart={(e) => ptrOnStart(e.touches[0]?.clientY ?? 0)}
        onTouchMove={(e) => ptrOnMove(e.touches[0]?.clientY ?? 0)}
        onTouchEnd={ptrOnEnd}
        onPointerDown={(e) => { if (e.pointerType === 'mouse') ptrOnStart(e.clientY) }}
        onPointerMove={(e) => { if (e.pointerType === 'mouse') ptrOnMove(e.clientY) }}
        onPointerUp={(e) => { if (e.pointerType === 'mouse') ptrOnEnd() }}
      >
        {offline && (
          <div className="offline-strip">📴 Нет сети — показываем из кэша. Оплата и отправка чека недоступны.</div>
        )}
        <div className={`ptr ${ptrBusy ? 'busy' : ''}`} style={{ height: ptrBusy ? 42 : ptrPull }}>
          <span className="ptr-ic">{ptrBusy ? '⟳' : ptrPull > 52 ? '↻' : '↓'}</span>
          <span className="ptr-txt">{ptrBusy ? 'Обновляем товары…' : ptrPull > 52 ? 'Отпустите — обновим' : 'Потяните вниз'}</span>
        </div>
        <div className="screen-anim" key={screen}>
        {screen === 'store' && activeStore && (
          <StorePage
            store={activeStore}
            stores={props.stores}
            products={activeProducts}
            categories={props.categories}
            address={address}
            stockByBranch={props.stockByBranch}
            favs={favs}
            onAddToCart={props.onAddToCart}
            onToggleFav={props.onToggleFav}
            onOpenProduct={openProduct}
            onOpenStore={openStore}
            onBack={() => setScreen('home')}
            notify={notify}
            onAddress={() => setAddrOpen(true)}
          />
        )}

        {screen === 'store' && !activeStore && (
          <div className="empty-state">
            <div className="big"><Icon e="🏪" /></div>
            <h3>Магазин не найден</h3>
            <p>Возможно, продавец убрал его с платформы.</p>
            <button className="btn-primary" style={{ flex: 'none', padding: '12px 26px', marginTop: 16 }} onClick={() => setScreen('home')}>На главную</button>
          </div>
        )}

        {screen === 'profile' && (
          <BuyerProfile
            buyer={buyer}
            address={address}
            ordersCount={orders.length}
            favsCount={favs.length}
            cartCount={cartCount}
            theme={theme}
            onToggleTheme={toggleTheme}
            onAddress={() => setAddrOpen(true)}
            onFavs={() => setScreen('favs')}
            onBack={() => setScreen('home')}
            onLogin={() => { setAccMode('login'); setAccMsg(null); setAccOpen(true) }}
            onLogout={doLogout}
            onProfileChange={(b) => setBuyer(b)}
            onSwitchToSeller={() => goToRole('seller')}
            notify={notify}
          />
        )}

        {screen === 'home' && (
          <>
              <div className="hero-sea" key={heroIndex} style={{ background: heroSlides[heroIndex].grad }}>
                <span className="hero-kicker"><Icon e="📍" /> {heroSlides[heroIndex].kicker}</span>
                <h1>{heroSlides[heroIndex].title}</h1>
                <p>{heroSlides[heroIndex].text}</p>
                <div className="hero-perks">
                  <div><span className="hp-ic"><Icon e="🚚" /></span><span>Доставка<br />по всему РТ</span></div>
                  <div><span className="hp-ic"><Icon e="💵" /></span><span>Оплата<br />при получении</span></div>
                  <div><span className="hp-ic"><Icon e="🎁" /></span><span>Промокод<br />{activePromoBest ? `${activePromoBest.code} −${activePromoBest.percent}%` : 'по акциям магазинов'}</span></div>
                  <div><span className="hp-ic"><Icon e="↩️" /></span><span>Возврат<br />7 дней</span></div>
                </div>
                <button
                  className="code-sea"
                  onClick={() => {
                    if (heroSlides[heroIndex].cta === 'promo' && heroSlides[heroIndex].promoCode) {
                      applyPromo(heroSlides[heroIndex].promoCode!)
                      setScreen('cart')
                    } else {
                      setScreen('catalog'); setCatalogCat(null); setStoreFilter(null); setSearch('')
                    }
                  }}
                >
                  <Icon e={heroSlides[heroIndex].cta === 'promo' ? '🎁' : '🧱'} /> {heroSlides[heroIndex].cta === 'promo' ? `${heroSlides[heroIndex].promoCode} −${props.promos.find((x) => x.code === heroSlides[heroIndex].promoCode)?.percent || 0}%` : 'Смотреть товары'}
                </button>
              </div>
              <div className="dots-sea">
                {heroSlides.length > 1 && heroSlides.map((_, i) => (
                  <button key={i} className={i === heroIndex ? 'on' : ''} onClick={() => setSlide(i)} aria-label={`Баннер ${i + 1}`} />
                ))}
              </div>

              <div className="section-head" style={{ paddingBottom: 3 }}>
                <h2><span className="fire"><Icon e="🔥" /></span> Акции дня</h2>
                <span style={{ fontSize: 11, fontWeight: 800, color: '#e11d48' }}>скидки до −25%</span>
              </div>
              <div className="deal-row">
                {activeProducts.filter((p) => p.discount >= 15).sort((a, b) => b.discount - a.discount).slice(0, 8).map((p) => (
                  <div className="deal-card" key={p.id}>
                    <div className="d-img">
                      <PhotoStrip images={p.images} alt={p.name} onTap={() => openProduct(p.id)} />
                      <span className="badge-sale">−{p.discount}%</span>
                    </div>
                    <div className="d-body">
                      <div className="d-name" onClick={() => openProduct(p.id)}>{p.name}</div>
                      <div className="d-foot">
                        <div>
                          <span className="d-price">{fmt(effPrice(p))} с.</span>
                          <span className="d-old">{fmt(p.price)} с.</span>
                        </div>
                        <button className="deal-add" disabled={p.stock === 0} title="В корзину" onClick={() => { props.onAddToCart(p.id, 1); notify(`${p.brand} — в корзине`) }}>+</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="section-head" style={{ paddingBottom: 4 }}>
                <h2>Категории</h2>
                <button className="link-more" onClick={() => { setScreen('catalog'); setCatalogCat(null); setStoreFilter(null); setSearch('') }}>Все товары ›</button>
              </div>
              <div className="cat-tiles">
                {visibleCategories.map((c) => (
                  <button
                    key={c.slug}
                    className={`cat-tile-mini ${cat === c.slug ? 'on' : ''}`}
                    onClick={() => setCat(c.slug)}
                  >
                    <span className="ct-ic"><Icon e={c.icon} /></span>
                    <span className="ct-name">{c.name}</span>
                    <span className="ct-count">{countFor(c.slug)} тов.</span>
                  </button>
                ))}
              </div>

              <div className="section-head">
                <h2>{cat === 'all' ? 'Рекомендуем вам' : visibleCategories.find((c) => c.slug === cat)?.name}</h2>
                <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                  <option value="popular">Сначала популярные</option>
                  <option value="cheap">Сначала дешевле</option>
                  <option value="expensive">Сначала дороже</option>
                  <option value="discount">Сначала скидки</option>
                </select>
              </div>

              {filtered.length === 0 ? (
                activeProducts.length === 0 ? (
                  <div className="empty-state">
                    <div className="big"><Icon e="🏪" /></div>
                    <h3>Магазины подключаются</h3>
                    <p>Товары появятся, как только продавцы их добавят.<br />Продавец может открыть магазин за пару минут.</p>
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="big"><Icon e="🔍" /></div>
                    <h3>Ничего не нашлось</h3>
                    <p>Попробуй другой запрос или категорию.</p>
                  </div>
                )
              ) : (
                <div className="grid2">
                  {filtered.map((p) => {
                    const inCart = cart[p.id] || 0
                    const ep = effPrice(p)
                    return (
                      <div className="p-card" key={p.id}>
                        <div className="p-imgwrap">
                          <PhotoStrip images={p.images} alt={p.name} onTap={() => openProduct(p.id)} />
                          {p.discount > 0 && <span className="badge-sale">−{p.discount}%</span>}
                          <button className={`fav-btn ${favs.includes(p.id) ? 'on' : ''}`} onClick={() => toggleFav(p)} aria-label="В избранное"><Icon e="❤️" /></button>
                          <span className={`badge-stock ${p.stock === 0 ? 'out' : p.stock <= 5 ? 'low' : ''}`}>
                            {p.stock === 0 ? 'Нет в наличии' : p.stock <= 5 ? `Осталось ${p.stock} шт` : 'В наличии'}
                          </span>
                        </div>
                        <div className="p-body">
                          <div className="p-brand">{p.brand}</div>
                          <div className="p-name" onClick={() => openProduct(p.id)}>{p.name}</div>
                          {storeOf(p) && (
                            <button className="p-store" onClick={() => openStore(storeOf(p)!.id)}>
                              <Icon e={storeOf(p)!.emoji || '🏪'} /> {storeOf(p)!.name}
                            </button>
                          )}
                          <div className="p-rate">{p.reviews > 0 ? `★ ${p.rating}` : '☆'} <span>· {reviewsLabel(p.reviews)}</span></div>
                          <div className="price-add-row">
                            <div>
                              <span className="p-price">{fmt(ep)} <small>с.</small></span>
                              {p.discount > 0 && <span className="p-old" style={{ marginLeft: 6 }}>{fmt(p.price)} с.</span>}
                            </div>
                            <button
                              className={`add-sea ${inCart > 0 ? 'in-cart' : ''}`}
                              disabled={p.stock === 0}
                              title="В корзину"
                              aria-label="В корзину"
                              onClick={() => { props.onAddToCart(p.id, 1); notify(`${p.brand} — в корзине`) }}
                            >
                              {p.stock === 0 ? '—' : inCart > 0 ? `×${inCart}` : '+'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}

          {screen === 'detail' && selected && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('home')}><Icon e="←" /></button>
                <h3>{selected.name}</h3>
                <button className={`fav-btn ${favs.includes(selected.id) ? 'on' : ''}`} onClick={() => toggleFav(selected)} aria-label="В избранное"><Icon e="❤️" /></button>
              </div>
              <div className="gallery-main">
                <img src={selected.images[galleryIdx] || selected.image} alt={selected.name} />
                {selected.discount > 0 && <span className="badge-sale" style={{ fontSize: 13, padding: '5px 11px' }}>−{selected.discount}%</span>}
              </div>
              {selected.images.length > 1 && (
                <div className="thumbs">
                  {selected.images.map((im, i) => (
                    <img key={i} src={im} alt="" className={i === galleryIdx ? 'on' : ''} onClick={() => setGalleryIdx(i)} />
                  ))}
                </div>
              )}
              <div className="detail-pad">
                <div className="p-brand">{selected.brand} · артикул {selected.sku}</div>
                <div className="p-name">{selected.name}</div>
                <div className="p-rate" style={{ fontSize: 13, marginTop: 4 }}>{selected.reviews > 0 ? `★ ${selected.rating}` : '☆'} <span>· {reviewsLabel(selected.reviews)} · {selected.sales} продаж</span></div>
                <div className="rev-block">
                  <div className="rev-head">
                    <b>Отзывы покупателей</b>
                    <button className="rev-add" onClick={() => { setReviewFor({ productId: selected.id, name: selected.name }); setReviewPick(0); setReviewStars(0); setReviewText('') }}>✍️ Отзыв</button>
                  </div>
                  {reviews.length === 0 ? (
                    <div className="rev-empty">Отзывов пока нет — станьте первым, кто поделится впечатлением.</div>
                  ) : !revOpen ? (
                    <button className="rev-toggle" onClick={() => setRevOpen(true)}>
                      👁 Показать отзывы ({reviews.length})
                    </button>
                  ) : (
                    <>
                      {reviews.map((r) => (
                        <div className="rev-item" key={r.id}>
                          <div className="rev-top"><b>{r.author}</b><span className="rev-stars">{'★'.repeat(r.rating)}{'☆'.repeat(Math.max(0, 5 - r.rating))}</span><span className="rev-date">{r.createdAt}</span></div>
                          {r.text ? <div className="rev-text">{r.text}</div> : null}
                          {r.reply ? <div className="rev-reply"><b>Ответ магазина:</b> {r.reply}</div> : null}
                        </div>
                      ))}
                      {reviews.length > 1 && (
                        <button className="rev-toggle" onClick={() => setRevOpen(false)}>▲ Свернуть отзывы</button>
                      )}
                    </>
                  )}
                </div>
                <div className="price-block">
                  <span className="now">{fmt(effPrice(selected))} с.</span>
                  {selected.discount > 0 && <span className="was">{fmt(selected.price)} с.</span>}
                  {selected.discount > 0 && <span className="pill sale">скидка {selected.discount}%{selected.discountEnd ? ` до ${selected.discountEnd}` : ''}</span>}
                </div>
                <div style={{ marginTop: 7 }}>
                  <span className={`pill ${selected.stock === 0 ? 'stock-out' : selected.stock <= 5 ? 'stock-low' : 'stock-ok'}`}>
                    {selected.stock === 0 ? 'Нет в наличии' : selected.stock <= 5 ? `Осталось ${selected.stock} шт — успей купить` : 'В наличии'}
                  </span>
                </div>

                {storeOf(selected) && (
                  <div className="mini-card">
                    <h4><Icon e={storeOf(selected)!.type === 'shop' ? '🏪' : '🛎️'} /> {storeOf(selected)!.type === 'shop' ? 'Продавец' : 'Исполнитель услуги'}</h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                      <span style={{ width: 44, height: 44, flex: 'none', borderRadius: 14, background: `${storeOf(selected)!.color}22`, display: 'grid', placeItems: 'center' }}><Icon e={storeOf(selected)!.emoji || '🏪'} /></span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b style={{ fontSize: 14, cursor: 'pointer' }} onClick={() => openStore(storeOf(selected)!.id)}>{storeOf(selected)!.name}</b>
                        <span className={`pill ${storeOf(selected)!.type === 'shop' ? 'accepted' : 'delivering'}`} style={{ marginLeft: 7 }}>{storeOf(selected)!.type === 'shop' ? 'Магазин' : 'Услуга'}</span>
                        <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 3 }}>
                          <Icon e="📍" /> {storeOf(selected)!.city} · ★ {storeOf(selected)!.rating || 'новый'} · на BozorTJ с {storeOf(selected)!.joined}
                        </div>
                      </div>
                    </div>
                    <button
                      className="btn-outline"
                      style={{ width: '100%', marginTop: 10, padding: '10px 0', fontSize: 13 }}
                      onClick={() => openStore(storeOf(selected)!.id)}
                    >
                      Все товары магазина →
                    </button>
                    {/* Чат с магазином: WhatsApp / Facebook / Instagram из настроек продавца. */}
                    {(() => {
                      const st = storeOf(selected)!
                      const links = [
                        { label: 'WhatsApp', url: store.messengerUrl('whatsapp', st.whatsapp || '', st.phone) },
                        { label: 'Facebook', url: store.messengerUrl('facebook', st.facebook || '') },
                        { label: 'Instagram', url: store.messengerUrl('instagram', st.instagram || '') },
                      ].filter((l) => l.url)
                      if (links.length === 0) return null
                      return (
                        <div className="oc-chat" style={{ marginTop: 9 }}>
                          <span className="oc-chat-label">💬 Чат с магазином:</span>
                          {links.map((l) => (
                            <a key={l.label} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>
                          ))}
                        </div>
                      )
                    })()}
                  </div>
                )}

                {showsBranches(storeOf(selected)) && (
                  <BranchesBlock
                    branches={branches}
                    loading={branchesLoading}
                    hasAddress={!!address}
                    myPlace={address?.settlement || ''}
                    onOrderHere={orderFromBranch}
                    onOpenStore={openStore}
                    onAddress={() => setAddrOpen(true)}
                  />
                )}

                <div className="mini-card">
                  <h4>Описание</h4>
                  <p style={{ fontSize: 13, color: '#475569', lineHeight: 1.55 }}>{selected.description}</p>
                </div>

                <div className="mini-card">
                  <h4>Характеристики</h4>
                  {Object.entries(selected.specs).map(([k, v]) => (
                    <div className="spec-row" key={k}><b>{k}</b><span>{v}</span></div>
                  ))}
                </div>

                <div className="mini-card">
                  <h4><Icon e="🚚" /> Доставка по Таджикистану</h4>
                  {zones.slice(0, 3).map((z) => (
                    <div className="spec-row" key={z.id}>
                      <b>{z.city}</b>
                      <span>{z.days} · {z.freeFrom != null ? `бесплатно от ${fmt(z.freeFrom)} с.` : `${fmt(z.cost)} с.`}</span>
                    </div>
                  ))}
                  <p style={{ fontSize: 12, color: 'var(--gray)', marginTop: 7 }}>В другие города и районы — менеджер уточнит после заказа.</p>
                </div>

                {selected.stock > 0 && (
                  <div className="qty-row">
                    <span style={{ fontSize: 13, fontWeight: 700, color: '#475569' }}>Количество:</span>
                    <div className="qty-ctl">
                      <button onClick={() => setDetailQty(Math.max(1, detailQty - 1))}>−</button>
                      <b>{detailQty}</b>
                      <button onClick={() => setDetailQty(Math.min(selected.stock, detailQty + 1))}>+</button>
                    </div>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>итого: {fmt(effPrice(selected) * detailQty)} с.</span>
                  </div>
                )}
              </div>
              <div className="sticky-buy" style={{ position: 'sticky', bottom: 0 }}>
                <button className="btn-outline" disabled={selected.stock === 0} onClick={() => { props.onAddToCart(selected.id, detailQty); notify(`🛒 Добавлено ${detailQty} шт в корзину`) }}>
                  В корзину
                </button>
                <button className="btn-primary" disabled={selected.stock === 0} onClick={() => { props.onAddToCart(selected.id, detailQty); setScreen('checkout') }}>
                  {selected.stock === 0 ? 'Нет в наличии' : 'Купить сейчас'}
                </button>
              </div>
            </>
          )}

          {screen === 'cart' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('home')}><Icon e="←" /></button>
                <h3>Корзина {cartCount > 0 && `· ${cartCount} товар(а)`}</h3>
                {cartCount > 0 && <button style={{ width: 'auto', padding: '0 12px', color: '#dc2626', fontSize: 12.5, fontWeight: 700 }} onClick={() => { props.onClearCart(); setAppliedPromo(null); notify('🧹 Корзина очищена') }}>Очистить</button>}
              </div>
              {cartItems.length === 0 ? (
                <div className="empty-state">
                  <div className="big"><Icon e="🛒" /></div>
                  <h3>Корзина пустая</h3>
                  <p>Загляни в каталог — электроника, одежда,<br />продукты и товары для дома.</p>
                  <button className="btn-primary" style={{ flex: 'none', padding: '12px 26px', marginTop: 16 }} onClick={() => setScreen('home')}>Перейти в каталог</button>
                </div>
              ) : (
                <>
                  <div style={{ height: 12 }} />
                  {cartItems.map(({ product: p, qty }) => (
                    <div className="cart-item" key={p.id}>
                      <img src={p.image} alt="" loading="lazy" decoding="async" onClick={() => openProduct(p.id)} style={{ cursor: 'pointer' }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="ci-name">{p.name}</div>
                        <div className="ci-price">{fmt(effPrice(p))} с. {p.discount > 0 && <span className="p-old">{fmt(p.price)} с.</span>}</div>
                        <div className="mini-qty">
                          <button onClick={() => props.onSetCartQty(p.id, qty - 1)}>−</button>
                          <b>{qty}</b>
                          <button onClick={() => props.onSetCartQty(p.id, Math.min(p.stock, qty + 1))}>+</button>
                        </div>
                      </div>
                      <button className="remove-link" onClick={() => props.onSetCartQty(p.id, 0)} aria-label="Убрать"><Icon e="✕" /></button>
                    </div>
                  ))}

                  <div className="free-line">
                    {subtotal >= FREE_DELIVERY_FROM
                      ? 'Доставка по Душанбе бесплатна'
                      : `До бесплатной доставки по Душанбе: ${fmt(Math.max(0, FREE_DELIVERY_FROM - subtotal))} с.`}
                    <div className="bar-sea"><i style={{ width: `${Math.min(100, (subtotal / FREE_DELIVERY_FROM) * 100)}%` }} /></div>
                  </div>

                  <div style={{ padding: '12px 14px 0', fontSize: 13, fontWeight: 800 }}>Есть промокод?</div>
                  <div className="promo-row" style={{ marginTop: 8 }}>
                    <input placeholder="SALE10" value={promoInput} onChange={(e) => { setPromoInput(e.target.value); setPromoError('') }} onKeyDown={(e) => e.key === 'Enter' && applyPromo()} />
                    <button onClick={() => applyPromo()}>ОК</button>
                  </div>
                  {promoError && <div style={{ padding: '7px 16px 0', fontSize: 12.5, color: '#dc2626', fontWeight: 700 }}>{promoError}</div>}
                  {appliedPromo && (
                    <div className="promo-ok">
                      <Icon e="🎁" /> Промокод {appliedPromo.code} — скидка {appliedPromo.percent}% ({fmt(promoDiscount)} с.)
                      <button style={{ float: 'right', border: 0, background: 'none', fontWeight: 900 }} onClick={() => { setAppliedPromo(null); setPromoInput('') }} aria-label="Убрать промокод"><Icon e="✕" /></button>
                    </div>
                  )}

                  <div className="summary">
                    <div className="sum-row"><span>Товары ({cartCount})</span><b>{fmt(subtotal)} с.</b></div>
                    {promoDiscount > 0 && <div className="sum-row"><span>Скидка по промокоду</span><span className="green">−{fmt(promoDiscount)} с.</span></div>}
                    <div className="sum-row"><span>Доставка</span><span style={{ color: '#94a3b8' }}>при оформлении</span></div>
                    <div className="sum-row total"><span>Итого товары</span><span>{fmt(subtotal - promoDiscount)} с.</span></div>
                  </div>
                  <div style={{ padding: '0 14px 20px' }}>
                    <button className="btn-primary" style={{ width: '100%' }} onClick={() => setScreen('checkout')}>Оформить заказ · {fmt(subtotal - promoDiscount)} с.</button>
                  </div>
                </>
              )}
            </>
          )}

          {screen === 'checkout' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('cart')}><Icon e="←" /></button>
                <h3>Оформление заказа</h3>
              </div>
              <div style={{ height: 12 }} />
              {branchChoices.length > 1 && chosenBranch && (
                <button type="button" className="branch-pick-row" onClick={() => setBranchSheetOpen(true)}>
                  <span className="bp-ic"><Icon e="🏬" /></span>
                  <span className="bp-text">
                    <b>Заказ из: {chosenBranch.name}</b>
                    <small>
                      <Icon e="📍" /> {chosenBranch.address}
                      {chosenBranch.available < chosenBranch.total ? ' · не всё есть, можно выбрать другой филиал' : ' · всё есть в наличии'}
                    </small>
                  </span>
                  <span className="bp-change">изменить ›</span>
                </button>
              )}
              <div className="field">
                <label>Ваше имя</label>
                <input placeholder="Например: Фарход" value={fName} onChange={(e) => setFName(e.target.value)} />
              </div>
              <div className="field">
                <label>Телефон</label>
                <input placeholder="+992 90 000 00 00" value={fPhone} onChange={(e) => setFPhone(e.target.value)} />
              </div>
              <div className="field">
                <label>Город доставки</label>
                <select value={fCity} onChange={(e) => setFCity(e.target.value)}>
                  {cityZones.map((z) => <option key={z.id} value={z.city}>{z.city} — {z.days}</option>)}
                  <option value="Другой город">Другой город / район РТ</option>
                </select>
              </div>
              <div className="field">
                <label>Адрес</label>
                <input placeholder="Улица, дом, квартира / ориентир" value={fAddress} onChange={(e) => setFAddress(e.target.value)} />
              </div>
              <div className="field">
                <label>Комментарий (необязательно)</label>
                <input placeholder="Позвонить перед доставкой…" value={fComment} onChange={(e) => setFComment(e.target.value)} />
              </div>

              <div style={{ padding: '6px 14px 8px', fontSize: 13, fontWeight: 800 }}>Как платим</div>
              {allowCash && (
                <button type="button" className={`pay-opt ${fPayment === 'cash' ? 'on' : ''}`} onClick={() => setFPayment('cash')}>
                  <span className="pi"><Icon e="💵" /></span>
                  <span>
                    <b>При получении</b>
                    <p>Курьер привезёт товар — деньги отдаёшь при встрече.</p>
                  </span>
                </button>
              )}
              {allowOnline && (
                <button type="button" className={`pay-opt ${fPayment === 'online_pending' ? 'on' : ''}`} onClick={() => setFPayment('online_pending')}>
                  <span className="pi"><Icon e="💳" /></span>
                  <span>
                    <b>Онлайн-перевод на карту</b>
                    <p>Переведи на карту магазина и пришли чек — заказ сразу подтвердится.</p>
                  </span>
                </button>
              )}
              {!allowCash && !allowOnline && (
                <div className="note-box warn" style={{ margin: '0 14px 10px' }}>
                  Магазин временно не принимает заказы: не выбран способ оплаты. Позвоните продавцу.
                </div>
              )}

              <div className="summary">
                <div className="sum-row"><span>Товары ({cartCount})</span><b>{fmt(subtotal)} с.</b></div>
                {promoDiscount > 0 && <div className="sum-row"><span>Промокод {appliedPromo?.code}</span><span className="green">−{fmt(promoDiscount)} с.</span></div>}
                <div className="sum-row">
                  <span>{productDelivery > 0 || storeDelivery > 0 ? 'Доставка магазина' : `Доставка в г. ${fCity}`}</span>
                  {deliveryCost === 0 ? <span className="free">Бесплатно</span> : <b>{fmt(deliveryCost)} с.</b>}
                </div>
                {zone?.freeFrom != null && deliveryCost > 0 && (
                  <div className="sum-row"><span style={{ fontSize: 11.5, color: '#94a3b8' }}>Бесплатно от {fmt(zone.freeFrom)} с. — не хватает {fmt(zone.freeFrom - (subtotal - promoDiscount))} с.</span><span /></div>
                )}
                <div className="sum-row total"><span>Итого</span><span>{fmt(total)} с.</span></div>
              </div>

              {formError && <div className="note-box" style={{ margin: '0 14px 12px', background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {formError}</div>}
              <div style={{ padding: '0 14px 22px' }}>
                <button className="btn-primary" style={{ width: '100%' }} onClick={confirmOrder}>Подтвердить заказ · {fmt(total)} с.</button>
                <p style={{ textAlign: 'center', fontSize: 11.5, color: '#94a3b8', marginTop: 9 }}>Менеджер перезвонит для подтверждения</p>
              </div>
            </>
          )}

          {screen === 'success' && (
            <div className="success-wrap">
              <div className="ok-c"><Icon e="✓" /></div>
              <h2>Заказ принят!</h2>
              <p>Спасибо за покупку. Менеджер скоро позвонит<br />и подтвердит заказ.<br />Статус можно смотреть в разделе «Заказы».</p>
              <div className="ord-num">Заказ № {lastOrderNumber}</div>
              {fPayment === 'online_pending' && (
                <button className="btn-primary" style={{ width: '100%', marginTop: 16 }} onClick={() => setScreen('pay')}>
                  <Icon e="💳" /> Оплатить переводом на карту
                </button>
              )}
              <div style={{ display: 'flex', gap: 9, marginTop: 22 }}>
                <button className="btn-outline" onClick={() => setScreen('orders')}>Мои заказы</button>
                <button className="btn-primary" onClick={() => setScreen('home')}>К покупкам</button>
              </div>
            </div>
          )}

          {screen === 'pay' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('success')}><Icon e="←" /></button>
                <h3>{t('pay.title')} № {lastOrderNumber}</h3>
              </div>
              <div style={{ padding: '0 16px' }}>
                <div className="note-box">
                  <Icon e="💳" /> <b>Заказ {fmt(payTotal)} с.</b> Переведите сумму на карту магазина (детали ниже),<br />
                  загрузите чек перевода — система сама проверит чек, сумму, карту и статус,<br />
                  и активирует заказ, если всё совпадёт.
                </div>
                {payStoreInfo && (
                  <div className="field" style={{ marginTop: 12 }}>
                    <label>Куда переводить деньги</label>
                    <div className="pay-req">
                      <div className="pr-top">
                        <span className="pr-logo"><Icon e="🏪" /></span>
                        <span className="pr-store">
                          <b>{sellerPay?.name || payStoreInfo.name}</b>
                          <small><Icon e="📍" /> {sellerPay?.address || payStoreInfo.address || '—'}</small>
                        </span>
                      </div>
                      {(sellerPay?.card || sellerPay?.payPhone) ? (
                        <>
                          {sellerPay?.bank && (
                            <div className="pr-row"><span>Банк</span><b>{sellerPay.bank}</b></div>
                          )}
                          {sellerPay?.card && (
                            <div className="pr-row">
                              <span>Номер карты</span>
                              <b className="pr-num">{store.prettyCardNumber(sellerPay.card)}</b>
                            </div>
                          )}
                          {sellerPay?.payPhone && (
                            <div className="pr-row">
                              <span>Кошелёк (DC / по номеру)</span>
                              <b className="pr-num">{store.prettyWallet(sellerPay.payPhone)}</b>
                            </div>
                          )}
                          {sellerPay?.holder && (
                            <div className="pr-row"><span>Владелец</span><b>{sellerPay.holder}</b></div>
                          )}
                          {sellerPay?.note && <div className="pr-note"><Icon e="💡" /> {sellerPay.note}</div>}
                          <div className="pr-note"><Icon e="💡" /> Переводите ровно <b>{payTotal} с.</b> — тогда оплата засчитается сразу.</div>
                          {sellerPay?.payPhone && (
                            <div className="pr-note">
                              <Icon e="📱" /> В приложении DC: «По номеру телефона» → <b>{store.normalizeWallet(sellerPay.payPhone)}</b>
                            </div>
                          )}
                          {sellerPay?.card && (
                            <button type="button" className="pr-copy" onClick={() => copyToClipboard(store.normalizeCard(sellerPay.card))}>
                              <Icon e="📋" /> Скопировать номер карты
                            </button>
                          )}
                          {sellerPay?.payPhone && (
                            <button type="button" className="pr-copy" onClick={() => copyToClipboard(store.walletForTransfer(sellerPay.payPhone))}>
                              <Icon e="📱" /> Скопировать номер кошелька
                            </button>
                          )}
                        </>
                      ) : (
                        <div className="pr-empty">
                          <Icon e="📞" /> Магазин ещё не указал номер карты. Позвоните{' '}
                          <a href={`tel:${payStoreInfo.phone}`}>{payStoreInfo.phone}</a> — там подскажут, куда перевести.
                        </div>
                      )}
                      <div className="pr-contact">
                        <Icon e="📞" /> <a href={`tel:${sellerPay?.phone || payStoreInfo.phone}`}>{sellerPay?.phone || payStoreInfo.phone}</a>
                      </div>
                    </div>
                  </div>
                )}
                <div className="field" style={{ marginTop: 12 }}>
                  <label>{t('pay.bank')}</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as any)}>
                    {payBankOptions.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                  </select>
                </div>
                <div className="field" style={{ marginTop: 12 }}>
                  <label>{t('pay.amount')}</label>
                  <input type="number" min={0} placeholder={String(payTotal)} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                </div>

                {/* Финансовое правило: переплата больше 3 с. — красное предупреждение с контактом продавца. */}
                {(() => {
                  const typed = Number(payAmount) || 0
                  const over = typed > 0 && typed - payTotal > PAY_OVER_LIMIT ? Math.round((typed - payTotal) * 100) / 100 : 0
                  if (over <= 0) return null
                  const wa = payStoreInfo ? store.messengerUrl('whatsapp', payStoreInfo.whatsapp || '', payStoreInfo.phone) : ''
                  return (
                    <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
                      <Icon e="🚨" /> <b>{`Вы перевели на ${fmt(over)} с. больше, чем стоит заказ (${fmt(payTotal)} с.)`}</b>
                      <div style={{ marginTop: 4 }}>
                        Если случайно перевели больше — позвоните продавцу или напишите в чат: договоритесь о возврате или зачёте на следующий заказ.
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                        {payStoreInfo?.phone && (
                          <a className="pr-copy" style={{ textDecoration: 'none', color: '#991b1b' }} href={`tel:${payStoreInfo.phone}`}>📞 Позвонить продавцу</a>
                        )}
                        {wa && (
                          <a className="pr-copy" style={{ textDecoration: 'none', color: '#991b1b' }} target="_blank" rel="noreferrer" href={wa}>💬 Чат с продавцом</a>
                        )}
                      </div>
                    </div>
                  )
                })()}
                <div className="field" style={{ marginTop: 12 }}>
                  <label><Icon e="📷" /> {t('pay.photo')}</label>
                  <input ref={fileRef} type="file" accept="image/*" capture="environment" style={{ fontSize: 12 }} onChange={(e) => onPayFile(e.target.files?.[0] ?? null)} />
                  {payFileName && (
                    <div className="hint">✓ {payFileName} — {t('pay.photoAttached')}</div>
                  )}
                </div>

                {payResult === 'paid' && (
                  <div className="note-box" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}><Icon e="✓" /> {t('pay.confirmed')}</div>
                )}
                {payResult === 'underpaid' && (
                  <div className="note-box" style={{ background: '#fffbeb', borderColor: '#fde68a', color: '#92400e' }}><Icon e="⚠" /> {t('pay.underpaid')}</div>
                )}
                {payResult === 'error' && (
                  <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
                    <Icon e="✕" /> {payError || 'Не удалось отправить чек — проверьте интернет и нажмите ещё раз. Оплата не потеряется.'}
                  </div>
                )}
                {payResult === 'mismatch' && (
                  <div className="note-box" style={{ background: '#fff7ed', borderColor: '#fed7aa', color: '#9a3412' }}>
                    <Icon e="⚠" /> {t('pay.mismatch')}
                    {payNote ? <div style={{ marginTop: 6, fontSize: 12 }}>{payNote}</div> : null}
                    <div style={{ marginTop: 6, fontSize: 12 }}>{t('pay.mismatchHint')}</div>
                  </div>
                )}
                {payResult === 'pending' && (
                  <div className="note-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e40af' }}>
                    {t('pay.pending')}
                  </div>
                )}

                {payOrder?.paymentStatus === 'pending' && (
                  <div className="note-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e40af', marginTop: 14 }}>
                    <Icon e="🧾" /> <b>Чек по этому заказу уже отправлен.</b> Продавец видит сумму и ждёт подтверждения —
                    отправлять чек повторно не нужно. Статус обновится сам, как только продавец подтвердит оплату.
                  </div>
                )}
                <button
                  className="btn-primary"
                  style={{ width: '100%', marginTop: 16 }}
                  disabled={payBusy || payDone || payResult === 'paid' || payOrder?.paymentStatus === 'pending' || (!payFile && !payPhoto)}
                  onClick={submitPayment}
                >
                  {payDone || payResult === 'paid' ? t('pay.paid')
                    : payOrder?.paymentStatus === 'pending' ? 'Чек уже отправлен — ждём продавца'
                    : payBusy ? t('pay.sending') : t('pay.send')}
                </button>
                <div style={{ display: 'flex', gap: 9, marginTop: 12 }}>
                  <button className="btn-outline" onClick={() => setScreen('orders')}>{t('pay.status')}</button>
                  <button className="btn-outline" onClick={() => setScreen('home')}>К покупкам</button>
                </div>
              </div>
            </>
          )}

          {screen === 'favs' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('home')}><Icon e="←" /></button>
                <h3><Icon e="❤️" /> Избранное</h3>
                <span className="pill paid">{favProducts.length}</span>
              </div>
              {favProducts.length === 0 ? (
                <div className="empty-state">
                  <div className="big"><Icon e="❤️" /></div>
                  <h3>Избранное пока пустое</h3>
                  <p>Нажми на сердечко у любого товара — он сохранится здесь,<br />даже если закрыть программу.</p>
                  <button className="btn-primary" style={{ marginTop: 14 }} onClick={() => { setScreen('catalog'); setCatalogCat(null) }}>Смотреть товары</button>
                </div>
              ) : (
                <>
                  <div className="fav-note"><Icon e="💡" /> Здесь товары, которые ты сохранил. Сердечко на карточке убирает товар из списка.</div>
                  {favProducts.map((p) => (
                    <div className="fav-row" key={p.id}>
                      <div className="crow-img" onClick={() => openProduct(p.id)}>
                        <img src={p.image} alt="" loading="lazy" decoding="async" />
                        {p.discount > 0 && <span className="badge-sale">−{p.discount}%</span>}
                      </div>
                      <div className="crow-mid" onClick={() => openProduct(p.id)}>
                        <div className="crow-brand">{p.brand}</div>
                        <div className="crow-name">{p.name}</div>
                        <div className="crow-price">
                          {fmt(effPrice(p))} с.
                          {p.discount > 0 && <small className="crow-old">{fmt(p.price)} с.</small>}
                        </div>
                      </div>
                      <div className="fav-actions">
                        <button
                          className="add-btn"
                          disabled={p.stock === 0}
                          onClick={() => { props.onAddToCart(p.id, 1); notify(`${p.name} — в корзине`) }}
                        >
                          {p.stock === 0 ? 'Нет' : 'В корзину'}
                        </button>
                        <button className="fav-remove" onClick={() => toggleFav(p)}>Убрать</button>
                      </div>
                    </div>
                  ))}
                  <div style={{ height: 14 }} />
                </>
              )}
            </>
          )}

          {screen === 'catalog' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('home')}><Icon e="←" /></button>
                <h3><Icon e="🧱" /> Каталог BozorTJ</h3>
                <span className="pill paid">{activeProducts.length} товаров</span>
              </div>
              <div className="search-box" style={{ margin: '11px 13px 0' }}>
                <span className="s-ic"><Icon e="🔍" /></span>
                <input placeholder="Поиск по каталогу: телефон, куртка, пицца…" value={search} onChange={(e) => setSearch(e.target.value)} />
                {search && <span className="s-clear" onClick={() => setSearch('')}><Icon e="✕" /></span>}
              </div>
              {storeFilter != null && props.stores.find((s) => s.id === storeFilter) && (
                <div className="promo-ok" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1 }}>
                    <Icon e="🏪" /> Товары магазина <b>{props.stores.find((s) => s.id === storeFilter)!.name}</b> · {props.stores.find((s) => s.id === storeFilter)!.city}
                  </span>
                  <button style={{ border: 0, background: 'none', fontWeight: 900 }} onClick={() => setStoreFilter(null)} aria-label="Сбросить"><Icon e="✕" /></button>
                </div>
              )}
              {!search.trim() && !catalogCat && storeFilter == null && (
                <>
                  <div className="section-head">
                    <h2>Все категории</h2>
                    <button className="link-more" onClick={() => setCatalogCat('all')}>Все товары ›</button>
                  </div>
                  <div className="cat-tiles">
                    {visibleCategories.map((c) => (
                      <button key={c.slug} className="cat-tile-mini" onClick={() => setCatalogCat(c.slug)}>
                        <span className="ct-ic"><Icon e={c.icon} /></span>
                        <span className="ct-name">{c.name}</span>
                        <span className="ct-count">{countFor(c.slug)} тов.</span>
                      </button>
                    ))}
                  </div>
                  <div className="note-box" style={{ margin: '4px 13px 16px' }}><Icon e="💡" /> Нажми на категорию — покажем только её товары. Скидки — кнопкой «🔥 Только со скидкой».</div>
                </>
              )}
              {(search.trim() || catalogCat || storeFilter != null) && (
                <>
                  <div className="section-head">
                    <h2>
                      {search.trim()
                        ? `Результаты: ${catalogResults.length}`
                        : storeFilter != null && !catalogCat
                          ? 'Товары магазина'
                          : visibleCategories.find((c) => c.slug === catalogCat)?.name}
                    </h2>
                    <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                      <option value="popular">Сначала популярные</option>
                      <option value="cheap">Сначала дешевле</option>
                      <option value="expensive">Сначала дороже</option>
                      <option value="discount">Сначала скидки</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 7, padding: '0 13px 9px', flexWrap: 'wrap' }}>
                    <button className={`chip-f ${onlyDiscount ? 'on' : ''}`} onClick={() => setOnlyDiscount(!onlyDiscount)}><Icon e="🔥" /> Только со скидкой</button>
                    {catalogCat && !search.trim() && (
                      <button className="chip-f" onClick={() => setCatalogCat(null)}><Icon e="←" /> Все категории</button>
                    )}
                    {search.trim() && (
                      <button className="chip-f" onClick={() => setSearch('')}><Icon e="✕" /> Сбросить поиск</button>
                    )}
                  </div>
                  {catalogResults.length === 0 ? (
                    <div className="empty-state">
                      <div className="big"><Icon e="🧺" /></div>
                      <h3>Здесь пока пусто</h3>
                      <p>В этой категории пока нет товаров с доступом.<br />Попробуй другую категорию или сбрось фильтры.</p>
                      <button className="btn-primary" style={{ flex: 'none', padding: '11px 22px', marginTop: 14 }} onClick={() => { setSearch(''); setCatalogCat(null); setStoreFilter(null); setOnlyDiscount(false) }}>Сбросить фильтры</button>
                    </div>
                  ) : (
                    <div className="cat-list">{catalogResults.map(renderRow)}</div>
                  )}
                </>
              )}
            </>
          )}

          {screen === 'orders' && (
            <>
              <div className="back-row">
                <button onClick={() => setScreen('home')}><Icon e="←" /></button>
                <h3>Мои заказы</h3>
              </div>
              <p style={{ padding: '10px 16px 4px', fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
                Сюда приходит твой заказ сразу после оформления. Для онлайн-оплаты используй код оплаты на экране оплаты.
              </p>
              <div style={{ height: 8 }} />
              {orders.length === 0 && (
                <div className="empty-state"><div className="big"><Icon e="📦" /></div><h3>Заказов пока нет</h3></div>
              )}
              {[...orders].sort((a, b) => b.number - a.number).map((o) => {
                // Пока курьер едет: первые 30% времени показываем «Сборка», остальное — «Доставка».
                let idx = STATUS_FLOW.indexOf(o.status)
                let etaLeft = 0
                if (o.status === 'delivering' && o.etaAt && o.etaMinutes && o.etaMinutes > 0) {
                  const eta = new Date(o.etaAt).getTime()
                  const total = o.etaMinutes * 60000
                  const left = Math.max(0, eta - nowTick)
                  etaLeft = Math.ceil(left / 60000)
                  idx = left > total * 0.7 ? 2 : 3
                }
                // Чат: магазин — по соцсебям из настроек, доставщик — из снимка заказа.
                const orderStore = props.stores.find((s) => s.id === o.store_id)
                const courierSnap = (o.deliveryInfo?.courier || null) as { name?: string; phone?: string; messenger?: string; messenger_id?: string } | null
                const chatStore: { label: string; url: string }[] = orderStore ? ([
                  { label: 'WhatsApp', url: store.messengerUrl('whatsapp', orderStore.whatsapp || '', orderStore.phone) },
                  { label: 'Facebook', url: store.messengerUrl('facebook', orderStore.facebook || '') },
                  { label: 'Instagram', url: store.messengerUrl('instagram', orderStore.instagram || '') },
                ].filter((l) => l.url)) : []
                const courierUrl = courierSnap ? store.messengerUrl(courierSnap.messenger || '', courierSnap.messenger_id || '', courierSnap.phone || '') : ''
                return (
                  <div className="order-card" key={o.id}>
                    <div className="oc-top">
                      <div>
                        <div className="oc-title">Заказ № {o.number}</div>
                        <div className="oc-date">{o.date} · {o.city}</div>
                      </div>
                      <span className={`pill ${o.status}`}>{STATUS_LABELS[o.status]}</span>
                    </div>
                    {o.status !== 'cancelled' ? (
                      <div className="timeline">
                        {STATUS_FLOW.map((s, i) => (
                          <div key={s} style={{ display: 'contents' }}>
                            {i > 0 && <div className={`tl-line ${i <= idx ? 'done' : ''}`} />}
                            <div className={`tl-dot ${i <= idx ? 'done' : ''}`}><i /><span>{SHORT_STATUS[i]}</span></div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ marginTop: 8, fontSize: 12, color: '#991b1b', fontWeight: 700 }}><Icon e="✕" /> Заказ отменён. Если это ошибка — позвони в магазин.</div>
                    )}
                    <div className="oc-items">
                      {o.items.map((it, i) => (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                          <span style={{ flex: 1 }}>{it.name} × {it.qty}</span><span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmt(it.price * it.qty)} с.</span>
                        </div>
                      ))}
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, color: 'var(--gray)' }}>
                        <span>Доставка {o.promo ? `· промокод ${o.promo}` : ''}</span><span>{o.delivery === 0 ? 'бесплатно' : `${fmt(o.delivery)} с.`}</span>
                      </div>
                    </div>
                    <div className="oc-bottom">
                      <span className={`pill ${o.paymentStatus}`}>
                        {o.paymentStatus === 'paid' ? '✓ Оплачен'
                          : o.paymentStatus === 'underpaid' ? '⚠ Недоплата'
                          : o.paymentStatus === 'pending' ? '⏳ Ждём продавца'
                          : 'Оплата при получении'}
                      </span>
                      <b style={{ fontSize: 15 }}>Итого: {fmt(o.total)} с.</b>
                    </div>
                    {/* Данные чека из базы — прямо на карточке заказа. */}
                    {o.paymentMethod === 'online_pending' && receipts[o.id]?.receipt && (() => {
                      const r = receipts[o.id]!.receipt!
                      const bankLabel = ({ dcity: 'DC City', amonat: 'DC Кошелёк', alif: 'Alif', eskhata: 'Эсхата' } as Record<string, string>)[r.bank] || r.bank || 'чек'
                      // Финансовое правило: чек больше суммы заказа на >3 с. — красное предупреждение.
                      const base = r.expected ?? o.total
                      const over = r.amount != null && r.amount - base > PAY_OVER_LIMIT ? Math.round((r.amount - base) * 100) / 100 : 0
                      const wa = orderStore ? store.messengerUrl('whatsapp', orderStore.whatsapp || '', orderStore.phone) : ''
                      return (
                        <div className="oc-receipt">
                          <span className="ocr-line">🧾 Чек: <b>{bankLabel}</b> · {r.amount != null ? `${fmt(r.amount)} с.` : 'сумма по чеку'} · {r.operation ? `№${r.operation}` : 'без номера'} · {r.receiptAt || r.submittedAt}</span>
                          <span className={`ocr-state ocr-${r.status}`}>
                            {r.status === 'approved' ? '✓ Подтверждён продавцом'
                              : r.status === 'rejected' ? `✕ Отклонён${r.note ? ` — ${r.note}` : ''}`
                              : r.status === 'underpaid' ? `⚠ Недоплата${r.expected != null && r.amount != null ? ` — не хватает ${fmt(r.expected - r.amount)} с.` : ''}`
                              : '⏳ Ждёт подтверждения продавца'}
                          </span>
                          {over > 0 && (
                            <div className="ocr-over">
                              <b>{`🚨 На чеке на ${fmt(over)} с. больше суммы заказа (${fmt(base)} с.)`}</b>
                              <div>Если случайно перевели больше — позвоните продавцу или напишите в чат.</div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                                {orderStore?.phone && (
                                  <a href={`tel:${orderStore.phone}`}>📞 {orderStore.phone}</a>
                                )}
                                {wa && <a target="_blank" rel="noreferrer" href={wa}>💬 Чат с продавцом</a>}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })()}
                    {o.status === 'delivering' && o.etaAt ? (
                      <div style={{ marginTop: 6, fontSize: 12, color: '#475569' }}>
                        🚚 {etaLeft > 0 ? `Прибудет примерно через ${etaLeft} мин` : 'Курьер уже должен быть на месте'} · <b>{whenText(o.etaAt)}</b>
                      </div>
                    ) : null}
                    {o.status !== 'cancelled' && chatStore.length > 0 && (
                      <div className="oc-chat">
                        <span className="oc-chat-label">💬 Чат с магазином:</span>
                        {chatStore.map((l) => (
                          <a key={l.label} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>
                        ))}
                      </div>
                    )}
                    {/* Заказ в доставке: отдельный чат с доставщиком (кроме чата с магазином). */}
                    {o.status === 'delivering' && (
                      <div className="oc-chat oc-courier-chat">
                        <span className="oc-chat-label">🛵 Чат с доставщиком:</span>
                        {courierSnap ? (
                          <>
                            <span className="oc-chat-courier"><b>{courierSnap.name || 'Доставщик'}</b></span>
                            {courierSnap.phone && <a href={`tel:${courierSnap.phone}`}>📞 {courierSnap.phone}</a>}
                            {courierUrl && (
                              <a href={courierUrl} target="_blank" rel="noreferrer">Написать в {store.MESSENGER_LABELS[(courierSnap.messenger || 'whatsapp') as store.MessengerKind] || 'мессенджер'}</a>
                            )}
                            {/* У доставщика не указан мессенджер — даём контакт магазина, чтобы связаться всё равно было можно. */}
                            {!courierUrl && orderStore && store.messengerUrl('whatsapp', orderStore.whatsapp || '', orderStore.phone) && (
                              <>
                                <a href={store.messengerUrl('whatsapp', orderStore.whatsapp || '', orderStore.phone)} target="_blank" rel="noreferrer">WhatsApp магазина</a>
                                <span className="oc-chat-courier">доставщик не указал мессенджер</span>
                              </>
                            )}
                          </>
                        ) : (
                          <span className="oc-chat-courier">Магазин назначит доставщика — чат появится здесь</span>
                        )}
                      </div>
                    )}
                    {o.paymentMethod === 'online_pending' && o.status !== 'cancelled' && o.paymentStatus === 'unpaid' && (
                      <button className="oc-pay" onClick={() => { setLastOrderNumber(o.number); setScreen('pay') }}>
                        <Icon e="💳" /> Отправить чек об оплате
                      </button>
                    )}
                    {o.paymentMethod === 'online_pending' && o.status !== 'cancelled' && o.paymentStatus === 'pending' && (
                      <div className="oc-wait">
                        <Icon e="🧾" /> Чек отправлен — продавец проверит оплату и подтвердит её.
                        Отправлять чек повторно не нужно: продавец уже видит сумму и ждёт подтверждения.
                      </div>
                    )}
                    {o.paymentMethod === 'online_pending' && o.status !== 'cancelled' && o.paymentStatus === 'underpaid' && (
                      <>
                        <div className="oc-wait warn">
                          <Icon e="⚠" /> В присланном чеке сумма меньше заказа. Продавец видит, сколько не хватает.
                        </div>
                        <button className="oc-pay" onClick={() => { setLastOrderNumber(o.number); setScreen('pay') }}>
                          <Icon e="💳" /> Доплатить — отправить чек
                        </button>
                      </>
                    )}
                    <div className="oc-when">
                      <span>📅 Оформлен: <b>{o.date}</b></span>
                      {o.acceptedAt && <span>✅ Принят: <b>{whenText(o.acceptedAt)}</b></span>}
                      {o.etaAt && o.status === 'delivering' && <span>🚚 Прибудет: <b>{whenText(o.etaAt)}</b></span>}
                      {o.deliveredAt && <span>🏁 Получен: <b>{whenText(o.deliveredAt)}</b></span>}
                      {o.cancelledAt && <span>✕ Отменён: <b>{whenText(o.cancelledAt)}</b></span>}
                    </div>
                    {(o.status === 'new' || o.status === 'delivering' || o.status === 'cancelled' || !o.email) && (
                      <div className="oc-actions">
                        {!o.email && (
                          <button className="oc-received" disabled={orderBusy === o.id} onClick={() => refreshGuestOrder(o)}>
                            🔄 Обновить статус
                          </button>
                        )}
                        {o.status === 'new' && (
                          <button className="oc-cancel" disabled={orderBusy === o.id} onClick={() => orderAction(o, 'cancel')}>
                            ✕ Отменить заказ
                          </button>
                        )}
                        {o.status === 'delivered' && o.items.length > 0 && (
                          <button className="oc-received oc-rev" onClick={() => { setReviewFor({ order: o }); setReviewPick(0); setReviewStars(0); setReviewText('') }}>
                            ✍️ Отзыв
                          </button>
                        )}
                        {o.status === 'delivering' && (
                          <button className="oc-received" disabled={orderBusy === o.id} onClick={() => orderAction(o, 'received')}>
                            ✓ Заказ получен
                          </button>
                        )}
                        {o.status === 'cancelled' && (
                          <button className="oc-cancel" disabled={orderBusy === o.id} onClick={() => orderAction(o, 'delete')}>
                            🗑 Удалить из списка
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
        </div>

        <div className="bottom-nav">
          <span className="nav-ind" style={{ transform: `translateX(${(navScreen === 'home' ? 0 : navScreen === 'catalog' ? 1 : navScreen === 'favs' ? 2 : navScreen === 'cart' ? 3 : 4) * 100}%)` }} />
          <button className={navScreen === 'home' ? 'on' : ''} onClick={() => { setScreen('home'); setCat('all'); setSearch('') }}><Icon e='🏠' /><span>Главная</span></button>
          <button className={screen === 'catalog' ? 'on' : ''} onClick={() => { setScreen('catalog'); setCatalogCat(null); setStoreFilter(null); setSearch(''); setOnlyDiscount(false) }}><Icon e='🧱' /><span>Каталог</span></button>
          <button className={screen === 'favs' ? 'on' : ''} onClick={() => setScreen('favs')}>
            <Icon e='❤️' /><span>Избранное</span>
            {favs.length > 0 && <span className="nb">{favs.length}</span>}
          </button>
          <button className={screen === 'cart' || screen === 'checkout' ? 'on' : ''} onClick={() => setScreen(cartCount > 0 ? 'cart' : 'cart')}>
            <Icon e='🛒' /><span>Корзина</span>
            {cartCount > 0 && <span className="nb">{cartCount}</span>}
          </button>
          <button className={screen === 'orders' || screen === 'success' || screen === 'pay' ? 'on' : ''} onClick={() => setScreen('orders')}><Icon e='📦' /><span>Заказы</span></button>
        </div>

      {reviewFor && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setReviewFor(null)}>
          <div className="modal sm">
            <div className="modal-head">
              <div>
                <h2>✍️ Отзыв о товаре</h2>
                <p>{reviewFor.order ? 'Заказ получен — расскажите, как вам товар.' : reviewFor.name || 'Поделитесь впечатлением о покупке.'}</p>
              </div>
              <button className="icon-btn" onClick={() => setReviewFor(null)} aria-label="Закрыть"><Icon e="✕" /></button>
            </div>

            {reviewFor.order && reviewFor.order.items.length > 1 && (
              <div className="rev-pick">
                {reviewFor.order.items.map((it, i) => (
                  <button key={i} className={`chip-f ${reviewPick === i ? 'on' : ''}`} onClick={() => setReviewPick(i)}>{it.name}</button>
                ))}
              </div>
            )}

            {!buyer && (
              <div className="note-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e40af' }}>
                Отзыв может оставить покупатель, который получил товар. Войдите в аккаунт — и форма откроется.
              </div>
            )}

            <div className="rev-stars-pick" role="group" aria-label="Оценка">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} className={n <= reviewStars ? 'on' : ''} onClick={() => setReviewStars(n)} aria-label={`${n} из 5`}>★</button>
              ))}
              <span>{reviewStars ? `${reviewStars} из 5` : 'выберите оценку'}</span>
            </div>

            <textarea
              className="rev-input"
              rows={3}
              maxLength={600}
              placeholder="Что понравилось, что нет? (необязательно)"
              value={reviewText}
              onChange={(e) => setReviewText(e.target.value)}
            />

            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setReviewFor(null)}>Позже</button>
              <button className="btn-primary" disabled={reviewBusy || !buyer} onClick={submitReview}>
                {reviewBusy ? 'Отправляем…' : 'Отправить отзыв'}
              </button>
            </div>
          </div>
        </div>
      )}

      {addrOpen && (
        <LocationSheet
          value={address}
          notify={notify}
          onClose={() => setAddrOpen(false)}
          onSave={(a) => {
            setAddress(a)
            saveAddress(a)
            setAddrOpen(false)
            notify(`Доставка: ${formatAddress(a)}`)
          }}
        />
      )}

      <BranchSheet
        open={branchSheetOpen}
        choices={branchChoices}
        chosenId={chosenBranch?.storeId ?? null}
        onPick={(id) => {
          setOrderBranch(id)
          setBranchSheetOpen(false)
          const b = branchChoices.find((c) => c.storeId === id)
          if (b) notify(`Заказ из «${b.name}»`)
        }}
        onClose={() => setBranchSheetOpen(false)}
      />

      {accOpen && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setAccOpen(false)}>
          <div className="modal sm" style={{ maxWidth: 420 }}>
            <div className="modal-head">
              <div>
                <h2>{buyer ? 'Моя учётка' : 'Аккаунт покупателя'}</h2>
                <p>Гость может покупать без регистрации. Зарегистрируйся — чтобы следить за заказами.</p>
              </div>
              <button className="x-btn" onClick={() => setAccOpen(false)} aria-label="Закрыть"><Icon e="✕" /></button>
            </div>

            {buyer ? (
              <>
                <div className="kv-grid" style={{ marginBottom: 14 }}>
                  <div><div className="k">Имя</div><div className="v">{buyer.fullName || '—'}</div></div>
                  <div><div className="k">Телефон</div><div className="v">{buyer.phone || '—'}</div></div>
                  <div><div className="k">Логин</div><div className="v">{buyer.login || buyer.email}</div></div>
                  <div><div className="k">Роль</div><div className="v">Покупатель</div></div>
                </div>
                <div className="role-switch"
                  role="button"
                  tabIndex={0}
                  style={{ marginBottom: 12 }}
                  onClick={() => goToRole('seller')}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') goToRole('seller') }}
                >
                  <span className="rs-ic"><Icon e="🏪" /></span>
                  <span className="rs-txt">
                    <b>Я ещё и продавец</b>
                    <small>Переключиться в панель магазина — товары, склад и заказы</small>
                  </span>
                  <span className="rs-go">›</span>
                </div>
                <div className="modal-actions">
                  <button className="btn-primary" onClick={() => setAccOpen(false)}>Продолжить покупки</button>
                  <button className="btn-cancel" onClick={doLogout}>Выйти из аккаунта</button>
                </div>
              </>
            ) : (
              <>
                <div className="chips" style={{ marginBottom: 14 }}>
                  <button className={`chip-f ${accMode === 'login' ? 'on' : ''}`} onClick={() => { setAccMode('login'); setAccMsg(null) }}><Icon e="🔑" /> Войти</button>
                  <button className={`chip-f ${accMode === 'register' ? 'on' : ''}`} onClick={() => { setAccMode('register'); setAccMsg(null) }}><Icon e="✨" /> Регистрация</button>
                </div>

                {accMode === 'register' && (
                  <>
                    <div className="form-grid">
                      <div className="field"><label>Имя</label><input value={aName} onChange={(e) => setAName(e.target.value)} placeholder="Фарход" /></div>
                      <div className="field"><label>Фамилия</label><input value={aSurname} onChange={(e) => setASurname(e.target.value)} placeholder="Ахмедов" /></div>
                    </div>
                    <div className="field"><label>Телефон</label><input value={aPhone} onChange={(e) => setAPhone(e.target.value)} placeholder="+992 90 000 00 00" /></div>
                  </>
                )}

                <div className="field">
                  <label>Логин</label>
                  <input value={aLogin} onChange={(e) => setALogin(e.target.value)} placeholder="ваш логин" />
                </div>

                <div className="field">
                  <label>Пароль</label>
                  <input type="password" value={aPassword} onChange={(e) => setAPassword(e.target.value)} placeholder="••••••" />
                </div>

                {accMsg && (
                  <div className={`note-box ${accMsg.type === 'ok' ? '' : ''}`} style={accMsg.type === 'ok' ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' } : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
                    {accMsg.text}
                  </div>
                )}

                <div className="modal-actions">
                  <button className="btn-primary" disabled={accBusy} onClick={doAcc}>{accBusy ? 'Подожди…' : accMode === 'login' ? 'Войти' : 'Создать аккаунт'}</button>
                  <button className="btn-cancel" onClick={() => setAccOpen(false)}>Отмена</button>
                </div>
                <p className="hint" style={{ textAlign: 'center', marginTop: 8 }}>
                  {accMode === 'login' ? 'Не хочешь регистрироваться? Продолжай как <b>гость</b> — ничего не нужно вводить.' : 'Забыли пароль? Напишите владельцу Парвизу — он сбросит его из админ-панели.'}
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
