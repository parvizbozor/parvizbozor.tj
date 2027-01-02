// BozorTJ · слой преобразования: строка базы → объект приложения.
//
// Зачем: в Postgres/Supabase поля в snake_case (`access_status`, `plan_code`,
// `store_id`, `paid_until`), а весь интерфейс написан в camelCase (`access`,
// `plan`, `storeId`, `paidUntil`). Раньше строки отдавались как есть
// (`select<Store>('stores','*')`), поэтому в LIVE-режиме все поля были
// undefined — из-за этого не работал раздел «🏪 Магазины и услуги»
// и пустыми были «Оплаты и подписки».
//
// Здесь единственное место, где эти имена встречаются. Модуль без зависимостей
// от Vite и Supabase, чтобы его проверял scripts/test-registration.mjs.

import type { Category, DemoOrder, Product, Promo, Store, Zone } from '../data'

type Row = Record<string, any>

function text(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback
  return String(value)
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function bool(value: unknown, fallback = false): boolean {
  if (value === null || value === undefined) return fallback
  return Boolean(value)
}

function strArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((x) => String(x)).filter(Boolean)
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) return parsed.map((x) => String(x))
    } catch {
      return [value]
    }
    return [value]
  }
  return []
}

function strRecord(value: unknown): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value as Row).map(([k, v]) => [k, text(v)]))
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object') return strRecord(parsed)
    } catch {
      return {}
    }
  }
  return {}
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

/** `2027-09-01` / `01.09.2027` → `01.09.2027` (пусто → `—`). */
export function toDateDMY(value: unknown, empty = '—'): string {
  if (value === null || value === undefined || value === '') return empty
  if (value instanceof Date) {
    const d = value
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`
  }
  const raw = String(value).trim()
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`
  return raw
}

/** `01.09.2027` → `2027-09-01` (для RPC, которые ждут настоящую дату). */
export function fromDateDMY(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  const dmy = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  return null
}

/** `2027-09-01T14:20:00Z` → `01.09.2027, 14:20` (для списка заказов). */
export function toDateTimeHuman(value: unknown, empty = '—'): string {
  if (!value) return empty
  const raw = String(value)
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return toDateDMY(value, empty)
  const day = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${day}, ${time}`
}

/** `2026-12` / `2026-12-29` → `дек 2026`. */
export function toMonthHuman(value: unknown): string {
  const raw = String(value ?? '').trim()
  const iso = raw.match(/^(\d{4})-(\d{2})/)
  if (!iso) return raw
  return `${MONTHS[Number(iso[2]) - 1] || ''} ${iso[1]}`
}

// ============ Каталог ============

export function toCategory(row: Row): Category {
  return {
    slug: text(row.slug ?? row.category_slug),
    name: text(row.name),
    icon: text(row.icon, '🧱'),
    active: row.active === undefined ? true : bool(row.active, true),
    parentSlug: row.parent_slug ? String(row.parent_slug) : undefined,
    sort: num(row.sort, 0),
  } as Category
}

export function toPromo(row: Row): Promo {
  return {
    id: num(row.id),
    code: text(row.code),
    percent: num(row.percent),
    description: text(row.description),
    expires: toDateDMY(row.expires, ''),
    used: num(row.used),
    active: bool(row.active, true),
  }
}

export function toZone(row: Row): Zone {
  return {
    id: num(row.id),
    city: text(row.city),
    cost: num(row.cost),
    freeFrom: row.free_from === null || row.free_from === undefined ? null : num(row.free_from),
    days: text(row.days),
  }
}

export interface PlanInfo {
  code: string
  name: string
  price: number
  period: string
  isTrial: boolean
  sort: number
}

export function toPlan(row: Row): PlanInfo {
  return {
    code: text(row.code),
    name: text(row.name),
    price: num(row.price),
    period: text(row.period),
    isTrial: bool(row.is_trial),
    sort: num(row.sort, 0),
  }
}

// ============ Магазин ============

/**
 * Строка `stores` → `Store`.
 * `plans` — справочник тарифов (`code → price`), чтобы подставить `planPrice`.
 */
export function toStore(row: Row, plans: Map<string, number> = new Map()): Store {
  const planCode = text(row.plan_code ?? row.plan)
  return {
    id: num(row.id),
    name: text(row.name),
    type: (text(row.type, 'shop') === 'service' ? 'service' : 'shop'),
    mainCategory: text(row.main_category ?? row.mainCategory),
    city: text(row.city),
    address: text(row.address),
    phone: text(row.phone),
    owner: text(row.owner),
    emoji: text(row.emoji, '🏪'),
    color: text(row.color, '#2563eb'),
    rating: num(row.rating, 5),
    commission: num(row.commission_percent ?? row.commission, 5),
    plan: planCode,
    planPrice: num(row.plan_price, plans.get(planCode) ?? 0),
    access: text(row.access_status ?? row.access, 'pending') as Store['access'],
    paidUntil: toDateDMY(row.paid_until ?? row.paidUntil),
    lastPayment: toDateDMY(row.last_payment ?? row.lastPayment),
    joined: toDateDMY(row.joined ?? row.created_at, '—'),
    platformIncome: num(row.platform_income ?? row.platformIncome),
    salesMonth: num(row.sales_month ?? row.salesMonth),
    deliveryPrice: num(row.delivery_price ?? row.deliveryPrice),
    // Филиалы (этап 3): головной магазин → parentId = null.
    parentId: row.parent_id === null || row.parent_id === undefined ? null : num(row.parent_id),
    isBranch: bool(row.is_branch),
    lat: row.lat === null || row.lat === undefined ? null : num(row.lat),
    lon: row.lon === null || row.lon === undefined ? null : num(row.lon),
    settlementId: row.settlement_id === null || row.settlement_id === undefined ? null : num(row.settlement_id),
    region: text(row.region) || null,
    district: text(row.district) || null,
    settlement: text(row.settlement) || null,
    showBranches: bool(row.show_branches),
    acceptBranchOrders: bool(row.accept_branch_orders),
    workHours: text(row.work_hours),
    whatsapp: text(row.whatsapp_phone ?? row.whatsapp) || text(row.phone),
    facebook: text(row.facebook_url ?? row.facebook),
    instagram: text(row.instagram_url ?? row.instagram),
  }
}

// ============ Товар ============

export function toProduct(row: Row): Product {
  const images = strArray(row.images)
  const image = text(row.image) || images[0] || ''
  return {
    id: num(row.id),
    name: text(row.name),
    brand: text(row.brand),
    sku: text(row.sku),
    category: text(row.category),
    storeId: num(row.store_id ?? row.storeId),
    price: num(row.price),
    costPrice: num(row.cost_price ?? row.costPrice),
    deliveryPrice: num(row.delivery_price ?? row.deliveryPrice),
    discount: num(row.discount),
    discountEnd: row.discount_end ? toDateDMY(row.discount_end) : (row.discountEnd ? String(row.discountEnd) : undefined),
    stock: num(row.stock),
    image,
    images: images.length ? images : image ? [image] : [],
    rating: num(row.rating, 5),
    reviews: num(row.reviews),
    sales: num(row.sales),
    description: text(row.description),
    specs: strRecord(row.specs),
    active: bool(row.active, true),
    is_new: bool(row.is_new ?? row.isNew),
  }
}

// ============ Заказ ============

export function toOrder(row: Row): DemoOrder {
  const items = Array.isArray(row.items)
    ? row.items.map((item: Row) => ({
        productId: num(item.productId ?? item.product_id ?? item.id),
        name: text(item.name),
        qty: num(item.qty ?? item.quantity, 1),
        price: num(item.price),
      }))
    : []
  return {
    id: num(row.id),
    number: num(row.number),
    store_id: num(row.store_id ?? row.storeId),
    customer: text(row.customer_name ?? row.customer),
    phone: text(row.phone),
    city: text(row.city),
    address: text(row.address),
    items,
    subtotal: num(row.subtotal),
    delivery: num(row.delivery),
    discount: num(row.discount),
    promo: row.promo ? String(row.promo) : undefined,
    total: num(row.total),
    paymentMethod: text(row.payment_method ?? row.paymentMethod, 'cash') as DemoOrder['paymentMethod'],
    paymentStatus: text(row.payment_status ?? row.paymentStatus, 'unpaid') as DemoOrder['paymentStatus'],
    paymentCode: row.payment_code ? String(row.payment_code) : undefined,
    status: text(row.status, 'new') as DemoOrder['status'],
    date: row.date ? String(row.date) : toDateTimeHuman(row.created_at),
    comment: row.comment ? String(row.comment) : undefined,
    email: row.buyer_email ? String(row.buyer_email) : (row.email ? String(row.email) : undefined),
    deliveryInfo: (row.delivery_info ?? row.deliveryInfo ?? undefined) as Record<string, unknown> | undefined,
    acceptedAt: row.accepted_at ? String(row.accepted_at) : undefined,
    deliveredAt: row.delivered_at ? String(row.delivered_at) : undefined,
    etaAt: row.eta_at ? String(row.eta_at) : undefined,
    etaMinutes: row.eta_minutes != null ? num(row.eta_minutes) : undefined,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : undefined,
  }
}

/** Массив строк → массив объектов (null-строки пропускаем). */
export function mapRows<T>(rows: unknown, mapper: (row: Row) => T): T[] {
  if (!Array.isArray(rows)) return []
  return rows.filter((row) => row && typeof row === 'object').map((row) => mapper(row as Row))
}
