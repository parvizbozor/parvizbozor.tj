// Генератор seed-миграции из data.ts (использует strip-types Node 22).
import { SEED_STORES, SEED_PRODUCTS } from '../src/data.ts'

function q(v) {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return "'" + String(v).replace(/'/g, "''") + "'"
}

// Преобразует 'DD.MM.YYYY' или '—' в 'YYYY-MM-DD' или null (для дат type=date)
function dq(v) {
  if (!v || v === '—') return 'null'
  const m = String(v).match(/(\d{2})\.(\d{2})\.(\d{4})/)
  if (m) return `'${m[3]}-${m[2]}-${m[1]}'`
  return q(v)
}

let sql = ''
sql += '-- ============================================================\n'
sql += '-- BozorTJ · 003_seed — seed магазинов и товаров\n'
sql += '-- ============================================================\n\n'

// Магазины
sql += '-- Магазины и услуги\n'
sql += 'insert into public.stores (id, name, type, main_category, city, address, phone, owner, emoji, color, rating, commission_percent, plan_code, access_status, paid_until, last_payment, joined, platform_income, sales_month) values\n'
const storeRows = SEED_STORES.map((s) =>
  `  (${s.id}, ${q(s.name)}, ${q(s.type)}, ${q(s.mainCategory)}, ${q(s.city)}, ${q(s.address)}, ${q(s.phone)}, ${q(s.owner)}, ${q(s.emoji)}, ${q(s.color)}, ${s.rating}, ${s.commission}, ${q(s.plan)}, ${q(s.access)}, ${dq(s.paidUntil)}, ${dq(s.lastPayment)}, ${q(s.joined)}, ${s.platformIncome}, ${s.salesMonth})`
).join(',\n')
sql += storeRows + '\n'
sql += 'on conflict (id) do update set name = excluded.name, access_status = excluded.access_status, updated_at = now();\n\n'

// Товары
sql += '-- Товары\n'
sql += 'insert into public.products (id, store_id, name, brand, sku, category, price, discount, discount_end, stock, image, images, rating, reviews, sales, description, specs, active, is_new) values\n'
const prodRows = SEED_PRODUCTS.map((p) => {
  const specs = JSON.stringify(p.specs || {}).replace(/'/g, "''")
  const images = JSON.stringify(p.images || []).replace(/'/g, "''")
  return `  (${p.id}, ${p.storeId}, ${q(p.name)}, ${q(p.brand)}, ${q(p.sku)}, ${q(p.category)}, ${p.price}, ${p.discount}, ${q(p.discountEnd)}, ${p.stock}, ${q(p.image)}, '${images}', ${p.rating}, ${p.reviews}, ${p.sales}, ${q(p.description)}, '${specs}', ${p.active ? 'true' : 'false'}, ${p.is_new ? 'true' : 'false'})`
}).join(',\n')
sql += prodRows + '\n'
sql += 'on conflict (id) do update set name = excluded.name, stock = excluded.stock, updated_at = now();\n'

console.log(sql)
