// Слой данных BozorTJ.
// Два режима:
//  - LIVE: Supabase (real backend) — запросы через RPC и client.
//  - DEMO: localStorage — полная эмулирация backend в браузере.
// Программы получают одинаковый API и работают в любом режиме.

import { supabase, rpc, rpcResult, select, invokeFunction, isOnline, waitForSession, hasSession, PASSWORD_RECOVERY_LINK, AUTH_LINK_ERROR } from './lib/supabase'
import { t } from './lib/i18n'
import { authErrorMessage, displayLogin, loginToEmail, normalizeLogin, normalizePhone } from './lib/login'
import { parseReceiptText } from '../supabase/functions/verify-payment-receipt/core.ts'
import { bustCache, clearCache, readCache, swr, writeCache } from './lib/cache'
import { compressImage, extForMime, receiptFingerprintFromBase64 } from './lib/image'
import { fromDateDMY, mapRows, toCategory, toDateDMY, toDateTimeHuman, toOrder, toPlan, toProduct, toPromo, toStore, toZone } from './lib/mappers'
import type { Category, DemoOrder, Promo, Product, Store, Zone } from './data'

export type { Category, DemoOrder, Promo, Product, Store, Zone }

export const LIVE = isOnline()

/** Открыли страницу по ссылке из письма «сброс пароля». */
export const PASSWORD_RECOVERY = PASSWORD_RECOVERY_LINK
/** Текст ошибки, если ссылка из письма уже недействительна. */
export const AUTH_LINK_ERROR_TEXT = AUTH_LINK_ERROR

const PREFIX = 'bozortj-'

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
    /* переполнение — продолжаем */
  }
}

// ============ Демо-данные (как в data.ts, но без SEED_* export) ============
import { CATEGORIES, PLANS, SEED_ORDERS, SEED_PRODUCTS, SEED_PROMOS, SEED_STORES, SEED_ZONES } from './data'

export interface CartState {
  cart: Record<number, number>
  favs: number[]
}

// ============ Просмотр/загрузка данных ============
//
// ВАЖНО: строки из базы приходят в snake_case, а интерфейс работает в camelCase.
// Поэтому всё, что приходит из Supabase, проходит через src/lib/mappers.ts.
// И второе правило: в LIVE-режиме НЕТ подстановки демо-данных. Если база пуста —
// возвращаем пусто, и интерфейс честно показывает «пока нет данных».
// Демо-сид остаётся только для работы без Supabase (npm run dev без ключей).

/** Тарифы: `code → цена` — чтобы подставить магазину его `planPrice`. */
async function loadPlanPrices(): Promise<Map<string, number>> {
  const prices = new Map<string, number>()
  if (!(LIVE && supabase)) return prices
  const rows = await select<Record<string, unknown>>('subscription_plans', '*')
  for (const plan of mapRows(rows, toPlan)) prices.set(plan.code, plan.price)
  return prices
}

export async function loadCatalog(): Promise<{ categories: Category[]; zones: Zone[]; promos: Promo[] }> {
  if (LIVE && supabase) {
    // Гибрид: категории, районы и промокоды показываем из кэша, сервер проверяем в фоне.
    return swr('catalog', async () => {
      const [cat, zn, pm] = await Promise.all([
        select('categories', '*'),
        select('zones', '*'),
        select('promos', '*'),
      ])
      return {
        categories: mapRows(cat, toCategory).filter((c) => c.slug),
        zones: mapRows(zn, toZone).filter((z) => z.city),
        promos: mapRows(pm, toPromo).filter((p) => p.code),
      }
    }, 120_000)
  }
  return {
    categories: load('categories', CATEGORIES),
    zones: load('zones', SEED_ZONES),
    promos: load('promos', SEED_PROMOS),
  }
}

export async function loadStores(): Promise<Store[]> {
  if (LIVE && supabase) {
    return swr('stores', async () => {
      const [rows, prices] = await Promise.all([select('stores', '*'), loadPlanPrices()])
      return mapRows(rows, (row) => toStore(row, prices)).filter((store) => store.id > 0)
    }, 60_000)
  }
  return load('stores', SEED_STORES)
}

/** Только головные магазины (филиалы показываются внутри своего магазина). */
export async function loadMainStores(): Promise<Store[]> {
  const all = await loadStores()
  return all.filter((store) => !store.parentId)
}

/** Филиалы конкретного магазина. */
export async function loadBranches(storeId: number): Promise<Store[]> {
  const all = await loadStores()
  return all.filter((store) => store.parentId === storeId || store.id === storeId)
}

export async function loadProducts(filter = '', storeId = 0): Promise<Product[]> {
  const db = supabase
  if (LIVE && db) {
    return swr(`products:${filter || 'all'}:${storeId || 'all'}`, async () => {
      if (storeId) {
        const r = await rpc<unknown>('get_store_products', { p_store_id: storeId })
        const byStore = mapRows(r, toProduct)
        if (byStore.length) return byStore
      }
      const r = await rpc<unknown>('get_products', { p_category: filter, p_store: storeId })
      const fromRpc = mapRows(r, toProduct)
      if (fromRpc.length) return fromRpc
      // RPC может вернуть пусто и на «нет товаров», и на ошибку — уточняем запросом.
      let query = db.from('products').select('*').eq('active', true)
      if (storeId) query = query.eq('store_id', storeId)
      if (filter) query = query.eq('category', filter)
      const { data } = await query
      return mapRows(data, toProduct)
    }, 30_000)
  }
  const all = load<Product[]>('products', SEED_PRODUCTS)
  return all.filter((p) => (filter ? p.category === filter : true) && (!storeId || p.storeId === storeId))
}

/**
 * Товары своей сети для панели магазина: берём напрямую по каждому магазину,
 * без фильтра «магазин активен». Иначе после блокировки/разблокировки продавец
 * видел пустые «Товары» и «Склад», хотя у покупателя товары были.
 */
export async function loadOwnProducts(storeIds: number[]): Promise<Product[]> {
  const ids = storeIds.filter((id) => Number(id) > 0)
  if (!(LIVE && supabase) || !ids.length) return loadProducts()
  const lists = await Promise.all(
    ids.map(async (id) => {
      try {
        const r = await rpc<unknown>('get_store_products', { p_store_id: id })
        return mapRows(r, toProduct)
      } catch {
        return [] as Product[]
      }
    }),
  )
  const seen = new Set<number>()
  const merged: Product[] = []
  for (const list of lists) {
    for (const product of list) {
      if (seen.has(product.id)) continue
      seen.add(product.id)
      merged.push(product)
    }
  }
  return merged.sort((a, b) => b.id - a.id)
}

export async function loadStoreOrders(storeId: number): Promise<DemoOrder[]> {
  const db = supabase
  if (LIVE && db) {
    return swr(`orders:store:${storeId}`, async () => {
      const r = await rpc<unknown>('get_store_orders', { p_store_id: storeId })
      const fromRpc = mapRows(r, toOrder)
      if (fromRpc.length) return fromRpc
      const { data } = await db.from('orders').select('*').eq('store_id', storeId)
      return mapRows(data, toOrder)
    }, 0)
  }
  return load<DemoOrder[]>('orders', SEED_ORDERS).filter((o) => (o as any).store_id === storeId)
}

export async function loadAllOrders(): Promise<DemoOrder[]> {
  if (LIVE && supabase) {
    return swr('orders:all', async () => {
      const r = await rpc<unknown>('get_all_orders')
      const fromRpc = mapRows(r, toOrder)
      if (fromRpc.length) return fromRpc
      const rows = await select('orders', '*')
      return mapRows(rows, toOrder)
    }, 0)
  }
  return load<DemoOrder[]>('orders', SEED_ORDERS)
}

// ============ Заказы гостя: локальная копия в браузере ============
// Гость не входит в аккаунт, поэтому сервер не отдаёт ему его заказы
// (у гостевых заказов buyer_email = ''). Чтобы заказ не «пропадал» сразу
// после оформления, покупатель держит свою копию в браузере и показывает её
// в разделе «Мои заказы» вместе с заказами вошедшего покупателя.
// Чужие заказы так не видны: сервер для гостя пуст.

// Копии заказов в браузере. Версия в имени ключа: при смене версии старые копии
// (например, после полной очистки заказов на сервере) сами пропадают с экрана.
const LOCAL_ORDERS_KEY = 'my-orders-v2'

export function loadLocalOrders(): DemoOrder[] {
  const list = load<DemoOrder[]>(LOCAL_ORDERS_KEY, [])
  return Array.isArray(list) ? list.filter((o) => o && Number(o.id) > 0 && Number(o.number) > 0) : []
}

export function saveLocalOrder(order: DemoOrder): void {
  if (!order || !order.id) return
  const list = loadLocalOrders().filter((o) => o.id !== order.id)
  list.unshift(order)
  save(LOCAL_ORDERS_KEY, list.slice(0, 30))
}

export function patchLocalOrder(id: number, patch: Partial<DemoOrder>): void {
  const list = loadLocalOrders()
  if (!list.some((o) => o.id === id)) return
  save(LOCAL_ORDERS_KEY, list.map((o) => (o.id === id ? { ...o, ...patch } : o)))
}

export function removeLocalOrder(id: number): void {
  save(LOCAL_ORDERS_KEY, loadLocalOrders().filter((o) => o.id !== id))
}

/**
 * «Мои заказы» в программе покупателя.
 * Вошедший покупатель получает свои заказы с сервера (RLS пускает только
 * buyer_email = его почта), гость — свои локальные копии.
 */
export async function loadMyOrders(email: string): Promise<DemoOrder[]> {
  if (!(LIVE && supabase)) return load<DemoOrder[]>('orders', SEED_ORDERS)
  const local = loadLocalOrders()
  let who = (email || '').trim().toLowerCase()
  if (!who) {
    try {
      const { data } = await supabase.auth.getSession()
      who = (data.session?.user?.email || '').trim().toLowerCase()
    } catch {
      /* гость без входа */
    }
  }
  let remote: DemoOrder[] = []
  if (who) {
    const { data } = await supabase.from('orders').select('*').ilike('buyer_email', who)
    remote = mapRows(data, toOrder)
  }
  const byId = new Map<number, DemoOrder>()
  for (const o of local) byId.set(o.id, o)
  for (const o of remote) byId.set(o.id, o)
  return [...byId.values()].sort((a, b) => b.number - a.number)
}

export interface PaymentSubmission {
  id: number
  order_id: number
  receipt_hash: string
  amount_declared: number | null
  ocr_text: string
  status: 'pending' | 'approved' | 'rejected' | 'underpaid'
  review_note: string
  provider_code: string
  recipient_account: string | null
  status_confirmed: boolean
  expected_amount: number | null
  shortfall_amount: number
  overpaid_amount: number
  created_at: string
  order_number?: number
  order_total?: number
  store_name?: string
}

export async function loadAllPayments(): Promise<PaymentSubmission[]> {
  if (LIVE && supabase) {
    const r = await rpc<any[]>('get_all_payments')
    // В LIVE-режиме демо-чеков быть не может: пусто — значит пусто.
    return Array.isArray(r) ? (r as PaymentSubmission[]) : []
  }
  // демо: нет реальных чеков — показываем недоплату как условный чек
  const orders = load<DemoOrder[]>('orders', SEED_ORDERS)
  return orders.filter((o) => o.paymentStatus === 'underpaid').map((o, i) => ({
    id: i + 1,
    order_id: o.id,
    receipt_hash: 'demo-' + o.id,
    amount_declared: Math.round(o.total * 0.7),
    ocr_text: 'демо-чек',
    status: 'underpaid',
    review_note: '',
    provider_code: 'dcity',
    recipient_account: null,
    status_confirmed: true,
    expected_amount: o.total,
    shortfall_amount: Math.round(o.total * 0.3),
    overpaid_amount: 0,
    created_at: new Date().toISOString(),
    order_number: o.number,
    order_total: o.total,
    store_name: props_store_name(o.store_id),
  }))
}

function props_store_name(storeId: number): string {
  const s = load<Store[]>('stores', SEED_STORES).find((x) => x.id === storeId)
  return s?.name || '—'
}

// ============ Продавец: доступ и магазин ============

export async function getSellerAccess(storeId: number): Promise<{ allowed: boolean; store: Store | null }> {
  if (LIVE && supabase) {
    const r = await rpc<{ allowed: boolean; store: Store | null }>('get_seller_access', { p_store_id: storeId })
    if (r) return { allowed: !!r.allowed, store: r.store ? toStore(r.store as unknown as Record<string, unknown>) : null }
    // RPC не ответил (или магазина нет) — в LIVE не подставляем демо-магазин.
    return { allowed: false, store: null }
  }
  return { allowed: true, store: load('stores', SEED_STORES).find((s) => s.id === storeId) || null }
}

export interface LoginResult {
  ok: boolean
  error?: string
  role?: string
  storeId?: number | null
  /** Аккаунт создан, но сессию выдать не удалось — нужно войти вручную. */
  needsLogin?: boolean
}

/** Вход по логину — штатный Supabase Auth (как в SmartMaktab). */
async function signInByLogin(login: string, password: string): Promise<LoginResult> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error') }
  const email = loginToEmail(login)
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) return { ok: false, error: authErrorMessage(error.message) }
  return { ok: true }
}

export async function loginSeller(login: string, password: string): Promise<LoginResult> {
  if (LIVE && supabase) {
    const result = await signInByLogin(login, password)
    if (!result.ok) return result
    const profile = await getMyProfile()
    if (!profile) {
      await supabase.auth.signOut()
      return { ok: false, error: 'Профиль не найден. Напиши Парвизу — он проверит аккаунт.' }
    }
    if (profile.role === 'buyer' || profile.role === 'pending') {
      await supabase.auth.signOut()
      return { ok: false, error: 'Это аккаунт покупателя. В панель магазина входят продавцы.' }
    }
    return { ok: true, role: profile.role, storeId: profile.store_id }
  }
  return login.length > 0 ? { ok: true } : { ok: false, error: authErrorMessage('bad_password') }
}

export async function logoutSeller(): Promise<void> {
  if (LIVE && supabase) await supabase.auth.signOut()
  clearCache()
}

export async function getMyProfile(): Promise<{ email: string; login: string; role: string; store_id: number | null } | null> {
  if (LIVE && supabase) {
    const r = await rpc<{ profile: any; email: string }>('get_my_profile')
    if (r?.profile) {
      return {
        email: r.email || r.profile.email || '',
        login: displayLogin(r.profile.login || r.email || ''),
        role: r.profile.role,
        store_id: r.profile.store_id,
      }
    }
  }
  return null
}

// ============ Продавец: товары ============

export interface SaveProductResult {
  ok: boolean
  product: Product
  error?: string
}

export async function saveProduct(prod: Product, isNew: boolean): Promise<SaveProductResult> {
  if (LIVE && supabase) {
    const { data, error } = await rpcResult<Product>('upsert_product', {
      p_id: isNew ? 0 : prod.id,
      p_store_id: prod.storeId,
      p_name: prod.name, p_brand: prod.brand, p_sku: prod.sku, p_category: prod.category,
      p_price: prod.price, p_discount: prod.discount, p_discount_end: prod.discountEnd,
      p_stock: prod.stock, p_image: prod.image, p_images: prod.images,
      p_rating: prod.rating, p_reviews: prod.reviews, p_sales: prod.sales,
      p_description: prod.description, p_specs: prod.specs, p_active: prod.active,
      p_is_new: prod.is_new,
      // своя доставка товара: без этого поля сервер обнулял её при каждом сохранении
      p_delivery_price: Math.max(0, Number(prod.deliveryPrice) || 0),
      // себестоимость (оптом): для чистого прибыля в аналитике
      p_cost_price: Math.max(0, Number(prod.costPrice) || 0),
    })
    if (error) return { ok: false, product: prod, error: storeErrorMessage(error) }
    if (!data) return { ok: false, product: prod, error: 'Сервер не вернул товар — попробуй ещё раз.' }
    bustCache('products:')
    return { ok: true, product: data }
  }
  return { ok: true, product: prod }
}

export async function deleteProduct(id: number): Promise<void> {
  if (!(LIVE && supabase)) return
  // Фото товара удаляются вместе с ним (в базе и в Storage), чтобы не занимать место.
  let photos: string[] = []
  try {
    const { data } = await supabase.from('products').select('image,images').eq('id', id).maybeSingle()
    const row = (data ?? {}) as { image?: string; images?: unknown }
    photos = [...(Array.isArray(row.images) ? (row.images as string[]) : []), row.image || ''].filter(Boolean)
  } catch {
    photos = []
  }
  await rpc('delete_product', { p_id: id })
  bustCache('products:')
  if (photos.length) await deleteFilesByUrls(photos)
}

export async function toggleProduct(id: number, active: boolean): Promise<void> {
  if (LIVE && supabase) {
    await rpc('toggle_product', { p_id: id, p_active: active })
    bustCache('products:')
  }
}

export async function stockDelta(id: number, d: number): Promise<void> {
  if (LIVE && supabase) {
    await rpc('stock_delta', { p_id: id, p_delta: d })
    bustCache('products:')
  }
}

export async function updateOrderStatus(id: number, status: DemoOrder['status'] | '', paymentStatus?: DemoOrder['paymentStatus'], deliveryInfo?: Record<string, unknown>): Promise<void> {
  if (LIVE && supabase) {
    await rpc('update_order_status', { p_order_id: id, p_status: status || null, p_payment_status: paymentStatus ?? null, p_delivery_info: deliveryInfo })
    bustCache('orders:')
  }
}

export async function addPromo(promo: Omit<Promo, 'id' | 'used'>): Promise<void> {
  if (LIVE && supabase) {
    await rpc('admin_upsert_promo', { p_id: 0, p_code: promo.code, p_percent: promo.percent, p_description: promo.description, p_expires: promo.expires, p_active: promo.active })
    bustCache('catalog')
  }
}

export async function togglePromo(id: number): Promise<void> {
  if (LIVE && supabase) {
    const current = load<Promo[]>('promos', SEED_PROMOS).find((p) => p.id === id)
    await rpc('admin_toggle_promo', { p_id: id, p_active: !(current?.active ?? false) })
    bustCache('catalog')
  }
}

export async function deletePromo(id: number): Promise<void> {
  if (LIVE && supabase) {
    await rpc('admin_delete_promo', { p_id: id })
    bustCache('catalog')
  }
}

/** Сохранить город и его доставку. false — сервер отказал или пропала сеть. */
export async function saveZone(zone: Zone): Promise<boolean> {
  if (LIVE && supabase) {
    const r = await rpc('admin_upsert_zone', { p_id: zone.id, p_city: zone.city, p_cost: zone.cost, p_free_from: zone.freeFrom, p_days: zone.days })
    if (!r) return false
    bustCache('catalog')
  }
  return true
}

export async function addZone(zone: Omit<Zone, 'id'>): Promise<void> {
  if (LIVE && supabase) {
    await rpc('admin_upsert_zone', { p_id: 0, p_city: zone.city, p_cost: zone.cost, p_free_from: zone.freeFrom, p_days: zone.days })
    bustCache('catalog')
  }
}

export async function deleteZone(id: number): Promise<void> {
  if (LIVE && supabase) {
    await rpc('admin_delete_zone', { p_id: id })
    bustCache('catalog')
  }
}

// ============================================================
// Продавец: филиалы, склад, фото товаров
// ============================================================

export interface BranchInput {
  name: string
  login: string
  password: string
  phone?: string
  city?: string
  address?: string
  region?: string
  district?: string
  settlement?: string
  lat?: number | null
  lon?: number | null
  /** Только для супер-админа: к какому магазину цепляем филиал. */
  parentStoreId?: number | null
}

/** Моя сеть: головной магазин и его филиалы (головной видит все, филиал — себя и головной). */
export async function loadMyChain(): Promise<Store[]> {
  if (LIVE && supabase) {
    // Пустая сеть — не результат: до восстановления входа сервер отдаёт 0 строк
    // (auth.uid() ещё пустой). Поэтому пустое значение не кэшируем и не считаем
    // попаданием — иначе после обновления страницы панель показывала
    // «У аккаунта пока нет магазина», хотя магазин есть.
    const hit = readCache<Store[]>('chain')
    if (hit && hit.value.length && hit.age <= 30_000) return hit.value
    const r = await rpc<unknown>('get_my_chain')
    const chain = mapRows(r, (row) => toStore(row))
    if (chain.length) {
      if (!hit || hit.value.length !== chain.length || JSON.stringify(hit.value) !== JSON.stringify(chain)) {
        writeCache('chain', chain)
      }
    }
    return chain
  }
  return load<Store[]>('stores', SEED_STORES)
}

// ============ Магазин продавца: создание и настройки ============

/** Понятный текст ошибки магазина (RPC отдаёт коды, а не предложения). */
const STORE_ERROR_TEXT: Record<string, string> = {
  no_store: 'У аккаунта нет магазина — сначала создай магазин, потом филиал.',
  branch_failed: 'Филиал не создался. Проверь логин (он должен быть свободен) и попробуй ещё раз.',
  parent_store_required: 'Выбери магазин, к которому цепляем филиал.',
  store_name_required: 'Напиши название магазина — покупатель увидит его в каталоге.',
  store_name_too_short: 'Название магазина — минимум 2 символа.',
  not_authenticated: 'Сессия истекла. Войди заново.',
  profile_not_found: 'Профиль не найден. Войди заново.',
  store_not_found: 'Магазин не найден. Обнови страницу.',
  not_allowed: 'Нет прав на изменение этого магазина.',
  network_error: 'Нет связи с сервером. Проверь интернет.',
}

export function storeErrorMessage(code: string | undefined | null): string {
  const value = String(code ?? '').trim()
  if (!value) return 'Не получилось. Попробуй ещё раз.'
  return STORE_ERROR_TEXT[value.toLowerCase()] || authErrorMessage(value)
}

/** Название и тариф, выбранные при регистрации, — чтобы магазин появился сам. */
const PENDING_STORE_KEY = 'bozortj.pending_store'

export interface PendingStore {
  name: string
  city: string
  plan: string
}

export function rememberPendingStore(input: PendingStore) {
  try {
    localStorage.setItem(PENDING_STORE_KEY, JSON.stringify(input))
  } catch { /* приватный режим — не страшно */ }
}

export function readPendingStore(): PendingStore | null {
  try {
    const raw = localStorage.getItem(PENDING_STORE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingStore>
    if (!parsed || !parsed.name) return null
    return { name: String(parsed.name), city: String(parsed.city || 'Душанбе'), plan: String(parsed.plan || 'trial') }
  } catch {
    return null
  }
}

export function clearPendingStore() {
  try {
    localStorage.removeItem(PENDING_STORE_KEY)
  } catch { /* ничего */ }
}

export interface MyStoreResult {
  ok: boolean
  error?: string
  storeId?: number
  created?: boolean
  planCode?: string
  access?: string
  paidUntil?: string
}

/**
 * Гарантирует, что у вошедшего продавца есть магазин.
 * Если магазина нет — создаёт его с названием, которое продавец ввёл при
 * регистрации, и с выбранным тарифом (пробный — 14 дней).
 */
export async function ensureMyStore(name: string, city: string, plan = 'trial'): Promise<MyStoreResult> {
  if (LIVE && supabase) {
    const { data, error } = await rpcResult<Record<string, unknown>>('seller_ensure_store', {
      p_name: name,
      p_city: city,
      p_plan_code: plan,
    })
    if (error) return { ok: false, error: storeErrorMessage(error) }
    if (!data || data.ok !== true) return { ok: false, error: storeErrorMessage(String(data?.error || '')) }
    return {
      ok: true,
      storeId: Number(data.store_id) || undefined,
      created: Boolean(data.created),
      planCode: String(data.plan_code || plan),
      access: String(data.access_status || ''),
      paidUntil: data.paid_until ? toDateDMY(data.paid_until) : '',
    }
  }
  // демо-режим: магазин уже есть в localStorage
  const demo = load<Store[]>('stores', SEED_STORES)
  return { ok: true, storeId: demo[0]?.id || 1, created: false, planCode: plan }
}

/** Сохранить настройки магазина: название, телефон, адрес, время работы. */
export async function saveStoreSettings(
  storeId: number,
  input: { name: string; phone: string; address: string; hours: string },
): Promise<MyStoreResult> {
  if (LIVE && supabase) {
    const { data, error } = await rpcResult<Record<string, unknown>>('seller_update_store', {
      p_store_id: storeId,
      p_name: input.name,
      p_phone: input.phone,
      p_address: input.address,
      p_hours: input.hours,
    })
    if (error) return { ok: false, error: storeErrorMessage(error) }
    if (!data || data.ok !== true) return { ok: false, error: storeErrorMessage(String(data?.error || '')) }
    bustCache('stores', 'chain')
    return { ok: true, storeId: Number(data.store_id) || storeId }
  }
  const all = load<Store[]>('stores', SEED_STORES)
  const next = all.map((s) => (s.id === storeId ? { ...s, name: input.name, phone: input.phone, address: input.address, workHours: input.hours } : s))
  save('stores', next)
  return { ok: true, storeId }
}

/**
 * Реквизиты магазина для покупателей: куда переводить деньги за заказ.
 * Заполняет продавец в настройках, видит покупатель на экране оплаты.
 */
export interface StorePaymentDetails {
  storeId: number
  name: string
  city: string
  address: string
  phone: string
  bank: string
  card: string
  holder: string
  payPhone: string
  note: string
  /** Принимает оплату при получении. */
  payCash: boolean
  /** Принимает онлайн-перевод. */
  payOnline: boolean
}

const DEMO_STORE_PAYMENT: Record<number, StorePaymentDetails> = {}

export async function loadStorePayment(storeId: number): Promise<StorePaymentDetails | null> {
  if (!storeId) return null
  if (LIVE && supabase) {
    const r = await rpc<Record<string, unknown>>('get_store_payment', { p_store_id: storeId })
    if (!r) return null
    return {
      storeId: Number(r.store_id ?? storeId),
      name: String(r.name ?? ''),
      city: String(r.city ?? ''),
      address: String(r.address ?? ''),
      phone: String(r.phone ?? ''),
      bank: String(r.bank ?? ''),
      card: String(r.card ?? ''),
      holder: String(r.holder ?? ''),
      payPhone: String(r.pay_phone ?? ''),
      note: String(r.note ?? ''),
      payCash: r.pay_cash !== false,
      payOnline: r.pay_online !== false,
    }
  }
  return DEMO_STORE_PAYMENT[storeId] || null
}

/** «Принимаю оплату при получении» и «принимаю онлайн-перевод». */
export async function saveStorePaymentMethods(
  storeId: number,
  cash: boolean,
  online: boolean,
): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const res = await rpcResult<{ ok?: boolean; error?: string }>('seller_save_payment_methods', {
    p_store_id: storeId,
    p_cash: cash,
    p_online: online,
  })
  if (res.data?.ok) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  if (res.data?.error === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }

  // Запасной путь, если функция ещё не видна API: пишем в свою строку магазина.
  const { error } = await supabase
    .from('stores')
    .update({ pay_cash: cash, pay_online: online })
    .eq('id', storeId)
  if (!error) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  if (/row-level|permission|policy/i.test(error.message || '')) return { ok: false, error: FORBIDDEN_HINT }
  return { ok: false, error: `Не удалось сохранить способы оплаты: ${error.message || 'проверьте интернет'}` }
}

/** Продавец принял заказ. Доставщик (если выбран) уходит снимком в заказ. */
export async function sellerAcceptOrder(orderId: number, courier?: CourierSnapshot): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const courierJson = courier ? JSON.stringify(courierJsonFields(courier)) : null
  let r = await orderAction('seller_accept_order', { p_order_id: orderId, p_courier: courierJson })
  // Запасной путь: старая функция без параметра доставщика — принимаем без него.
  if (!r.ok && courier && /function|schema|PGRST|Could not find/i.test(r.code || '')) {
    r = await orderAction('seller_accept_order', { p_order_id: orderId })
  }
  return r
}

/** Продавец начал сборку заказа (шкала как у покупателя: Новый → Принят → Сборка → Доставка → Готово). */
export async function sellerStartAssembly(orderId: number, courier?: CourierSnapshot): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const courierJson = courier ? JSON.stringify(courierJsonFields(courier)) : null
  let r = await orderAction('seller_start_assembly', { p_order_id: orderId, p_courier: courierJson })
  if (!r.ok && /function|schema|PGRST|Could not find/i.test(r.code || '')) {
    r = await orderAction('seller_start_assembly', { p_order_id: orderId })
  }
  return r
}

/** Заказ ушёл в доставку: через сколько минут прибудет. Доставщик — снимком. */
export async function sellerStartDelivery(orderId: number, minutes: number, courier?: CourierSnapshot): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const courierJson = courier ? JSON.stringify(courierJsonFields(courier)) : null
  let r = await orderAction('seller_start_delivery', { p_order_id: orderId, p_minutes: minutes, p_courier: courierJson })
  if (!r.ok && courier && /function|schema|PGRST|Could not find/i.test(r.code || '')) {
    r = await orderAction('seller_start_delivery', { p_order_id: orderId, p_minutes: minutes })
  }
  return r
}

/** Сменить доставщика на принятом/собираемом/доставляемом заказе. Цена не меняется. */
export async function sellerSetOrderCourier(orderId: number, courier: CourierSnapshot): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const res = await rpcResult<{ ok?: boolean; error?: string }>('seller_set_order_courier', {
    p_order_id: orderId,
    p_courier: JSON.stringify(courierJsonFields(courier)),
  })
  if (res.data?.ok) {
    bustCache('orders:')
    return { ok: true }
  }
  const code = res.data?.error || ''
  if (code === 'wrong_status') return { ok: false, error: 'Заказ уже завершён — доставщика сменить нельзя.' }
  if (code === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }
  // Запасной путь: пишем прямо в delivery_info заказа.
  try {
    await updateOrderStatus(orderId, '', undefined, { courier: courierJsonFields(courier) })
    return { ok: true }
  } catch {
    return { ok: false, error: 'Не удалось сохранить доставщика.' }
  }
}

/** Продавец отменил заказ — он удаляется из базы. */
export async function sellerCancelOrder(orderId: number): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  return orderAction('seller_cancel_order', { p_order_id: orderId })
}

// ============================================================
// Доставщики и соцсети магазина (чат через WhatsApp/Facebook/Instagram)
// ============================================================

export type MessengerKind = 'whatsapp' | 'facebook' | 'instagram'
export type CourierMethod = 'foot' | 'bike' | 'car' | 'taxi'

export interface Courier {
  id: number
  storeId: number
  name: string
  phone: string
  messenger: MessengerKind
  messengerId: string
  method: CourierMethod
  car: string
  price: number
  isDefault: boolean
  active: boolean
}

export interface CourierSnapshot {
  id: number
  name: string
  phone: string
  messenger: MessengerKind
  messengerId: string
  method: CourierMethod
  car: string
  price: number
}

export function courierSnapshot(c: Courier): CourierSnapshot {
  return {
    id: c.id, name: c.name, phone: c.phone, messenger: c.messenger,
    messengerId: c.messengerId, method: c.method, car: c.car, price: c.price,
  }
}

/** Снимок доставщика для delivery_info заказа — переживает удаление доставщика. */
function courierJsonFields(c: CourierSnapshot): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    messenger: c.messenger,
    messenger_id: c.messengerId,
    method: c.method,
    car: c.car,
    price: c.price,
  }
}

/** Ссылка на чат: WhatsApp по номеру, Facebook/Instagram по нику или ссылке. */
export function messengerUrl(kind: MessengerKind | string, id: string, phone = ''): string {
  const raw = String(id || '').trim()
  const digits = raw.replace(/\D/g, '')
  if (kind === 'whatsapp') {
    const num = digits.length === 9 ? '992' + digits : digits
    const target = num || String(phone || '').replace(/\D/g, '')
    return target ? `https://wa.me/${target}` : ''
  }
  if (kind === 'facebook') {
    if (/^https?:\/\//i.test(raw)) return raw
    const nick = raw.replace(/^@/, '').replace(/^https?:\/\/(www\.)?facebook\.com\//i, '').replace(/\/.*$/, '')
    return nick ? `https://facebook.com/${nick}` : ''
  }
  if (kind === 'instagram') {
    if (/^https?:\/\//i.test(raw)) return raw
    const nick = raw.replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '')
    return nick ? `https://instagram.com/${nick}` : ''
  }
  return ''
}

export const MESSENGER_LABELS: Record<MessengerKind, string> = {
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  instagram: 'Instagram',
}

export const COURIER_METHOD_LABELS: Record<CourierMethod, string> = {
  foot: 'Пешком',
  bike: 'Велосипед',
  car: 'Машина',
  taxi: 'Такси',
}

const DEMO_COURIERS: Courier[] = []

function toCourier(row: Record<string, unknown>): Courier {
  return {
    id: Number(row.id || 0),
    storeId: Number(row.store_id ?? row.storeId ?? 0),
    name: String(row.name ?? ''),
    phone: String(row.phone ?? ''),
    messenger: (String(row.messenger || 'whatsapp') as MessengerKind),
    messengerId: String(row.messenger_id ?? row.messengerId ?? ''),
    method: (String(row.method || 'car') as CourierMethod),
    car: String(row.car ?? ''),
    price: Number(row.price ?? 0),
    isDefault: row.is_default === true || row.isDefault === true,
    active: row.active !== false,
  }
}

/** Доставщики магазина (продавец своей сети). */
export async function loadCouriers(storeId: number): Promise<Courier[]> {
  if (!(LIVE && supabase) || !storeId) return DEMO_COURIERS.filter((c) => c.storeId === storeId)
  const r = await rpc<unknown>('get_couriers', { p_store_id: storeId })
  return mapRows(r, toCourier)
}

/** Создать или изменить доставщика. */
export async function saveCourier(input: Omit<Courier, 'id'> & { id?: number }): Promise<{ ok: boolean; error?: string; id?: number }> {
  if (!(LIVE && supabase)) return { ok: true }
  const res = await rpcResult<{ ok?: boolean; error?: string; id?: number }>('upsert_courier', {
    p_id: input.id || 0,
    p_store_id: input.storeId,
    p_name: input.name,
    p_phone: input.phone,
    p_messenger: input.messenger,
    p_messenger_id: input.messengerId,
    p_method: input.method,
    p_car: input.car,
    p_price: input.price,
    p_is_default: input.isDefault,
    p_active: input.active,
  })
  if (res.data?.ok) return { ok: true, id: res.data.id }
  return { ok: false, error: res.data?.error === 'forbidden' ? FORBIDDEN_HINT : 'Не удалось сохранить доставщика.' }
}

/** Удалить доставщика (мягко). */
export async function deleteCourier(id: number): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const res = await rpcResult<{ ok?: boolean; error?: string }>('delete_courier', { p_id: id })
  if (res.data?.ok) return { ok: true }
  return { ok: false, error: 'Не удалось удалить доставщика.' }
}

/** Соцсети магазина для чата из карточки товара. */
export async function saveStoreSocials(
  storeId: number,
  data: { whatsapp: string; facebook: string; instagram: string },
): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const res = await rpcResult<{ ok?: boolean; error?: string }>('seller_save_socials', {
    p_store_id: storeId,
    p_whatsapp: data.whatsapp,
    p_facebook: data.facebook,
    p_instagram: data.instagram,
  })
  if (res.data?.ok) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  return { ok: false, error: res.data?.error === 'forbidden' ? FORBIDDEN_HINT : 'Не удалось сохранить соцсети.' }
}

/** Покупатель: «заказ получен» или «отменить заказ» (пока продавец не принял). */
export async function buyerOrderAction(
  orderId: number,
  action: 'received' | 'cancel' | 'delete',
  email = '',
  code = '',
): Promise<{ ok: boolean; error?: string }> {
  // Гостю (без входа) заказ не отдаётся сервером — работаем с локальной копией.
  if (!(LIVE && supabase)) {
    if (action === 'delete') removeLocalOrder(orderId)
    else patchLocalOrder(orderId, action === 'cancel' ? { status: 'cancelled' } : { status: 'delivered' })
    return { ok: true }
  }
  const r = await orderAction('buyer_order_action', { p_order_id: orderId, p_action: action, p_email: email, p_code: code })
  if (r.ok) {
    if (action === 'delete') removeLocalOrder(orderId)
    else patchLocalOrder(orderId, action === 'cancel' ? { status: 'cancelled' } : { status: 'delivered' })
  }
  return r
}

/**
 * Статус заказа гостя — только по номеру И коду оплаты: чужой номер без кода
 * ничего не показывает. Кнопка «Обновить» у заказа вызывает это самим гостем.
 */
export async function getGuestOrder(
  number: number,
  code: string,
): Promise<{ ok: boolean; status?: string; paymentStatus?: string; error?: string }> {
  if (!(LIVE && supabase)) return { ok: false, error: 'offline' }
  const r = await rpc<{ ok?: boolean; status?: string; payment_status?: string; error?: string }>('get_guest_order', {
    p_number: number,
    p_code: code || '',
  })
  if (!r || !r.ok) return { ok: false, error: r?.error || 'not_found' }
  return { ok: true, status: r.status, paymentStatus: r.payment_status }
}

/**
 * Гостевые заказы сервер списком не отдаёт (нет входа) — статус меняется на
 * сервере, а копия лежит в браузере. Раз в N секунд спрашиваем статус по
 * номеру и коду оплаты и подтягиваем его в локальную копию, иначе покупатель
 * видит «ждём продавца», даже когда продавец уже подтвердил оплату и отправил
 * заказ. Возвращает тот же список с обновлёнными полями.
 */
export async function refreshGuestOrders(list: DemoOrder[]): Promise<DemoOrder[]> {
  if (!(LIVE && supabase)) return list
  let touched = false
  const out = list.map((o) => ({ ...o }))
  for (const o of out) {
    // Вошедшему покупателю заказы отдаёт сервер — гостевой опрос не нужен.
    if (o.email || !o.paymentCode || !o.number) continue
    const done = o.status === 'delivered' || o.status === 'cancelled'
    const waiting = o.paymentStatus === 'pending' || o.paymentStatus === 'underpaid'
    if (done && !waiting) continue
    let r: { ok: boolean; status?: string; paymentStatus?: string }
    try {
      r = await getGuestOrder(o.number, o.paymentCode)
    } catch {
      continue
    }
    if (!r.ok) continue
    const patch: Partial<DemoOrder> = {}
    if (r.status && r.status !== o.status) {
      o.status = r.status as DemoOrder['status']
      patch.status = o.status
    }
    if (r.paymentStatus && r.paymentStatus !== o.paymentStatus) {
      o.paymentStatus = r.paymentStatus as DemoOrder['paymentStatus']
      patch.paymentStatus = o.paymentStatus
    }
    if (Object.keys(patch).length) {
      patchLocalOrder(o.id, patch)
      touched = true
    }
  }
  // Если ничего не поменялось — отдаём исходный список без лишних перерисовок.
  return touched ? out : list
}

async function orderAction(name: string, params: Record<string, unknown>): Promise<{ ok: boolean; error?: string; code?: string }> {
  const res = await rpcResult<{ ok?: boolean; error?: string }>(name, params)
  if (res.data?.ok) {
    bustCache('orders:')
    return { ok: true }
  }
  const code = res.data?.error || res.error || ''
  const hints: Record<string, string> = {
    forbidden: FORBIDDEN_HINT,
    order_not_found: 'Заказ не найден — возможно, его уже удалили.',
    already_accepted: 'Продавец уже принял заказ — отменить его больше нельзя, позвоните в магазин.',
    order_cancelled: 'Заказ уже отменён.',
    not_your_order: 'Это заказ другого покупателя.',
    already_delivered: 'Заказ уже завершён — успешная продажа не отменяется.',
    cancel_first: 'Сначала отмените заказ, потом можно удалить его из списка.',
  }
  return { ok: false, error: hints[code] || 'Не получилось. Проверьте интернет и попробуйте ещё раз.', code }
}

export async function saveStorePaymentDetails(input: {
  storeId: number
  bank?: string
  card?: string
  holder?: string
  phone?: string
  note?: string
}): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) {
    DEMO_STORE_PAYMENT[input.storeId] = {
      storeId: input.storeId, name: 'Магазин', city: '', address: '', phone: '',
      bank: input.bank || '', card: input.card || '', holder: input.holder || '',
      payPhone: input.phone || '', note: input.note || '', payCash: true, payOnline: true,
    }
    return { ok: true }
  }
  // Номер карты и кошелёк храним только цифрами: «+992 20 680 06 00» → «206800600».
  const card = normalizeCard(input.card || '')
  const wallet = normalizeWallet(input.phone || '')
  const res = await rpcResult<{ ok?: boolean; error?: string }>('seller_save_payment_details', {
    p_store_id: input.storeId,
    p_bank: (input.bank || '').trim(),
    p_card: card,
    p_holder: (input.holder || '').trim(),
    p_phone: wallet,
    p_note: (input.note || '').trim(),
  })
  if (res.data?.ok) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  if (res.data?.error === 'empty_requisites') return { ok: false, error: 'Укажите номер карты или номер кошелька — иначе покупателю некуда платить.' }
  if (res.data?.error === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }
  if (res.data?.error === 'no_store') return { ok: false, error: 'Сначала создайте магазин — реквизиты привязаны к нему.' }

  // Запасной путь: пишем в свою строку stores напрямую (если RPC ещё не виден API).
  if (!(input.card || '').trim() && !(input.phone || '').trim()) {
    return { ok: false, error: 'Укажите номер карты или номер кошелька — иначе покупателю некуда платить.' }
  }
  const { error } = await supabase
    .from('stores')
    .update({
      pay_bank: (input.bank || '').trim(),
      pay_card: card,
      pay_holder: (input.holder || '').trim(),
      pay_phone: wallet,
      pay_note: (input.note || '').trim(),
    })
    .eq('id', input.storeId)
  if (!error) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  const msg = error.message || res.error || ''
  if (/forbidden|row-level|permission|policy/i.test(msg)) return { ok: false, error: FORBIDDEN_HINT }
  return { ok: false, error: `Не удалось сохранить реквизиты: ${msg || 'проверьте интернет'}` }
}

/** Филиалы головного магазина (без самого головного). */
export async function loadBranchesOf(storeId: number): Promise<Store[]> {
  const chain = await loadMyChain()
  return chain.filter((s) => s.parentId === storeId)
}

/**
 * Создать филиал: аккаунт (логин + пароль) и магазин-филиал делает
 * Edge Function «branch-user» сервисным ключом.
 */
export async function createBranch(input: BranchInput): Promise<{ ok: boolean; error?: string; storeId?: number; login?: string }> {
  const parsed = normalizeLogin(input.login)
  if (!parsed.valid) return { ok: false, error: authErrorMessage(parsed.error || 'invalid_login') }
  if (input.name.trim().length < 2) return { ok: false, error: storeErrorMessage('store_name_required') }
  if (input.password.length < 6) return { ok: false, error: authErrorMessage('password_too_short') }

  if (!(LIVE && supabase)) {
    return { ok: false, error: 'Филиалы создаются только в онлайн-режиме.' }
  }

  let data: { ok?: boolean; error?: string; store_id?: number; login?: string } | null = null
  let failure: unknown = null
  try {
    const response = await supabase.functions.invoke('branch-user', {
      body: {
        name: input.name.trim(),
        login: parsed.handle,
        password: input.password,
        phone: input.phone?.trim() || '',
        city: input.city?.trim() || '',
        address: input.address?.trim() || '',
        region: input.region?.trim() || '',
        district: input.district?.trim() || '',
        settlement: input.settlement?.trim() || '',
        lat: input.lat ?? null,
        lon: input.lon ?? null,
        parent_store_id: input.parentStoreId ?? null,
      },
    })
    data = response.data
    failure = response.error
  } catch (error) {
    failure = error
  }
  if (failure && !data) return { ok: false, error: await functionErrorCode(failure) }
  if (!data || data.ok !== true) return { ok: false, error: storeErrorMessage(data?.error || 'branch_failed') }
  return { ok: true, storeId: data.store_id, login: data.login || parsed.handle }
}

/** Остаток товара в конкретном филиале (обязательный склад). */
export async function setBranchStock(productId: number, storeId: number, stock: number, reason = 'правка остатка'): Promise<{ ok: boolean; total?: number; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true, total: Math.max(0, stock) }
  const r = await rpc<{ ok?: boolean; total?: number; error?: string }>('set_branch_stock', {
    p_product_id: productId,
    p_store_id: storeId,
    p_stock: Math.max(0, Math.round(stock)),
    p_reason: reason,
  })
  if (r?.ok) {
    bustCache('products:')
    return { ok: true, total: r.total }
  }
  return { ok: false, error: authErrorMessage(r?.error || 'stock_failed') }
}

export async function stockDeltaBranch(productId: number, storeId: number, delta: number, reason = 'движение склада'): Promise<{ ok: boolean; total?: number; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; total?: number; error?: string }>('stock_delta_branch', {
    p_product_id: productId,
    p_store_id: storeId,
    p_delta: Math.round(delta),
    p_reason: reason,
  })
  if (r?.ok) {
    bustCache('products:')
    return { ok: true, total: r.total }
  }
  return { ok: false, error: authErrorMessage(r?.error || 'stock_failed') }
}

/** Матрица остатков моей сети: { productId: { storeId: stock } }. */
export async function loadChainStock(): Promise<Record<number, Record<number, number>>> {
  const map: Record<number, Record<number, number>> = {}
  if (!(LIVE && supabase)) return map
  const rows = await rpc<{ product_id?: number; store_id?: number; stock?: number }[]>('get_chain_stock')
  for (const row of rows ?? []) {
    const productId = Number(row?.product_id)
    const storeId = Number(row?.store_id)
    if (!productId || !storeId) continue
    map[productId] = map[productId] || {}
    map[productId][storeId] = Number(row?.stock ?? 0)
  }
  return map
}

export interface StockMove {
  productId: number
  storeId: number
  delta: number
  stockAfter: number
  reason: string
  date: string
}

/** История движений склада моей сети (последние изменения). */
export async function loadStockMoves(limit = 40): Promise<StockMove[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('get_chain_stock_moves', { p_limit: limit })
  return mapRows(rows, (row) => {
    const r = row as Record<string, unknown>
    return {
      productId: Number(r.product_id ?? 0),
      storeId: Number(r.store_id ?? 0),
      delta: Number(r.delta ?? 0),
      stockAfter: Number(r.stock_after ?? 0),
      reason: String(r.reason ?? ''),
      date: toDateTimeHuman(r.created_at as string),
    }
  })
}

// ============ Этап 4: филиалы на стороне покупателя ============

/** Филиал с остатком товара и расстоянием — для блока «📍 Есть в филиалах». */
export interface BranchOption {
  storeId: number
  name: string
  address: string
  phone: string
  stock: number
  /** Километры от адреса покупателя; null — координаты филиала не указаны. */
  distanceKm: number | null
  /** Это головной магазин («главный филиал»), а не филиал. */
  isHead: boolean
}

/**
 * Где есть товар: `nearest_branches()`. Головной магазин виден всегда,
 * филиал — только если продавец включил «показывать филиалы покупателям»
 * и «принимать заказы из филиала».
 */
export async function loadProductBranches(
  productId: number,
  lat: number | null,
  lon: number | null,
): Promise<BranchOption[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<Record<string, unknown>[]>('nearest_branches', {
    p_product_id: productId,
    p_lat: lat,
    p_lon: lon,
    p_limit: 8,
  })
  return mapRows(rows, (row) => ({
    storeId: Number(row.store_id ?? 0),
    name: String(row.store_name ?? ''),
    address: String(row.address ?? ''),
    phone: String(row.phone ?? ''),
    stock: Number(row.stock ?? 0),
    distanceKm: row.distance_km === null || row.distance_km === undefined ? null : Number(row.distance_km),
    isHead: false,
  })).filter((b) => b.storeId > 0)
}

/** Остаток товаров по магазинам: { productId: { storeId: stock } } — для покупателя. */
export async function loadPublicStock(storeIds?: number[]): Promise<Record<number, Record<number, number>>> {
  const map: Record<number, Record<number, number>> = {}
  if (!(LIVE && supabase)) return map
  let query = supabase.from('product_stock').select('product_id, store_id, stock')
  if (storeIds && storeIds.length) query = query.in('store_id', storeIds)
  const { data, error } = await query
  if (error) {
    console.warn('select error', 'product_stock', error)
    return map
  }
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const productId = Number(row.product_id)
    const storeId = Number(row.store_id)
    if (!productId || !storeId) continue
    map[productId] = map[productId] || {}
    map[productId][storeId] = Number(row.stock ?? 0)
  }
  return map
}

/** Заказы всей моей сети: головной магазин видит и свои, и заказы филиалов. */
export async function loadChainOrders(storeId: number): Promise<DemoOrder[]> {
  if (LIVE && supabase) {
    return swr(`orders:chain:${storeId}`, async () => {
      const r = await rpc<unknown>('get_chain_orders', { p_store_id: storeId })
      return mapRows(r, toOrder)
    }, 0)
  }
  return load<DemoOrder[]>('orders', SEED_ORDERS)
}

/** «Показывать филиалы покупателям» и «принимать заказы из филиала». */
export async function setStoreFlags(storeId: number, flags: { showBranches?: boolean; acceptBranchOrders?: boolean }): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string }>('seller_set_store_flags', {
    p_store_id: storeId,
    p_show_branches: flags.showBranches ?? null,
    p_accept_branch_orders: flags.acceptBranchOrders ?? null,
  })
  if (r?.ok) return { ok: true }
  return { ok: false, error: authErrorMessage(r?.error || 'flags_failed') }
}

/**
 * Фото товара → Supabase Storage (бакет product-images, папка = id магазина).
 * Возвращает публичную ссылку. В демо-режиме отдаём data-URL.
 */
export async function uploadProductPhoto(storeId: number, file: File | Blob, fileName = 'photo.jpg'): Promise<{ ok: boolean; url?: string; error?: string; bytes?: number }> {
  if (!(LIVE && supabase)) {
    return { ok: false, error: 'Фото загружаются только в онлайн-режиме.' }
  }
  try {
    // Место в Storage ограничено (1 ГБ на бесплатном Supabase): фото товара
    // жмём до ~1280 px и ~120 КБ. Формат — AVIF → WebP → JPEG (что меньше вышло).
    const blob = await compressImage(file, { maxSide: 1280, maxBytes: 120 * 1024, quality: 0.8 })
    const contentType = blob.type || 'image/jpeg'
    const ext = extForMime(contentType)
    const safe = (fileName || 'photo').toLowerCase().replace(/[^a-z0-9.-]/g, '-').replace(/\.(jpe?g|png|webp|avif|heic|heif)$/, '').slice(-28) || 'photo'
    const path = `${storeId}/${Date.now()}-${safe}.${ext}`
    const { error } = await supabase.storage.from('product-images').upload(path, blob, {
      cacheControl: '31536000',
      upsert: false,
      contentType,
    })
    if (error) return { ok: false, error: error.message }
    const { data } = supabase.storage.from('product-images').getPublicUrl(path)
    return { ok: true, url: data.publicUrl, bytes: blob.size }
  } catch (error) {
    return { ok: false, error: (error as Error)?.message || 'Не удалось загрузить фото.' }
  }
}

/**
 * Фото чека об оплате тарифа → бакет payment-receipts.
 * Сжимаем сильнее (это документ, а не витрина), чтобы не занимать место.
 */
/**
 * Фото чека показываем по временной ссылке (на час): её нельзя переслать или
 * открыть позже. В базу по-прежнему пишется постоянная ссылка, а временную
 * получаем перед показом. Не получилось (например, гость) — возвращаем как было.
 */
export async function signedReceiptUrl(url: string): Promise<string> {
  if (!url || !(LIVE && supabase)) return url
  const m = /\/storage\/v1\/object\/(?:public|sign)\/payment-receipts\/(.+)$/.exec(url)
  if (!m) return url
  try {
    const { data } = await supabase.storage.from('payment-receipts').createSignedUrl(m[1], 3600)
    return data?.signedUrl || url
  } catch {
    return url
  }
}

export async function uploadReceiptPhoto(storeId: number, file: File | Blob, fileName = 'receipt.jpg'): Promise<{ ok: boolean; url?: string; previewUrl?: string; error?: string; bytes?: number }> {
  if (!(LIVE && supabase)) {
    return { ok: false, error: 'Чек можно приложить только в онлайн-режиме.' }
  }
  try {
    // JPEG, а не webp: OCR.space webp не читает — из-за этого чек уходил продавцу «на проверку»
    // без номера операции. JPEG читается и по ссылке, и по base64 из браузера.
    const blob = await compressImage(file, { maxSide: 1400, maxBytes: 220 * 1024, quality: 0.8, preferWebp: false, preferAvif: false })
    const contentType = blob.type || 'image/jpeg'
    const ext = extForMime(contentType)
    const safe = (fileName || 'receipt').toLowerCase().replace(/[^a-z0-9.-]/g, '-').replace(/\.(jpe?g|png|webp|avif|heic|heif)$/, '').slice(-28) || 'receipt'
    const path = `${storeId || 0}/${Date.now()}-${safe}.${ext}`
    const { error } = await supabase.storage.from('payment-receipts').upload(path, blob, {
      cacheControl: '31536000',
      upsert: false,
      contentType,
    })
    if (error) return { ok: false, error: error.message }
    const { data } = supabase.storage.from('payment-receipts').getPublicUrl(path)
    const previewUrl = await signedReceiptUrl(data.publicUrl)
    return { ok: true, url: data.publicUrl, previewUrl, bytes: blob.size }
  } catch (error) {
    return { ok: false, error: (error as Error)?.message || 'Не удалось загрузить чек.' }
  }
}

/** Удаляет файлы из Storage по публичным ссылкам (свои: магазин владельца или Парвиз). */
export async function deleteFilesByUrls(urls: string[]): Promise<number> {
  const list = (urls || []).filter((u) => typeof u === 'string' && u.includes('/storage/v1/object/'))
  if (!(LIVE && supabase) || list.length === 0) return 0
  const res = await rpc<number>('delete_files_by_urls', { p_urls: list })
  return Number(res ?? 0)
}

/**
 * Кто я с точки зрения сервера: роль, магазин, владелец платформы.
 * Нужно, чтобы панель Парвиза не показывала «forbidden» без объяснения.
 */
export async function whoAmI(): Promise<{ role: string; storeId: number | null; email: string; isOwner: boolean } | null> {
  if (!(LIVE && supabase)) return { role: 'super_admin', storeId: null, email: 'demo@bozortj.tj', isOwner: true }
  const r = await rpc<{ role?: string; store_id?: number | null; email?: string; is_owner?: boolean }>('whoami')
  if (!r) return null
  return {
    role: String(r.role ?? ''),
    storeId: r.store_id ?? null,
    email: String(r.email ?? ''),
    isOwner: Boolean(r.is_owner),
  }
}

/**
 * Вызов admin_* функции. Если сервер ответил «forbidden», один раз обновляем
 * сессию и повторяем: чаще всего дело в протухшем токене, а не в правах.
 */
export async function adminRpc<T extends { ok?: boolean; error?: string }>(
  name: string,
  params: Record<string, unknown>,
): Promise<T | null> {
  const isForbidden = (res: T | null) => Boolean(res) && (res as { error?: string }).error === 'forbidden'
  let res = await rpc<T>(name, params)
  if (!isForbidden(res)) return res
  if (LIVE && supabase) {
    try {
      await supabase.auth.refreshSession()
    } catch {
      /* пробуем ещё раз как есть */
    }
    res = await rpc<T>(name, params)
  }
  return res
}

export { waitForSession, hasSession }

/**
 * «Обновить» в панелях: сбрасываем кэш (память + localStorage) и просим экран перечитать
 * данные — без перезагрузки страницы.
 */
export async function forceRefresh(): Promise<void> {
  clearCache()
  try { window.dispatchEvent(new Event('bozortj:cache-updated')) } catch { /* не в браузере */ }
}

/** Понятный текст вместо «forbidden». */
export const FORBIDDEN_HINT =
  'Нет прав: вы вошли не как владелец платформы. Выйдите из панели и войдите заново с логином parviz.'

// ============ Покупатель: регистрация, вход, сброс пароля ============

export interface BuyerProfile {
  email: string
  login: string
  role: string
  fullName: string
  phone: string
  city: string
}

/** Код ошибки из Edge Function (supabase-js кладёт тело ответа в error.context). */
async function functionErrorCode(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response })?.context
  if (ctx && typeof ctx.clone === 'function') {
    try {
      const body = await ctx.clone().json()
      const code = body?.error || body?.message
      if (code) return authErrorMessage(String(code))
    } catch {
      /* тело не JSON — читаем сообщение ниже */
    }
  }
  const message = (error as { message?: string })?.message || ''
  if (/failed to send|non-2xx|networkerror|load failed/i.test(message)) {
    return authErrorMessage('functions_not_deployed')
  }
  return message ? authErrorMessage(message) : authErrorMessage('register_failed')
}

interface RegisterInput {
  login: string
  password: string
  fullName: string
  phone: string
  role: 'buyer' | 'seller'
  storeName?: string
  city?: string
}

/**
 * Регистрация по логину — через Edge Function «register-user» (как в SmartMaktab).
 * Функция сервисным ключом создаёт аккаунт в Supabase Auth, пишет профиль
 * (и магазин продавцу) и возвращает сессию. Здесь мы её сразу применяем.
 */
async function registerAccount(input: RegisterInput): Promise<LoginResult> {
  if (!LIVE || !supabase) return { ok: false, error: authErrorMessage('missing_supabase_env') }

  const parsed = normalizeLogin(input.login)
  if (!parsed.valid) return { ok: false, error: authErrorMessage(parsed.error || 'invalid_login') }
  if (input.password.length < 6) return { ok: false, error: authErrorMessage('password_too_short') }
  if (input.fullName.trim().length < 2) return { ok: false, error: authErrorMessage('full_name_required') }
  if (input.role === 'seller' && (input.storeName || '').trim().length < 2) {
    return { ok: false, error: authErrorMessage('store_name_required') }
  }

  let data: {
    ok?: boolean
    error?: string
    role?: string
    store_id?: number | null
    email?: string
    session?: { access_token?: string; refresh_token?: string } | null
  } | null = null
  let failure: unknown = null

  try {
    const response = await supabase.functions.invoke('register-user', {
      body: {
        action: 'register',
        login: parsed.handle,
        password: input.password,
        full_name: input.fullName.trim(),
        phone: normalizePhone(input.phone),
        role: input.role,
        store_name: (input.storeName || '').trim(),
        city: (input.city || '').trim() || 'Душанбе',
      },
    })
    data = response.data
    failure = response.error
  } catch (error) {
    failure = error
  }

  if (failure && !data) return { ok: false, error: await functionErrorCode(failure) }
  if (!data || data.ok !== true) {
    return { ok: false, error: authErrorMessage(data?.error || 'register_failed') }
  }

  // Аккаунт создан. Пробуем сразу войти — обычным путём Supabase Auth.
  const email = data.email || parsed.email
  const { error: signError } = await supabase.auth.signInWithPassword({ email, password: input.password })
  if (signError) {
    const session = data.session
    if (session?.access_token && session?.refresh_token) {
      const { error: setError } = await supabase.auth.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      })
      if (!setError) return { ok: true, role: data.role, storeId: data.store_id ?? null }
    }
    // Аккаунт рабочий — просто не удалось автоматически войти.
    return { ok: true, needsLogin: true, role: data.role, storeId: data.store_id ?? null }
  }

  return { ok: true, role: data.role, storeId: data.store_id ?? null }
}

export async function registerBuyer(login: string, password: string, fullName: string, phone: string): Promise<LoginResult> {
  if (LIVE) {
    return registerAccount({ login, password, fullName, phone, role: 'buyer' })
  }
  // демо: храним в localStorage
  const parsed = normalizeLogin(login)
  save('buyer', { email: parsed.email || login, login: parsed.handle || login, fullName, phone, role: 'buyer' })
  return { ok: true }
}

export async function buyerLogin(login: string, password: string): Promise<LoginResult> {
  if (LIVE && supabase) {
    const result = await signInByLogin(login, password)
    if (!result.ok) return result
    const profile = await getMyProfile()
    if (profile && profile.role === 'seller') {
      return { ok: true, role: profile.role, storeId: profile.store_id }
    }
    return { ok: true, role: profile?.role || 'buyer', storeId: profile?.store_id ?? null }
  }
  const b = load<BuyerProfile | null>('buyer', null)
  return { ok: !!b && b.login === login, error: b && b.login === login ? undefined : authErrorMessage('bad_password') }
}

export async function buyerLogout(): Promise<void> {
  if (LIVE && supabase) await supabase.auth.signOut()
  save('buyer', null)
}

export async function getBuyerProfile(): Promise<BuyerProfile | null> {
  if (LIVE && supabase) {
    const r = await rpc<{ profile: any; email: string }>('get_my_profile')
    if (r?.profile) {
      const email = r.email || r.profile.email || ''
      return {
        email,
        login: displayLogin(r.profile.login || email),
        role: r.profile.role || 'buyer',
        fullName: r.profile.full_name || r.profile.display_name || '',
        phone: r.profile.phone || '',
        city: r.profile.city || '',
      }
    }
    return null
  }
  return load<BuyerProfile | null>('buyer', null)
}

// ============================================================
// Покупатель: правка своего профиля, логина и пароля
// ============================================================

export interface ProfileUpdate {
  fullName?: string
  phone?: string
  city?: string
}

/**
 * Имя, телефон и город — через RPC update_my_profile (SECURITY DEFINER):
 * функция трогает только строку текущего пользователя (auth.uid()).
 */
export async function updateMyProfile(input: ProfileUpdate): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) {
    const current = load<BuyerProfile | null>('buyer', null)
    if (!current) return { ok: false, error: authErrorMessage('not_authenticated') }
    save('buyer', {
      ...current,
      fullName: input.fullName?.trim() || current.fullName,
      phone: input.phone?.trim() || current.phone,
      city: input.city?.trim() || current.city || '',
    })
    return { ok: true }
  }

  const name = input.fullName?.trim() ?? null
  if (name !== null && name.length < 2) return { ok: false, error: authErrorMessage('full_name_required') }

  const r = await rpc<{ ok?: boolean; error?: string }>('update_my_profile', {
    p_full_name: name,
    p_phone: input.phone?.trim() ?? null,
    p_city: input.city?.trim() ?? null,
  })
  if (r?.ok) return { ok: true }
  return { ok: false, error: authErrorMessage(r?.error || 'profile_update_failed') }
}

/**
 * Смена логина: логин — это синтетический email в Supabase Auth, поэтому
 * меняем через Edge Function «change-login» (Admin API, как в SmartMaktab).
 */
export async function changeMyLogin(rawLogin: string): Promise<{ ok: boolean; error?: string; login?: string }> {
  const parsed = normalizeLogin(rawLogin)
  if (!parsed.valid) return { ok: false, error: authErrorMessage(parsed.error || 'invalid_login') }

  if (!(LIVE && supabase)) {
    const current = load<BuyerProfile | null>('buyer', null)
    if (!current) return { ok: false, error: authErrorMessage('not_authenticated') }
    save('buyer', { ...current, login: parsed.handle, email: parsed.email })
    return { ok: true, login: parsed.handle }
  }

  let data: { ok?: boolean; error?: string; login?: string } | null = null
  let failure: unknown = null
  try {
    const response = await supabase.functions.invoke('change-login', { body: { login: parsed.handle } })
    data = response.data
    failure = response.error
  } catch (error) {
    failure = error
  }
  if (failure && !data) return { ok: false, error: await functionErrorCode(failure) }
  if (!data || data.ok !== true) return { ok: false, error: authErrorMessage(data?.error || 'login_change_failed') }
  return { ok: true, login: data.login || parsed.handle }
}

/** Смена пароля под своей сессией — штатный supabase.auth.updateUser. */
export async function changeMyPassword(password: string): Promise<{ ok: boolean; error?: string }> {
  if (password.length < 6) return { ok: false, error: authErrorMessage('password_too_short') }
  if (LIVE && supabase) {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) return { ok: false, error: await functionErrorCode(error) }
    return { ok: true }
  }
  const current = load<BuyerProfile | null>('buyer', null)
  if (!current) return { ok: false, error: authErrorMessage('not_authenticated') }
  return { ok: true }
}

// ============ Продавец: регистрация ============

export async function registerSeller(
  login: string,
  password: string,
  fullName: string,
  phone: string,
  storeName: string,
  city: string,
  plan = 'trial',
): Promise<LoginResult> {
  // Название и тариф запоминаем сразу: если магазин не успел создаться на сервере,
  // он появится сам при первом входе — с тем же названием, что ввёл продавец.
  rememberPendingStore({ name: storeName, city, plan })
  if (LIVE) {
    const result = await registerAccount({ login, password, fullName, phone, role: 'seller', storeName, city })
    if (!result.ok) return result
    // Страховка: аккаунт создан, а магазина нет (или нужно выбрать тариф) — создаём сами.
    if (result.storeId == null) {
      const ensured = await ensureMyStore(storeName, city, plan)
      if (ensured.ok) {
        clearPendingStore()
        return { ...result, storeId: ensured.storeId ?? null }
      }
    } else {
      const ensured = await ensureMyStore(storeName, city, plan)
      if (ensured.ok) clearPendingStore()
    }
    return result
  }
  // демо: храним продавца + магазин
  save('seller', { email: login, login, fullName, phone, storeName, city, role: 'seller' })
  return { ok: true }
}

// ============ Покупатель: создание заказа ============

export interface NewOrderPayload {
  customer: string
  phone: string
  city: string
  address: string
  items: { productId: number; name: string; qty: number; price: number }[]
  subtotal: number
  delivery: number
  discount: number
  promo?: string
  total: number
  paymentMethod: 'cash' | 'online_pending'
  comment?: string
  email?: string
  /** Филиал (или головной магазин), куда приходит заказ. */
  storeId?: number
}

/**
 * Понятный покупателю текст ошибки заказа.
 * Сервер отвечает короткими кодами: not_enough_stock:<товар>:<осталось>.
 */
export function orderErrorMessage(raw: string): string {
  if (!raw) return ''
  if (raw.includes('not_enough_stock:')) {
    const parts = raw.split('not_enough_stock:')[1].split(':')
    const name = (parts[0] || '').trim()
    const left = Number(parts[1] ?? 0)
    return left > 0
      ? `В выбранном филиале осталось ${left} шт «${name}» — уменьши количество или выбери другой филиал.`
      : `«${name}» в этом филиале закончился — выбери другой филиал.`
  }
  if (raw.includes('branch_orders_disabled')) return 'Этот филиал сейчас не принимает заказы — выбери другой.'
  if (raw.includes('product_not_from_store')) return 'В заказе товары разных магазинов. Оформи их отдельными заказами.'
  if (raw.includes('store_not_found')) return 'Магазин не найден. Обнови страницу и попробуй снова.'
  if (raw.includes('no_items') || raw.includes('bad_item')) return 'Корзина пустая — добавь товар.'
  return ''
}

export async function createOrder(payload: NewOrderPayload): Promise<{ ok: boolean; number: number; id?: number; paymentCode?: string; error?: string }> {
  if (LIVE && supabase) {
    // Заказ уходит в конкретный филиал. Филиал выбирает покупатель;
    // если не выбрал — заказ получает головной магазин товара.
    const storeId = payload.storeId || 1
    const { data, error } = await rpcResult<DemoOrder>('create_branch_order', {
      p_store_id: storeId,
      p_customer: payload.customer, p_phone: payload.phone, p_city: payload.city, p_address: payload.address,
      p_items: payload.items, p_subtotal: payload.subtotal, p_delivery: payload.delivery, p_discount: payload.discount,
      p_promo: payload.promo || '', p_total: payload.total, p_payment_method: payload.paymentMethod,
      p_buyer_email: payload.email || '', p_comment: payload.comment || '',
    })
    // Важно: для оплаты нужен id строки заказа, а не его номер (номер — 1001, id — 16).
    if (data) {
      const order = toOrder(data as unknown as Record<string, unknown>)
      // Копия заказа в браузере: гость (и покупатель без входа) сразу видит свой
      // заказ в «Моих заказах», даже если сервер ему его не отдаёт.
      saveLocalOrder(order)
      return { ok: true, number: data.number, id: Number((data as any).id ?? 0), paymentCode: (data as any).payment_code }
    }
    return { ok: false, number: 0, error: orderErrorMessage(error) || 'Не удалось создать заказ. Попробуй ещё раз.' }
  }
  // демо-режим
  const orders = load<DemoOrder[]>('orders', SEED_ORDERS)
  const number = orders.reduce((m, o) => Math.max(m, o.number), 1042) + 1
  const paymentCode = `PAY-${String(number).padStart(5, '0')}-${Math.random().toString(36).slice(2, 6)}`
  const order: DemoOrder = {
    id: Date.now(),
    number,
    store_id: payload.storeId || (payload.items[0] ? load<Product[]>('products', SEED_PRODUCTS).find((p) => p.id === payload.items[0].productId)?.storeId || 1 : 1),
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
    paymentCode,
    status: 'new',
    date: `Сегодня, ${new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`,
    comment: payload.comment || undefined,
    email: payload.email,
  }
  save('orders', [order, ...orders])
  // списываем остаток
  const products = load<Product[]>('products', SEED_PRODUCTS).map((p) => {
    const it = payload.items.find((i) => i.productId === p.id)
    return it ? { ...p, stock: Math.max(0, p.stock - it.qty) } : p
  })
  save('products', products)
  if (payload.promo) {
    const promos = load<Promo[]>('promos', SEED_PROMOS).map((x) => (x.code === payload.promo ? { ...x, used: x.used + 1 } : x))
    save('promos', promos)
  }
  return { ok: true, number, id: order.id, paymentCode }
}

// ============ Оплата чека ============

/** Фото чека → сжатый base64 (dataURL без префикса), чтобы не отправлять мегабайты. */
export async function receiptImageBase64(file: File | Blob): Promise<string> {
  try {
    // Для распознавания нужен JPEG: OCR.space не читает webp, из-за этого чек уходил
    // продавцу «на проверку» без единой цифры. Для сервера отдаём именно JPEG.
    const blob = await compressImage(file, { maxSide: 1400, maxBytes: 220 * 1024, quality: 0.86, preferWebp: false })
    return await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
      reader.onerror = () => resolve('')
      reader.readAsDataURL(blob)
    })
  } catch {
    return ''
  }
}

/**
 * Отпечаток фото чека (SHA-256). Один чек = одна оплата: база не даст применить
 * тот же чек второй раз или к другому заказу.
 */
export async function receiptImageHash(base64: string): Promise<string> {
  try {
    if (!base64 || typeof crypto === 'undefined' || !crypto.subtle) return ''
    const bin = atob(base64.replace(/^data:[^,]+,/, ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return ''
  }
}

/** Где уже применяли этот чек (по отпечатку фото, номеру операции или тексту). */
export interface UsedReceiptInfo {
  found: boolean
  kind?: 'order' | 'plan'
  orderId?: number
  orderNumber?: number
  orderTotal?: number
  orderDate?: string
  usedAt?: string
  status?: string
  storeId?: number
  storeName?: string
}

export async function lookupUsedReceipt(input: {
  hash?: string
  tx?: string
  text?: string
  /** Отпечаток изображения (dHash): ловит скриншот того же чека. */
  phash?: string
  /** Сумма чека: скриншот сравнивается только при той же сумме. */
  amount?: number
}): Promise<UsedReceiptInfo> {
  if (!(LIVE && supabase)) return { found: false }
  // v2 видит и нормализованный OCR-ключ, и отпечаток изображения (скриншот).
  // Старая функция оставлена для совместимости — если v2 ещё не видна, идём в неё.
  let data: unknown = null
  let error: { message?: string } | null = null
  const v2 = await supabase.rpc('receipt_used_anywhere_v2', {
    p_tx: input.tx || null,
    p_hash: input.hash || null,
    p_ocr_text: input.text && input.text.length >= 120 ? input.text : null,
    p_phash: input.phash || null,
    p_amount: input.amount ?? null,
  })
  if (v2.error) {
    const old = await supabase.rpc('receipt_used_anywhere', {
      p_tx: input.tx || null,
      p_hash: input.hash || null,
      p_ocr_text: input.text && input.text.length >= 120 ? input.text : null,
    })
    data = old.data
    error = old.error
  } else {
    data = v2.data
  }
  if (error || !data) return { found: false }
  const row = data as Record<string, unknown>
  if (row.found !== true) return { found: false }
  return {
    found: true,
    kind: String(row.kind || 'order') as 'order' | 'plan',
    orderId: row.order_id ? Number(row.order_id) : undefined,
    orderNumber: row.order_number ? Number(row.order_number) : undefined,
    orderTotal: row.order_total != null ? Number(row.order_total) : undefined,
    orderDate: row.order_date ? String(row.order_date) : '',
    usedAt: row.used_at ? String(row.used_at) : '',
    status: row.status ? String(row.status) : '',
    storeId: row.store_id ? Number(row.store_id) : undefined,
    storeName: row.store_name ? String(row.store_name) : '',
  }
}

/** Фото чека → Storage (продавец увидит, чем платили). Не критично, если не получилось. */
export async function uploadOrderReceipt(storeId: number, file: File | Blob): Promise<string> {
  const r = await uploadReceiptPhoto(storeId, file, 'order-receipt')
  return r.ok && r.url ? r.url : ''
}

/**
 * Чек об оплате заказа.
 *
 * Как в SmartMaktab: чек принимается всегда. Если сумма не распозналась — считаем её
 * равной сумме заказа, статус «оплачено», продавец видит фото чека. Ошибка бывает только
 * когда чека нет вовсе или не удалось записать в базу (нет интернета).
 */
export async function submitPayment(
  orderId: number,
  receiptText: string,
  amount?: number,
  provider = 'dcity',
  imageBase64 = '',
  receiptUrl = '',
  receiptHash = '',
  ownOrderNumber?: number | null,
): Promise<{
  ok: boolean
  status?: string
  paid?: number
  remaining?: number
  error?: string
  note?: string
  mismatch?: boolean
  usedFor?: number
  alreadyPaid?: boolean
  duplicate?: boolean
  /** Чек уже применяли в другом заказе этого же покупателя. */
  prevOrder?: number
  prevUsedAt?: string
  /** Сколько раз этот номер пытался прислать чужой чек. */
  strikeCount?: number
  /** Готовый текст «с этим чеком уже куплен заказ №…». */
  usedNote?: string
}> {
  if (LIVE && supabase) {
    // 0) Главное: смотрим, не применяли ли уже этот чек. Проверяем ДО отправки,
    //    чтобы покупатель не получал «заказ не найден» на повторный чек,
    //    и сразу видел, что именно было куплено этим чеком.
    const myHash = receiptHash || (imageBase64 ? await receiptImageHash(imageBase64) : '')
    // Отпечаток изображения: скриншот того же чека даёт другие байты, но тот же
    // нормализованный отпечаток — сервер его узнает и отклонит.
    const myPhash = imageBase64 ? await receiptFingerprintFromBase64(imageBase64) : ''
    if (myHash || receiptText || myPhash) {
      const used = await lookupUsedReceipt({ hash: myHash, text: receiptText, phash: myPhash, amount })
      if (
        used.found &&
        used.kind === 'order' &&
        used.orderNumber &&
        Number(used.orderNumber) !== Number(ownOrderNumber || 0)
      ) {
        const day = used.orderDate ? toDateDMY(used.orderDate) : ''
        const sum = used.orderTotal != null ? `${used.orderTotal.toFixed(2)} с.` : ''
        const note = day || sum ? `${day}${day && sum ? ' · ' : ''}${sum}` : ''
        return {
          ok: false,
          error: 'receipt_already_used',
          usedFor: used.orderNumber,
          usedNote: t('pay.receiptUsedDetails', { n: used.orderNumber, d: note }),
        }
      }
    }

    // 1) Основной путь: функция с распознаванием чека (если есть ключ OCR).
    const r = await invokeFunction<{
      ok: boolean
      status?: string
      paid?: number
      remaining?: number
      error?: string
      note?: string
      recipient_mismatch?: boolean
      used_for_order?: number
    }>(
      'verify-payment-receipt',
      {
        order_id: orderId,
        receipt_text: receiptText,
        amount_declared: amount,
        provider_code: provider,
        image_base64: imageBase64,
        receipt_url: receiptUrl,
        receipt_hash: receiptHash,
        receipt_phash: myPhash,
      },
    )
    if (r && r.ok) {
      bustCache('orders:')
      return { ...r, mismatch: Boolean(r.recipient_mismatch), note: r.note }
    }

    // Функция уже вынесла точный вердикт — запасной путь тут не нужен,
    // иначе он обошёл бы защиту «один чек = одна оплата».
    // `order_not_found` сюда не входит: если функция не нашла заказ, пробуем ещё раз
    // напрямую в базе — вдруг заказ есть, а функция его не увидела.
    if (
      r &&
      r.ok === false &&
      (r.error === 'receipt_already_used' ||
        r.error === 'duplicate_own_receipt' ||
        r.error === 'fraud_other_user' ||
        r.error === 'receipt_required' ||
        r.error === 'receipt_already_sent' ||
        r.error === 'too_many_attempts')
    ) {
      const extra = r as { used_for_order?: number; prev_order?: number; prev_used_at?: string; strike_count?: number; note?: string }
      return {
        ok: false,
        error: r.error,
        usedFor: extra.used_for_order ?? extra.prev_order,
        prevOrder: extra.prev_order,
        prevUsedAt: extra.prev_used_at ? String(extra.prev_used_at).slice(0, 10) : '',
        strikeCount: extra.strike_count,
        note: extra.note ? String(extra.note) : '',
      }
    }

    // 2) Запасной путь: напрямую в базу. Работает даже если функция недоступна —
    //    раньше именно из-за этого покупатель видел «Чек не прошёл проверку».
    // Никаких «заглушек» вместо чека: заглушка ломала защиту «один чек = одна оплата».
    const ocrText = receiptText.trim()
    if (!receiptUrl && !ocrText && !receiptHash) return { ok: false, error: 'receipt_required' }
    // Разбор чека тем же кодом, что и на сервере (номер операции, время, получатель).
    const parsed = parseReceiptText(ocrText, provider)
    const { data, error } = await supabase.rpc('submit_payment_receipt_v2', {
      p_order_id: orderId,
      p_amount: amount ?? parsed.amount_declared ?? null,
      p_provider: parsed.provider_code || provider,
      p_ocr_text: ocrText.slice(0, 12000),
      p_receipt_url: receiptUrl,
      p_status_confirmed: parsed.status_confirmed,
      p_payload: {
        source: receiptHash ? 'photo' : receiptUrl ? 'photo_url' : 'text',
        receipt_number: parsed.transaction_id,
        receipt_at: parsed.receipt_paid_at,
        receipt_phash: myPhash,
      },
      p_recipient_account: parsed.recipient_account ?? '',
      p_receipt_hash: receiptHash,
    })
    if (error) {
      console.warn('submit_payment_receipt_v2', error)
      return { ok: false, error: 'network_error' }
    }
    const res = data as {
      ok?: boolean
      status?: string
      paid?: number
      remaining?: number
      error?: string
      note?: string
      recipient_mismatch?: boolean
      used_for_order?: number
      prev_order?: number
      prev_used_at?: string
      strike_count?: number
      already_paid?: boolean
      duplicate?: boolean
    } | null
    if (!res) return { ok: false, error: 'network_error' }
    if (res.ok) bustCache('orders:')
    if (res.ok === false)
      return {
        ok: false,
        error: res.error || 'receipt_required',
        usedFor: res.used_for_order ?? res.prev_order,
        prevOrder: res.prev_order,
        prevUsedAt: res.prev_used_at ? String(res.prev_used_at).slice(0, 10) : '',
        strikeCount: res.strike_count,
      }
    return {
      ok: true,
      status: res.status,
      paid: res.paid,
      remaining: res.remaining,
      note: res.note,
      mismatch: Boolean(res.recipient_mismatch),
      alreadyPaid: Boolean(res.already_paid),
      duplicate: Boolean(res.duplicate),
    }
  }
  // демо: эмулируем успешную оплату
  return { ok: true, status: 'paid', paid: amount ?? 0, remaining: 0 }
}

/** Понятный текст ошибки отправки чека — без техножаргона. */
export function paymentErrorText(code: string, orderNumber?: number | null): string {
  if (code === 'order_not_found') return t('pay.orderMissing', { n: orderNumber || '' })
  if (code === 'receipt_required') return t('err.receiptRequired')
  if (code === 'receipt_already_used' || code === 'duplicate_own_receipt') return t('err.receiptUsed')
  if (code === 'fraud_other_user') return t('err.otherUser')
  if (code === 'receipt_already_sent') return t('pay.receiptSent')
  if (code === 'too_many_attempts') return t('err.tooMany')
  if (code === 'network_error') return t('err.network')
  return t('err.generic')
}

/**
 * Продавец отклонил чек, который ждёт проверки: заказ снова «не оплачен»,
 * покупатель может прислать другой чек (пока чек на проверке, второй не принимается).
 */
export async function rejectReceipt(orderId: number, note = ''): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string }>('seller_reject_receipt', { p_order_id: orderId, p_note: note })
  if (r?.ok) {
    bustCache('orders:')
    return { ok: true }
  }
  return { ok: false, error: authErrorMessage(r?.error || 'reject_failed') }
}

/**
 * Продавец подтвердил, что деньги реально пришли на счёт.
 * До этого заказ «не оплачен»: оплата проходит только по подтверждению продавца,
 * чек сам ничего не решает.
 */
export async function confirmReceipt(orderId: number, note = ''): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string }>('seller_confirm_receipt', { p_order_id: orderId, p_note: note })
  if (r?.ok) {
    bustCache('orders:')
    return { ok: true }
  }
  return { ok: false, error: authErrorMessage(r?.error || 'confirm_failed') }
}

/** Чек, который прислал покупатель (для карточки заказа у продавца). */
export interface OrderReceipt {
  id: number
  amount: number
  status: string
  url: string
  provider: string
  createdAt: string
  confirmed: boolean
  note: string
  /** Номер операции банка — главный признак «чек уже был». */
  number: string
  /** Дата и время перевода из чека. */
  at: string
  /** Этот же чек уже использован для оплаты другого заказа (номер заказа). */
  usedForOrder?: number
  /** Когда его использовали. */
  usedForAt?: string
  /** Номер операции в чеке не распознали. */
  ocrMissing?: boolean
  /** Банк чека (код) и как он называется. */
  bank?: string
  bankLabel?: string
  /** Отправитель перевода (счёт/карта, с которой ушли деньги). */
  sender?: string
  /** Комиссия и итог из чека. */
  fee?: number | null
  total?: number | null
}

export async function loadOrderReceipt(orderId: number): Promise<OrderReceipt | null> {
  if (!(LIVE && supabase)) return null
  const r = await rpc<Record<string, unknown>>('get_order_receipt', { p_order_id: orderId })
  if (!r || !r.id) return null
  return {
    id: Number(r.id ?? 0),
    amount: Number(r.amount ?? 0),
    status: String(r.status ?? ''),
    url: await signedReceiptUrl(String(r.receipt_url ?? '')),
    provider: String(r.provider ?? ''),
    createdAt: toDateTimeHuman(r.created_at as string),
    confirmed: Boolean(r.status_confirmed),
    note: String(r.note ?? ''),
    number: String(r.receipt_number ?? ''),
    at: r.receipt_at ? toDateTimeHuman(r.receipt_at as string) : '',
    usedForOrder: Number(r.used_for_order ?? 0) || undefined,
    usedForAt: r.used_for_at ? String(r.used_for_at).slice(0, 10).split('-').reverse().join('.') : '',
    ocrMissing: Boolean(r.ocr_missing),
    bank: String(r.bank ?? ''),
    bankLabel: String(r.bank_label ?? ''),
    sender: String(r.sender ?? ''),
    fee: r.fee == null || r.fee === '' ? null : Number(r.fee),
    total: r.total == null || r.total === '' ? null : Number(r.total),
  }
}

// ============ Парвиз: админ-панель ============

export async function loginParviz(identifier: string, password: string): Promise<{ ok: boolean; role?: string; error?: string }> {
  if (LIVE && supabase) {
    // Войти можно и логином (`parviz`), и настоящим email владельца.
    // Логин → email разрешаем на сервере: `login_by_login` знает реальный адрес
    // профиля (у Парвиза это gmail, у магазинов — <логин>@bozortj.local).
    let email = identifier.trim()
    if (!email.includes('@')) {
      const found = await rpc<{ ok: boolean; email?: string }>('login_by_login', { p_login: email, p_password: password })
      email = found?.ok && found.email ? found.email : loginToEmail(email)
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) return { ok: false, error: authErrorMessage(error.message) }
    const profile = await getMyProfile()
    if (profile?.role !== 'super_admin') return { ok: false, error: 'not_super_admin' }
    return { ok: true, role: profile.role }
  }
  return { ok: identifier.length > 0 && password.length > 0 }
}

export async function logoutParviz(): Promise<void> {
  clearCache()
  if (LIVE && supabase) await supabase.auth.signOut()
}

// ============ Этап 5: админка Парвиза ============

/** Тариф платформы целиком: цена, срок, лимиты, условия (редактируется в админке). */
export interface PlanRow {
  code: string
  name: string
  price: number
  period: string
  days: number
  isTrial: boolean
  badge: string
  sort: number
  active: boolean
  features: string[]
  limits: { products: number; branches: number }
}

export async function loadPlans(): Promise<PlanRow[]> {
  if (!(LIVE && supabase)) {
    return PLANS.map((p) => ({
      code: p.id,
      name: p.name,
      price: p.price,
      period: p.period,
      days: p.id === 'trial' ? 14 : p.id === 'quarter' ? 90 : p.id === 'year' ? 365 : 30,
      isTrial: p.id === 'trial',
      badge: p.badge || '',
      sort: 0,
      active: true,
      features: p.features,
      limits: { products: 500, branches: 2 },
    }))
  }
  const rows = await select<Record<string, unknown>>('subscription_plans', '*')
  return mapRows(rows, (row) => {
    const limits = (row.limits && typeof row.limits === 'object' ? row.limits : {}) as Record<string, unknown>
    const features = Array.isArray(row.features) ? row.features.map((f) => String(f)) : []
    return {
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      price: Number(row.price ?? 0),
      period: String(row.period ?? ''),
      days: Number(row.days ?? 30),
      isTrial: Boolean(row.is_trial),
      badge: String(row.badge ?? ''),
      sort: Number(row.sort ?? 0),
      active: row.active === undefined ? true : Boolean(row.active),
      features,
      limits: { products: Number(limits.products ?? 0), branches: Number(limits.branches ?? 0) },
    }
  }).sort((a, b) => (a.sort || a.price) - (b.sort || b.price))
}

/** Сохранить тариф (панель Парвиза): цена, срок, лимиты, условия. */
export async function adminSavePlan(plan: PlanRow): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string }>('admin_save_plan', {
    p_code: plan.code,
    p_name: plan.name,
    p_price: plan.price,
    p_period: plan.period,
    p_days: plan.days,
    p_features: plan.features,
    p_limits: plan.limits,
    p_badge: plan.badge,
    p_sort: plan.sort,
  })
  if (r?.ok) {
    bustCache('stores')
    return { ok: true }
  }
  if (r?.error === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }
  return { ok: false, error: r?.error || 'plan_save_failed' }
}

/** Чек продавца за тариф — строка очереди «💳 Оплаты продавцов». */
export interface SellerPayment {
  id: number
  storeId: number
  storeName: string
  planCode: string
  planName: string
  amount: number
  days: number
  status: 'pending' | 'approved' | 'underpaid' | 'rejected'
  receiptUrl: string
  receiptText: string
  note: string
  reviewNote: string
  createdAt: string
  paidUntil: string
  access: string
  /** Что нашла автопроверка чека. */
  autoAmount: number | null
  autoStatus: string
  autoCheck: Record<string, unknown>
  cardId: number | null
  subscriptionId: number | null
}

export async function loadSellerPayments(status = 'all'): Promise<SellerPayment[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('admin_seller_payments', { p_status: status })
  const list = mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    storeId: Number(row.store_id ?? 0),
    storeName: String(row.store_name ?? ''),
    planCode: String(row.plan_code ?? ''),
    planName: String(row.plan_name ?? ''),
    amount: Number(row.amount ?? 0),
    days: Number(row.days ?? 0),
    status: String(row.status ?? 'pending') as SellerPayment['status'],
    receiptUrl: String(row.receipt_url ?? ''),
    receiptText: String(row.receipt_text ?? ''),
    note: String(row.note ?? ''),
    reviewNote: String(row.review_note ?? ''),
    createdAt: toDateTimeHuman(row.created_at as string),
    paidUntil: toDateDMYHuman(row.paid_until),
    access: String(row.access_status ?? ''),
    autoAmount: row.auto_amount == null ? null : Number(row.auto_amount),
    autoStatus: String(row.auto_status ?? ''),
    autoCheck: (row.auto_check && typeof row.auto_check === 'object' ? row.auto_check : {}) as Record<string, unknown>,
    cardId: row.card_id == null ? null : Number(row.card_id),
    subscriptionId: row.subscription_id == null ? null : Number(row.subscription_id),
  }))
  // Чек лежит в закрытом бакете — отдаём временную ссылку на час.
  return Promise.all(list.map(async (p) => ({ ...p, receiptUrl: await signedReceiptUrl(p.receiptUrl) })))
}

function toDateDMYHuman(value: unknown): string {
  return value ? fromDateDMY(value) || '—' : '—'
}

/**
 * Решение по чеку продавца:
 *   approve  — подтвердить, доступ продлевается на срок тарифа;
 *   underpay — недоплата (в комментарии — сколько доплатить);
 *   reject   — отклонить с причиной;
 *   wait     — вернуть на проверку.
 */
export async function adminReviewSellerPayment(
  id: number,
  action: 'approve' | 'underpay' | 'reject' | 'wait',
  note = '',
  due?: number,
): Promise<{ ok: boolean; error?: string; paidUntil?: string; subscriptionId?: number }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string; paid_until?: string; subscription_id?: number }>('admin_review_seller_payment', {
    p_payment_id: id,
    p_action: action,
    p_note: note,
    p_due: due ?? null,
  })
  if (r?.ok) return { ok: true, paidUntil: r.paid_until, subscriptionId: r.subscription_id }
  if (r?.error === 'already_reviewed') return { ok: false, error: 'Этот чек уже обработан — обновите список.' }
  return { ok: false, error: r?.error || 'review_failed' }
}

/* ---------- Этап 6: платежи и подписки ---------- */

/** Куда платить: карта / кошелёк / телефон (правит Парвиз). */
export interface PaymentCard {
  id: number
  title: string
  bank: string
  cardNumber: string
  holder: string
  phone: string
  note: string
  active: boolean
  sort: number
}

const DEMO_CARDS: PaymentCard[] = [
  {
    id: 1,
    title: 'Карта Душанбе Сити',
    bank: 'Душанбе Сити',
    cardNumber: '5100224041234567',
    holder: 'ПАРВИЗ Б.',
    phone: '',
    note: 'Перевод по номеру карты, комиссия банка за счёт отправителя',
    active: true,
    sort: 0,
  },
]

export async function loadPaymentCards(): Promise<PaymentCard[]> {
  if (!(LIVE && supabase)) return DEMO_CARDS
  const rows = await select<Record<string, unknown>>('payment_cards', '*')
  rows.sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0))
  return mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    title: String(row.title ?? ''),
    bank: String(row.bank ?? ''),
    cardNumber: String(row.card_number ?? ''),
    holder: String(row.holder ?? ''),
    phone: String(row.phone ?? ''),
    note: String(row.note ?? ''),
    active: row.active === undefined ? true : Boolean(row.active),
    sort: Number(row.sort ?? 0),
  }))
}

export async function adminSavePaymentCard(card: Partial<PaymentCard> & { title: string }): Promise<{ ok: boolean; error?: string; id?: number }> {
  if (!(LIVE && supabase)) return { ok: true }
  const payload = {
    p_id: card.id ?? null,
    p_title: card.title,
    p_bank: card.bank || '',
    p_card_number: card.cardNumber || '',
    p_holder: card.holder || '',
    p_phone: card.phone || '',
    p_note: card.note || '',
    p_active: card.active ?? true,
    p_sort: card.sort ?? 0,
  }
  const res = await rpcResult<{ ok?: boolean; error?: string; id?: number }>('admin_save_payment_card', payload)
  if (res.data?.ok) return { ok: true, id: res.data.id }
  if (res.data?.error === 'empty_requisites') return { ok: false, error: 'Нужен номер карты или телефон кошелька.' }
  if (res.data?.error === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }

  // Запасной путь: если RPC недоступен (обновился кэш схемы), пишем в таблицу напрямую.
  const digits = String(card.cardNumber || '').replace(/[^0-9*]/g, '')
  const phone = String(card.phone || '').replace(/[^0-9+]/g, '')
  if (!digits && !phone) return { ok: false, error: 'Нужен номер карты или телефон кошелька.' }
  const row = {
    title: (card.title || card.bank || 'Реквизиты').trim(),
    bank: (card.bank || '').trim(),
    card_number: digits,
    holder: (card.holder || '').trim(),
    phone,
    note: (card.note || '').trim(),
    active: card.active ?? true,
    sort: card.sort ?? 0,
  }
  const table = supabase.from('payment_cards')
  const write = card.id
    ? await table.update(row).eq('id', card.id).select('id').single()
    : await table.insert(row).select('id').single()
  if (!write.error) return { ok: true, id: (write.data as { id?: number } | null)?.id }
  const message = write.error.message || res.error || ''
  if (/forbidden|row-level|permission|policy/i.test(message)) return { ok: false, error: FORBIDDEN_HINT }
  return { ok: false, error: `Не удалось сохранить реквизиты: ${message || 'ошибка сети'}` }
}

/**
 * Дораспознавание старых чеков — только вручную из панели Парвиза.
 * По расписанию больше не запускается (cron убран в 054_ocr_on_demand.sql):
 * OCR работает сразу при отправке чека, а эта кнопка — страховка на случай,
 * когда чек пришёл с пустым текстом.
 */
export async function adminOcrBackfillNow(): Promise<{ ok: boolean; status?: number; body?: string; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true, status: 200, body: 'demo' }
  const r = await rpc<{ ok?: boolean; status?: number; body?: string; error?: string }>('admin_ocr_backfill_now', {})
  return { ok: !!r?.ok, status: r?.status, body: r?.body, error: r?.error || '' }
}

export async function adminDeletePaymentCard(id: number): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string }>('admin_delete_payment_card', { p_id: id })
  return r?.ok ? { ok: true } : { ok: false, error: 'Не удалось удалить реквизиты.' }
}

/** Реквизиты: одна точка правды — см. src/lib/requisites.ts. */
export {
  normalizeWallet,
  prettyWallet,
  walletForTransfer,
  normalizeCard,
  receiptRecipientMatches,
} from './lib/requisites'
import { normalizeCard, normalizeWallet } from './lib/requisites'

export { prettyCardNumber } from './lib/requisites'

/**
 * Продавец присылает чек за тариф. Сумма и срок берутся из тарифа на сервере,
 * поэтому «подкрутить» цену в браузере нельзя.
 */
export async function submitSellerPayment(input: {
  storeId: number
  planCode: string
  receiptUrl?: string
  receiptText?: string
  note?: string
  cardId?: number | null
  autoCheck?: Record<string, unknown>
}): Promise<{ ok: boolean; error?: string; id?: number; verdict?: string }> {
  if (!(LIVE && supabase)) return { ok: true, id: 0 }
  const r = await rpc<{
    ok?: boolean
    error?: string
    id?: number
    verdict?: string
    used_for_order?: number | string | null
    used_kind?: string
  }>('seller_submit_payment', {
    p_store_id: input.storeId,
    p_plan_code: input.planCode,
    p_receipt_url: input.receiptUrl || '',
    p_receipt_text: input.receiptText || '',
    p_note: input.note || '',
    p_card_id: input.cardId ?? null,
    p_auto_check: input.autoCheck ?? {},
  })
  if (r?.ok) return { ok: true, id: r.id, verdict: r.verdict }
  if (r?.error === 'receipt_already_used') {
    const n = r.used_for_order ? String(r.used_for_order) : ''
    return { ok: false, error: n ? t('plan.receiptUsedOrder', { n }) : t('plan.receiptUsedPlan') }
  }
  const map: Record<string, string> = {
    trial_free: t('plan.trialFree'),
    receipt_required: 'Прикрепи фото чека из банка.',
    duplicate_receipt: 'Такой чек уже отправлен — ждём ответа Парвиза.',
    plan_not_found: 'Такого тарифа нет — обновите страницу.',
    forbidden: 'Нет доступа к этому магазину.',
  }
  return { ok: false, error: map[r?.error || ''] || 'Не удалось отправить чек. Попробуйте ещё раз.' }
}

/** Мои чеки за тариф (история для продавца). */
export async function loadMySellerPayments(storeId: number): Promise<SellerPayment[]> {
  if (!(LIVE && supabase)) return []
  const { data } = await supabase.from('seller_payments').select('*').eq('store_id', storeId).order('id', { ascending: false })
  const list = mapRows((data ?? []) as unknown, (row) => ({
    id: Number(row.id ?? 0),
    storeId: Number(row.store_id ?? 0),
    storeName: '',
    planCode: String(row.plan_code ?? ''),
    planName: String(row.plan_code ?? ''),
    amount: Number(row.amount ?? 0),
    days: Number(row.days ?? 0),
    status: String(row.status ?? 'pending') as SellerPayment['status'],
    receiptUrl: String(row.receipt_url ?? ''),
    receiptText: String(row.receipt_text ?? ''),
    note: String(row.note ?? ''),
    reviewNote: String(row.review_note ?? ''),
    createdAt: toDateTimeHuman(row.created_at as string),
    paidUntil: '',
    access: '',
    autoAmount: row.auto_amount == null ? null : Number(row.auto_amount),
    autoStatus: String(row.auto_status ?? ''),
    autoCheck: (row.auto_check && typeof row.auto_check === 'object' ? row.auto_check : {}) as Record<string, unknown>,
    cardId: row.card_id == null ? null : Number(row.card_id),
    subscriptionId: row.subscription_id == null ? null : Number(row.subscription_id),
  }))
  // Чек в закрытом бакете — показываем по временной ссылке (на час).
  return Promise.all(list.map(async (p) => ({ ...p, receiptUrl: await signedReceiptUrl(p.receiptUrl) })))
}

/** История подписок магазина: что купили, когда, до какой даты. */
export interface Subscription {
  id: number
  planCode: string
  planName: string
  amount: number
  days: number
  startsOn: string
  endsOn: string
  source: 'receipt' | 'manual' | 'trial' | 'system' | string
  createdAt: string
}

export async function loadMySubscriptions(storeId: number): Promise<Subscription[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('my_subscriptions', { p_store_id: storeId })
  return mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    planCode: String(row.plan_code ?? ''),
    planName: String(row.plan_name ?? ''),
    amount: Number(row.amount ?? 0),
    days: Number(row.days ?? 0),
    startsOn: toDateDMYHuman(row.starts_on),
    endsOn: toDateDMYHuman(row.ends_on),
    source: String(row.source ?? 'manual'),
    createdAt: toDateTimeHuman(row.created_at as string),
  }))
}

/** Уведомление продавцу: подтвердили чек, отклонили, недоплата, тариф кончается. */
export interface AppNotification {
  id: number
  kind: string
  title: string
  body: string
  storeId: number | null
  read: boolean
  createdAt: string
}

export async function loadMyNotifications(limit = 30): Promise<AppNotification[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('my_notifications', { p_limit: limit })
  return mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    kind: String(row.kind ?? 'info'),
    title: String(row.title ?? ''),
    body: String(row.body ?? ''),
    storeId: row.store_id == null ? null : Number(row.store_id),
    read: Boolean(row.read_at),
    createdAt: toDateTimeHuman(row.created_at as string),
  }))
}

export async function loadUnreadNotifications(): Promise<number> {
  if (!(LIVE && supabase)) return 0
  const n = await rpc<number>('my_unread_notifications')
  return Number(n ?? 0)
}

/** Отметить уведомления прочитанными: конкретные или все. */
export async function markNotificationsRead(ids?: number[]): Promise<number> {
  if (!(LIVE && supabase)) return 0
  const n = await rpc<number>('mark_notifications_read', { p_ids: ids && ids.length ? ids : null })
  return Number(n ?? 0)
}

/** Очистить свои уведомления (кнопка «Очистить» у колокольчика): база не растёт. */
export async function clearMyNotifications(): Promise<number> {
  if (!(LIVE && supabase)) return 0
  const n = await rpc<number>('notifications_clear', { p_all: true })
  return Number(n ?? 0)
}

/** Данные чека для карточки заказа покупателя (без фото и OCR-текста — только цифры). */
export interface OrderReceiptInfo {
  paymentStatus: string
  receipt: {
    id: number
    status: string
    amount: number | null
    expected: number | null
    bank: string
    operation: string | null
    receiptAt: string
    submittedAt: string
    decidedAt: string | null
    note: string
  } | null
}

export async function loadOrderReceiptInfo(orderId: number, email: string, code = ''): Promise<OrderReceiptInfo | null> {
  if (!(LIVE && supabase)) return null
  const r = await rpcResult<Record<string, unknown>>('order_receipt_info', {
    p_order_id: orderId,
    p_email: email,
    p_code: code,
  })
  if (!r.data?.ok) return null
  const s = (r.data.receipt ?? null) as Record<string, unknown> | null
  return {
    paymentStatus: String(r.data.payment_status ?? ''),
    receipt: s
      ? {
          id: Number(s.id ?? 0),
          status: String(s.status ?? 'pending'),
          amount: s.amount == null ? null : Number(s.amount),
          expected: s.expected == null ? null : Number(s.expected),
          bank: String(s.bank ?? ''),
          operation: s.operation == null ? null : String(s.operation),
          receiptAt: toDateTimeHuman(s.receipt_at as string),
          submittedAt: toDateTimeHuman(s.submitted_at as string),
          decidedAt: s.decided_at ? toDateTimeHuman(s.decided_at as string) : null,
          note: String(s.note ?? ''),
        }
      : null,
  }
}

/** Ручная выдача доступа: магазин → тариф → до какой даты. */
export async function adminGrantAccess(
  storeId: number,
  planCode: string,
  until: string,
  note = '',
): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string }>('admin_grant_access', {
    p_store_id: storeId,
    p_plan_code: planCode,
    p_until: fromDateDMY(until),
    p_note: note,
  })
  if (r?.ok) {
    bustCache('stores', 'chain')
    return { ok: true }
  }
  if (r?.error === 'forbidden') return { ok: false, error: FORBIDDEN_HINT }
  return { ok: false, error: r?.error || 'grant_failed' }
}

/** Автопауза: просроченные магазины уходят в «Паузу». Возвращает, сколько закрыто. */
export async function runStoreAutopause(): Promise<number> {
  if (!(LIVE && supabase)) return 0
  const r = await rpc<number>('run_store_autopause')
  return Number(r ?? 0)
}

/** Каталог платформы: добавить/изменить категорию или подкатегорию. */
export async function adminSaveCategory(input: {
  slug: string
  name: string
  icon?: string
  parentSlug?: string | null
  sort?: number
  active?: boolean
}): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string }>('admin_save_category', {
    // пустой адрес — сервер соберёт его сам из названия (translit)
    p_slug: input.slug || '',
    p_name: input.name,
    p_icon: input.icon || '🧱',
    p_parent_slug: input.parentSlug || null,
    p_sort: input.sort ?? 0,
    p_active: input.active ?? true,
  })
  if (r?.ok) {
    bustCache('catalog')
    return { ok: true }
  }
  return { ok: false, error: categoryErrorText(r?.error) }
}

export async function adminDeleteCategory(slug: string): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string; products?: number; children?: number }>('admin_delete_category', {
    p_slug: slug,
  })
  if (r?.ok) return { ok: true }
  if (r?.error === 'category_in_use') return { ok: false, error: `В категории ${r.products} товаров — сначала перенеси их.` }
  if (r?.error === 'has_subcategories') return { ok: false, error: `Внутри ${r.children} подкатегорий — сначала удали их.` }
  return { ok: false, error: categoryErrorText(r?.error) }
}

function categoryErrorText(code?: string): string {
  if (!code) return 'Не удалось сохранить категорию.'
  if (code === 'bad_slug') return 'Адрес категории — латиницей: a-z, 0-9, дефис (от 2 символов).'
  if (code === 'bad_name') return 'Название категории — минимум 2 символа.'
  if (code === 'self_parent') return 'Категория не может быть родителем сама себе.'
  if (code === 'parent_not_found') return 'Такой родительской категории нет.'
  if (code === 'forbidden') return FORBIDDEN_HINT
  if (code === 'parent_required') return 'Выберите категорию, внутри которой создаём подкатегорию.'
  if (code === 'no_store') return 'Категории ведёт только Парвиз.'
  return code
}


/** ДД.ММ.ГГГГ / «—» / пусто → YYYY-MM-DD | null (RPC ждёт дату и падал на «—»). */
export function isoDate(value?: string | null): string | null {
  const t = String(value ?? '').trim()
  if (!t || t === '—' || t === '-') return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t
  const dmy = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t)
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

/** Стоимость доставки по умолчанию для магазина (её получают новые товары). */
export async function setStoreDeliveryPrice(storeId: number, price: number): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const { error } = await supabase.rpc('seller_set_delivery_price', { p_store_id: storeId, p_price: Math.max(0, Number(price) || 0) })
  if (error) return { ok: false, error: error.message }
  bustCache('stores', 'chain', 'products:')
  return { ok: true }
}

/** Парвиз: список покупателей (для удаления аккаунта). */
export interface AdminBuyer {
  userId: string
  login: string
  email: string
  phone: string
  fullName: string
  city: string
  orders: number
  total: number
  created: string
}

export async function adminLoadBuyers(): Promise<AdminBuyer[]> {
  if (!(LIVE && supabase)) return []
  const r = await rpc<unknown>('admin_buyers')
  return mapRows(r, (row) => ({
    userId: String(row.user_id ?? ''),
    login: String(row.login ?? ''),
    email: String(row.email ?? ''),
    phone: String(row.phone ?? ''),
    fullName: String(row.full_name ?? ''),
    city: String(row.city ?? ''),
    orders: Number(row.orders_count ?? 0),
    total: Number(row.orders_total ?? 0),
    created: toDateDMYHuman(row.created_at as string),
  }))
}

/** Парвиз: удалить магазин целиком (товары, заказы, чеки, подписки, филиалы). */
export async function adminDeleteStore(id: number): Promise<{ ok: boolean; error?: string; products?: number; orders?: number }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string; products_deleted?: number; orders_deleted?: number }>('admin_delete_store', { p_id: id })
  if (!r) return { ok: false, error: 'Сервер не ответил — проверьте интернет.' }
  if (r.ok === false) {
    const map: Record<string, string> = {
      forbidden: FORBIDDEN_HINT,
      store_not_found: 'Магазин уже удалён — обновите список.',
    }
    return { ok: false, error: map[r.error || ''] || 'Не удалось удалить магазин.' }
  }
  bustCache('stores', 'products:', 'orders')
  return { ok: true, products: Number(r.products_deleted ?? 0), orders: Number(r.orders_deleted ?? 0) }
}

/** Парвиз: удалить покупателя целиком (вход, профиль, уведомления, его заказы). */
export async function adminDeleteBuyer(userId: string): Promise<{ ok: boolean; error?: string; orders?: number }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await adminRpc<{ ok?: boolean; error?: string; orders_deleted?: number }>('admin_delete_buyer', { p_user_id: userId })
  if (!r) return { ok: false, error: 'Сервер не ответил — проверьте интернет.' }
  if (r.ok === false) {
    const map: Record<string, string> = {
      forbidden: FORBIDDEN_HINT,
      buyer_not_found: 'Аккаунт уже удалён — обновите список.',
      not_a_buyer: 'Это не покупатель — аккаунт продавца удалять нельзя.',
      cannot_delete_self: 'Нельзя удалить свой собственный аккаунт.',
    }
    return { ok: false, error: map[r.error || ''] || 'Не удалось удалить покупателя.' }
  }
  bustCache('orders', 'buyers')
  return { ok: true, orders: Number(r.orders_deleted ?? 0) }
}

export async function adminUpdateStore(id: number, patch: Partial<Store>): Promise<void> {
  if (LIVE && supabase) {
    const cur = (await loadStores()).find((s) => s.id === id)
    const r = cur && await adminRpc<{ ok?: boolean; error?: string }>('admin_update_store', {
      p_id: id,
      p_name: patch.name ?? cur.name, p_type: patch.type ?? cur.type, p_city: patch.city ?? cur.city, p_address: patch.address ?? cur.address,
      p_phone: patch.phone ?? cur.phone, p_owner: patch.owner ?? cur.owner, p_emoji: patch.emoji ?? cur.emoji, p_color: patch.color ?? cur.color,
      p_commission: patch.commission ?? cur.commission, p_plan_code: patch.plan ?? cur.plan, p_access: patch.access ?? cur.access,
      p_paid_until: isoDate(patch.paidUntil ?? cur.paidUntil), p_platform_income: patch.platformIncome ?? cur.platformIncome, p_sales_month: patch.salesMonth ?? cur.salesMonth,
    })
    if (!r) throw new Error('Не удалось сохранить магазин. Проверьте интернет и попробуйте ещё раз.')
    if (r.ok === false && r.error) {
      throw new Error(r.error === 'forbidden' ? FORBIDDEN_HINT : 'Не удалось сохранить магазин. Попробуйте ещё раз.')
    }
    bustCache('stores', 'chain', 'products:')
  }
}

export async function adminAddStore(store: { name: string; type: string; city: string; address: string; phone: string; owner: string; emoji: string; color: string; mainCategory: string }): Promise<void> {
  if (LIVE && supabase) await rpc('admin_add_store', store)
}

export async function adminToggleCategory(slug: string, active: boolean): Promise<void> {
  if (LIVE && supabase) {
    await rpc('admin_toggle_category', { p_slug: slug, p_active: active })
    bustCache('catalog')
  }
}

/**
 * Сменить пароль текущему пользователю (нужна активная сессия).
 * Используется и по ссылке из письма (`type=recovery`), и в панели Парвиза —
 * так пароль можно поменять вообще без почты.
 */
export async function changeOwnPassword(newPassword: string): Promise<{ ok: boolean; error?: string }> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error') }
  if (newPassword.length < 6) return { ok: false, error: authErrorMessage('password_too_short') }
  const { error } = await supabase.auth.updateUser({ password: newPassword })
  if (error) return { ok: false, error: authErrorMessage(error.message) }
  return { ok: true }
}

// Сброс пароля по логину — для магазинов/покупателей (Парвиз делает из панели).
// Идёт через Edge Function «admin-users»: она проверяет, что вызывающий —
// super_admin, и меняет пароль официальным Admin API Supabase.
// Старое SQL-RPC было доступно анониму и позволяло угнать любой аккаунт.
export async function adminResetLoginPassword(login: string, newPassword: string): Promise<{ ok: boolean; error?: string; temporaryPassword?: string }> {
  if (LIVE && supabase) {
    try {
      const { data, error } = await supabase.functions.invoke('admin-users', {
        body: { action: 'reset_password', login, password: newPassword || '' },
      })
      if (error && !data) return { ok: false, error: await functionErrorCode(error) }
      if (!data?.ok) return { ok: false, error: authErrorMessage(data?.error || 'reset_password_failed') }
      return { ok: true, temporaryPassword: data.temporary_password }
    } catch (e) {
      return { ok: false, error: await functionErrorCode(e) }
    }
  }
  return { ok: true }
}

export interface AdminAccount {
  id: string
  email: string
  /** Логин (у магазинов `<логин>@bozortj.local`, у владельца — реальная почта). */
  login: string
  full_name: string
  role: string
  store_id: number | null
  store_name: string
  /** Настоящая почта для восстановления пароля (пусто — почты нет). */
  contact_email: string
  created_at: string
  last_sign_in_at: string | null
  email_confirmed: boolean
}

/** Список всех аккаунтов — экран «Пользователи» в панели (как в SmartMaktab). */
export async function adminListAccounts(): Promise<{ ok: boolean; error?: string; accounts: AdminAccount[] }> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error'), accounts: [] }
  try {
    const { data, error } = await supabase.functions.invoke('admin-users', { body: { action: 'list_users' } })
    if (error && !data) return { ok: false, error: await functionErrorCode(error), accounts: [] }
    if (!data?.ok) return { ok: false, error: authErrorMessage(data?.error || 'list_users_failed'), accounts: [] }
    const list = Array.isArray(data.users) ? (data.users as AdminAccount[]) : []
    return { ok: true, accounts: list }
  } catch (e) {
    return { ok: false, error: await functionErrorCode(e), accounts: [] }
  }
}

/**
 * Новый пароль для любого аккаунта по его id (или логину).
 * Как `managerResetPassword` в SmartMaktab: Admin API, без писем,
 * пустой пароль → сервер сгенерирует временный и вернёт его.
 */
export async function adminResetAccountPassword(
  target: { userId?: string; login?: string },
  newPassword = '',
): Promise<{ ok: boolean; error?: string; temporaryPassword?: string; login?: string }> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error') }
  try {
    const { data, error } = await supabase.functions.invoke('admin-users', {
      body: { action: 'reset_password', user_id: target.userId || '', login: target.login || '', password: newPassword },
    })
    if (error && !data) return { ok: false, error: await functionErrorCode(error) }
    if (!data?.ok) return { ok: false, error: authErrorMessage(data?.error || 'reset_password_failed') }
    return { ok: true, temporaryPassword: data.temporary_password, login: data.login }
  } catch (e) {
    return { ok: false, error: await functionErrorCode(e) }
  }
}

// ============ «Забыли пароль?» в окне входа ============

/** Куда ушёл сброс: письмо на почту или заявка владельцу. */
export type ResetChannel = 'email' | 'owner'

export interface ResetResult {
  ok: boolean
  channel?: ResetChannel
  login?: string
  /** Куда ушло письмо, замаскировано: `p***z@gmail.com`. */
  emailMasked?: string
  /** Причина, по которой письмо не ушло (сброс всё равно принят). */
  reason?: string
  error?: string
}

/**
 * Кнопка «Забыли пароль?» — как `requestPasswordRecovery` в SmartMaktab.
 * Сервер сам решает: есть настоящая почта → шлёт ссылку,
 * нет почты → ставит заявку владельцу. Писем клиент не видит.
 */
export async function requestPasswordReset(
  login: string,
  page: 'parviz' | 'seller' | 'shop' = 'parviz',
): Promise<ResetResult> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error') }
  try {
    const { data, error } = await supabase.functions.invoke('password-reset', {
      body: { action: 'request', login, page },
    })
    if (error && !data) return { ok: false, error: await functionErrorCode(error) }
    if (!data?.ok) return { ok: false, error: authErrorMessage(data?.error || 'reset_password_failed') }
    return {
      ok: true,
      channel: data.channel === 'email' ? 'email' : 'owner',
      login: data.login || login,
      emailMasked: data.email_masked || '',
      reason: data.reason || '',
    }
  } catch (e) {
    return { ok: false, error: await functionErrorCode(e) }
  }
}

export interface ResetRequestRow {
  id: number
  login: string
  user_id: string | null
  contact_email: string
  channel: string
  note: string
  status: string
  created_at: string
}

/** Заявки «сбросьте мне пароль» — только для владельца платформы. */
export async function adminPendingResetRequests(): Promise<ResetRequestRow[]> {
  if (!supabase) return []
  try {
    const { data, error } = await supabase.functions.invoke('admin-users', { body: { action: 'pending_requests' } })
    if (error && !data) return []
    return Array.isArray(data?.requests) ? (data.requests as ResetRequestRow[]) : []
  } catch {
    return []
  }
}

/**
 * Привязать настоящую почту к аккаунту — тогда «Забыли пароль?» присылает
 * ссылку. Пустая строка — убрать почту.
 */
export async function adminSetContactEmail(
  target: { userId?: string; login?: string },
  email: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!supabase) return { ok: false, error: authErrorMessage('network_error') }
  try {
    const { data, error } = await supabase.functions.invoke('admin-users', {
      body: { action: 'set_contact_email', user_id: target.userId || '', login: target.login || '', contact_email: email },
    })
    if (error && !data) return { ok: false, error: await functionErrorCode(error) }
    if (!data?.ok) return { ok: false, error: authErrorMessage(data?.error || 'contact_email_failed') }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: await functionErrorCode(e) }
  }
}

export async function adminAssignSeller(login: string, storeId: number, role = 'seller'): Promise<{ ok: boolean; error?: string }> {
  if (LIVE && supabase) {
    const r = await rpc<{ ok: boolean; error?: string }>('admin_assign_seller_by_login', { p_login: login, p_store_id: storeId, p_role: role })
    if (r) return { ok: !!r.ok, error: r.error ? authErrorMessage(r.error) : undefined }
    return { ok: false, error: authErrorMessage('forbidden') }
  }
  return { ok: true }
}

export async function adminReviewPayment(submissionId: number, action: 'approve' | 'reject' | 'wait', note = ''): Promise<{ ok: boolean; error?: string }> {
  if (LIVE && supabase) {
    const r = await rpc<{ ok: boolean; error?: string }>('review_payment', { p_submission_id: submissionId, p_action: action, p_note: note })
    if (r) return r
  }
  return { ok: true }
}

// ============ Утилитное ============

export { load, save, PREFIX }

// ============ Отзывы о товарах (этап 2) ============
//
// Писать отзыв может только тот, кто реально получил этот товар: проверка
// «заказ доставлен + товар в заказе + почта покупателя» живёт на сервере
// (add_product_review). Клиент лишь показывает форму и список.

export interface ProductReview {
  id: number
  productId?: number
  productName?: string
  rating: number
  text: string
  reply?: string | null
  createdAt: string
  author: string
  mine?: boolean
}

export async function loadProductReviews(productId: number, limit = 5): Promise<ProductReview[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('product_reviews', { p_product_id: productId, p_limit: limit })
  return mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    rating: Number(row.rating ?? 0),
    text: String(row.text ?? ''),
    reply: row.reply == null ? null : String(row.reply),
    createdAt: toDateTimeHuman(row.created_at as string),
    author: String(row.author ?? 'Покупатель'),
    mine: Boolean(row.mine),
  }))
}

export async function addProductReview(
  productId: number,
  rating: number,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string }>('add_product_review', {
    p_product_id: productId,
    p_rating: rating,
    p_text: text,
  })
  if (r?.ok) {
    // рейтинг и число отзывов товара изменились — сбрасываем кэш каталога
    bustCache('products:')
    return { ok: true }
  }
  const map: Record<string, string> = {
    auth_required: 'Войдите в аккаунт, чтобы оставить отзыв.',
    not_bought: 'Отзыв можно оставить только после получения товара — оформите и получите заказ.',
    rating_required: 'Поставьте оценку от 1 до 5.',
    too_many: 'Слишком много отзывов подряд — подождите 10 минут.',
    product_not_found: 'Такого товара больше нет.',
  }
  return { ok: false, error: map[r?.error || ''] || 'Не удалось сохранить отзыв.' }
}

export async function loadSellerReviews(limit = 30): Promise<ProductReview[]> {
  if (!(LIVE && supabase)) return []
  const rows = await rpc<unknown>('seller_product_reviews', { p_limit: limit })
  return mapRows(rows, (row) => ({
    id: Number(row.id ?? 0),
    productId: Number(row.product_id ?? 0),
    productName: String(row.product_name ?? ''),
    rating: Number(row.rating ?? 0),
    text: String(row.text ?? ''),
    reply: row.reply == null ? null : String(row.reply),
    createdAt: toDateTimeHuman(row.created_at as string),
    author: String(row.author ?? 'Покупатель'),
  }))
}

export async function replySellerReview(reviewId: number, reply: string): Promise<{ ok: boolean; error?: string }> {
  if (!(LIVE && supabase)) return { ok: true }
  const r = await rpc<{ ok?: boolean; error?: string }>('seller_reply_review', {
    p_review_id: reviewId,
    p_reply: reply,
  })
  if (r?.ok) return { ok: true }
  return { ok: false, error: r?.error || 'Не удалось отправить ответ.' }
}
