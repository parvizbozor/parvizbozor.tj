import { useCallback, useEffect, useState } from 'react'
import { Icon } from './icons'
import { askConfirm } from './components/ask'
import ThemeToggle from './components/theme-toggle'
import type { AccessStatus, Category, DemoOrder, Product, Store } from './data'
import { fmt } from './data'
import { fromDateDMY, toDateDMY } from './lib/mappers'
import * as store from './store'
import { PasswordInput, RecoveryScreen, ResetPasswordPanel, hasCirillic } from './auth-ui'
import { providerLabel } from './lib/receipt'
import { slugify } from './lib/slug'

// Банки и кошельки Таджикистана — подсказки, чтобы быстро завести реквизиты под каждый банк.
const BANK_PRESETS = ['Душанбе Сити', 'Амонатбанк', 'Эсхата', 'Алиф Банк', 'Ориёнбанк', 'Корти Милли', 'Тджулобилкоин']
const WALLET_PRESETS = ['Алиф Моби', 'Душанбе Сити (кошелёк)']

const prettyCardNumber = store.prettyCardNumber
import { NotificationsBell } from './admin'

type ParvizPage = 'dash' | 'stores' | 'buyers' | 'payments' | 'seller-payments' | 'catalog' | 'settings'

interface ParvizProps {
  stores: Store[]
  products: Product[]
  orders: DemoOrder[]
  categories: Category[]
  notify: (m: string) => void
  onLogout: () => void
  onUpdateStore: (id: number, patch: Partial<Store>) => void
  onToggleCategory: (slug: string) => void
  onRefresh: () => void
  onResetLoginPassword: (login: string, newPassword: string) => void
  onAssignSeller: (login: string, storeId: number) => void
  onReviewPayment: (submissionId: number, action: 'approve' | 'reject' | 'wait', note: string) => void
}

const ACCESS_LABELS: Record<AccessStatus, string> = {
  active: 'Доступ активен',
  trial: 'Пробный доступ',
  pending: 'Ждёт одобрения',
  paused: 'Пауза (не оплачено)',
  blocked: 'Заблокирован',
}

const PAGE_TITLES: Record<ParvizPage, { title: string; sub: string }> = {
  dash: { title: '👑 Админ Парвиз · Обзор платформы', sub: 'BozorTJ: все магазины, услуги, доступы и деньги платформы' },
  stores: { title: '🏪 Магазины и услуги', sub: 'Все магазины, услуги и их филиалы. Отсюда даёшь, продлеваешь и отзываешь доступ' },
  buyers: { title: '👥 Покупатели', sub: 'Аккаунты покупателей: сколько заказов сделали. Здесь можно удалить покупателя полностью' },
  payments: { title: '💳 Оплаты и подписки', sub: 'Тарифы, которые видит продавец, и срок оплаты каждого магазина и филиала' },
  'seller-payments': { title: '💳 Оплаты продавцов', sub: 'Чеки продавцов за тариф: подтвердить (продлит доступ) или отклонить. Здесь же — ручная выдача доступа' },
  catalog: { title: '🧱 Каталог платформы', sub: 'Категории и подкатегории, которые видит покупатель: добавить, скрыть, переименовать, удалить' },
  settings: { title: '⚙️ Настройки платформы', sub: 'Как работает доступ магазинов и услуги на BozorTJ' },
}

function fmtDateAdd(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return d.toLocaleDateString('ru-RU')
}

/** `2027-09-30` → `30.09.2027` (дата из RPC). */
function toDateDMYHuman(value: string): string {
  return value ? toDateDMY(value) : '—'
}

function addDaysDMY(value: string, days: number): string {
  if (!value || value === '—') return fmtDateAdd(days)
  const parts = value.split('.').map(Number)
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return fmtDateAdd(days)
  const d = new Date(parts[2], parts[1] - 1, parts[0])
  d.setDate(d.getDate() + days)
  return d.toLocaleDateString('ru-RU')
}

export function ParvizLogin(p: { onLogin: (email: string, password: string) => void }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [reset, setReset] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!login.trim() || !password.trim()) { setMsg({ type: 'err', text: 'Введи логин и пароль.' }); return }
    setBusy(true); setMsg(null)
    try {
      p.onLogin(login.trim(), password)
    } catch {
      setMsg({ type: 'err', text: 'Ошибка. Проверь связь с интернетом.' })
    } finally { setBusy(false) }
  }

  if (reset) {
    return (
      <div className="login-wrap">
        <ResetPasswordPanel page="parviz" defaultLogin={login} onBack={() => setReset(false)} />
      </div>
    )
  }

  return (
    <div className="au">
      <form className="login-card gold" onSubmit={submit}>
        <img className="au-logo" src="./bozortj-icon.png" alt="BozorTJ" />
        <h2>Панель владельца</h2>
        <p>Только ты, Парвиз: магазины, оплата за программу и пароли сотрудников.</p>

        <div className="field">
          <label>Логин или почта</label>
          <input
            type="text"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            placeholder="parviz"
            lang="en"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="username"
          />
        </div>
        {hasCirillic(login) && (
          <div className="login-warn">⚠ Логин пишется латиницей (a-z, 0-9) — тут есть кириллица.</div>
        )}
        <div className="field">
          <label>Пароль</label>
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </div>

        {msg && (
          <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
            {msg.text}
          </div>
        )}

        <button className="btn-primary au-go" type="submit" disabled={busy}>
          {busy ? 'Подождите…' : 'Войти'}
        </button>

        <div className="au-links">
          <button type="button" onClick={() => { setReset(true); setMsg(null) }}>Забыли пароль?</button>
          <button type="button" onClick={() => { window.location.href = './index.html' }}>Другая программа</button>
        </div>

        <div className="demo-note">
          🔑 «Забыли пароль?» пришлёт ссылку на почту владельца
          (<b>parvizbozor.tj@gmail.com</b>) — по ней задашь новый пароль.<br />
          Пароли магазинов и покупателей выдаются в панели: <b>Настройки → «👥 Пользователи»</b>.
        </div>
      </form>
    </div>
  )
}

/** Экран «задайте новый пароль» — открывается по ссылке из письма. */
export function ParvizRecovery(p: {
  errorText?: string
  onSave: (password: string) => Promise<{ ok: boolean; error?: string }>
  onCancel: () => void
}) {
  return <RecoveryScreen errorText={p.errorText} onSave={p.onSave} onCancel={p.onCancel} />
}

export default function Parviz(props: ParvizProps) {
  const [page, setPage] = useState<ParvizPage>('dash')
  const [sideOpen, setSideOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [buyers, setBuyers] = useState<store.AdminBuyer[]>([])
  const { stores, products, orders, categories } = props

  /** «Обновить»: кэш сбрасываем, данные перечитываем — страница не перезагружается. */
  async function reloadNow() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await store.forceRefresh()
      await Promise.resolve(props.onRefresh())
      await loadBuyers()
      props.notify('🔄 Данные обновлены')
    } catch {
      props.notify('⚠️ Не удалось обновить — проверьте интернет')
    } finally {
      setTimeout(() => setRefreshing(false), 500)
    }
  }

  const loadBuyers = useCallback(() => store.adminLoadBuyers().then(setBuyers).catch(() => {}), [])

  useEffect(() => { void loadBuyers() }, [loadBuyers])

  async function removeStore(s: Store) {
    const ok = await askConfirm(`Удалить магазин «${s.name}» навсегда?`, {
      text: 'Вместе с ним из базы исчезнут товары, остатки, заказы, чеки, подписки и филиалы. Отменить нельзя.',
      confirmLabel: 'Да, удалить',
    })
    if (!ok) return
    const r = await store.adminDeleteStore(s.id)
    props.notify(r.ok ? `🗑 Магазин удалён: ${r.products || 0} товаров, ${r.orders || 0} заказов` : `⚠️ ${r.error || 'Не удалось удалить'}`)
    props.onRefresh()
  }

  async function removeBuyer(b: store.AdminBuyer) {
    const ok = await askConfirm(`Удалить покупателя ${b.login || b.email}?`, {
      text: 'Аккаунт входа, профиль, уведомления и его заказы удалятся из базы навсегда.',
      confirmLabel: 'Да, удалить',
    })
    if (!ok) return
    const r = await store.adminDeleteBuyer(b.userId)
    props.notify(r.ok ? `🗑 Покупатель удалён${r.orders ? `, заказов: ${r.orders}` : ''}` : `⚠️ ${r.error || 'Не удалось удалить'}`)
    await loadBuyers()
  }

  const pending = stores.filter((s) => s.access === 'pending')
  const paused = stores.filter((s) => s.access === 'paused')
  const withAccess = stores.filter((s) => s.access === 'active' || s.access === 'trial')
  const platformIncome = stores.reduce((sum, s) => sum + s.platformIncome, 0)
  const attention = stores.filter((s) => s.access === 'pending' || s.access === 'paused' || s.access === 'trial')
  const topIncome = [...stores].filter((s) => s.platformIncome > 0).sort((a, b) => b.platformIncome - a.platformIncome).slice(0, 6)
  const maxIncome = topIncome[0]?.platformIncome || 1

  // ============ Доход магазинов: реальный оборот по завершённым заказам ============
  const DAY = 86_400_000
  const pvDayKey = (date: string) => {
    const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(date || '')
    return m ? new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00`).getTime() : 0
  }
  const pvStoreRev = stores
    .map((s) => {
      const os = orders.filter((o) => o.store_id === s.id && o.status === 'delivered')
      const rev = os.reduce((a, o) => a + o.total, 0)
      const cutoff = Date.now() - 30 * DAY
      const last30 = os.filter((o) => pvDayKey(o.date) >= cutoff).reduce((a, o) => a + o.total, 0)
      return { s, rev, count: os.length, avg: os.length ? rev / os.length : 0, last30 }
    })
    .sort((a, b) => b.rev - a.rev)
  const pvTotalRev = pvStoreRev.reduce((a, x) => a + x.rev, 0)
  const pvTotalOrders = pvStoreRev.reduce((a, x) => a + x.count, 0)
  const pvAvgOrder = pvTotalOrders ? pvTotalRev / pvTotalOrders : 0
  const pvRev30 = pvStoreRev.reduce((a, x) => a + x.last30, 0)
  const pvActiveSellers = pvStoreRev.filter((x) => x.count > 0).length
  const pvRevMax = Math.max(1, ...pvStoreRev.map((x) => x.rev))
  const countByStore = (id: number) => products.filter((p) => p.storeId === id && p.active).length
  const countByCategory = (slug: string) =>
    slug === 'all' ? products.filter((p) => p.active).length : products.filter((p) => p.active && p.category === slug).length

  function prolong(st: Store, days = 30) {
    props.onUpdateStore(st.id, {
      access: 'active',
      paidUntil: addDaysDMY(st.paidUntil, days),
      lastPayment: fmtDateAdd(0),
      platformIncome: st.platformIncome + (st.planPrice > 0 ? st.planPrice : 149),
    })
    props.notify(`💳 ${st.name}: доступ продлён до ${addDaysDMY(st.paidUntil, days)}`)
  }

  function approveWithTrial(st: Store) {
    props.onUpdateStore(st.id, { access: 'trial', plan: 'Пробный 14 дней', planPrice: 0, paidUntil: fmtDateAdd(14) })
    props.notify(`✅ ${st.name} получил пробный доступ на 14 дней`)
  }

  function approvePaid(st: Store) {
    const price = st.planPrice > 0 ? st.planPrice : 149
    props.onUpdateStore(st.id, {
      access: 'active',
      plan: st.planPrice > 0 ? st.plan : 'Месяц',
      planPrice: price,
      paidUntil: fmtDateAdd(30),
      lastPayment: fmtDateAdd(0),
      platformIncome: st.platformIncome + price,
    })
    props.notify(`💰 ${st.name}: оплата ${fmt(price)} с. принята, доступ активен`)
  }

  const nav: { key: ParvizPage; icon: string; label: string; badge?: number }[] = [
    { key: 'dash', icon: '📊', label: 'Обзор' },
    { key: 'stores', icon: '🏪', label: 'Магазины и услуги', badge: pending.length + paused.length || undefined },
    { key: 'buyers', icon: '👥', label: 'Покупатели' },
    { key: 'payments', icon: '💳', label: 'Оплаты и подписки' },
    { key: 'seller-payments', icon: '🧾', label: 'Оплаты продавцов' },
    { key: 'catalog', icon: '🧱', label: 'Каталог' },
    { key: 'settings', icon: '⚙️', label: 'Настройки' },
  ]

  return (
    <div className="admin-shell">
      {sideOpen && <div className="side-backdrop" onClick={() => setSideOpen(false)} />}
      <aside className={`admin-side parviz ${sideOpen ? 'open' : ''}`}>
        <div className="logo"><img className="side-icon" src="./bozortj-icon.png" alt="" />Админ <b>Парвиз</b><small>Владелец платформы BozorTJ</small></div>
        <nav className="side-nav">
          {nav.map((n) => (
            <button key={n.key} className={page === n.key ? 'on' : ''} onClick={() => { setPage(n.key); setSideOpen(false) }}>
              <Icon e={n.icon} /> {n.label}
              {n.badge != null && n.badge > 0 && <span className="cnt">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <div className="side-user">
          <div className="ava" style={{ background: 'linear-gradient(135deg, #f59e0b, #f43f5e)' }}>П</div>
          <div><b>Парвиз</b><span>Главный админ</span></div>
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
            <input placeholder="Поиск магазина или услуги…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button
            className={`btn-view-shop refresh-btn ${refreshing ? 'busy' : ''}`}
            onClick={reloadNow}
            disabled={refreshing}
            title="Перечитать магазины, чеки и заказы без перезагрузки страницы"
          >
            {refreshing ? '⏳ Обновляем…' : '🔄 Обновить'}
          </button>
          <ThemeToggle />
          <NotificationsBell />
        </div>

        {page === 'dash' && (
          <>
            <div className="stat-row">
              <div className="stat-card">
                <div className="ic" style={{ background: '#fef3c7' }}>💰</div>
                <div className="sv">{fmt(platformIncome)} с.</div>
                <div className="sl">Доход платформы за месяц</div>
                <div className="sd">подписки магазинов + комиссии</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#ede9fe' }}>🏪</div>
                <div className="sv">{stores.length}</div>
                <div className="sl">Магазинов и услуг</div>
                <div className="sd">{stores.filter((s) => s.type === 'shop').length} магазинов · {stores.filter((s) => s.type === 'service').length} услуг</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#dcfce7' }}>🔑</div>
                <div className="sv">{withAccess.length}</div>
                <div className="sl">С доступом к программе</div>
                <div className="sd">из них пробных: {stores.filter((s) => s.access === 'trial').length}</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#fee2e2' }}>🔔</div>
                <div className="sv">{pending.length + paused.length}</div>
                <div className="sl">Нужны действия</div>
                <div className={`sd ${pending.length + paused.length > 0 ? 'bad' : ''}`}>
                  {pending.length ? `${pending.length} новых заявок` : paused.length ? `${paused.length} на паузе без оплаты` : 'всё в порядке ✓'}
                </div>
              </div>
            </div>

            <div className="stat-row">
              <div className="stat-card">
                <div className="ic" style={{ background: '#dbeafe' }}>🧱</div>
                <div className="sv">{products.filter((p) => p.active).length}</div>
                <div className="sl">Товаров и услуг в каталоге</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#ffedd5' }}>🛒</div>
                <div className="sv">{orders.length}</div>
                <div className="sl">Заказов на платформе</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#ccfbf1' }}>📈</div>
                <div className="sv">{fmt(stores.reduce((s, x) => s + x.salesMonth, 0))} с.</div>
                <div className="sl">Продажи магазинов за месяц</div>
              </div>
              <div className="stat-card">
                <div className="ic" style={{ background: '#fae8ff' }}>🧭</div>
                <div className="sv">{categories.filter((c) => c.slug !== 'all' && c.active !== false).length}</div>
                <div className="sl">Категорий в каталоге</div>
              </div>
            </div>

            {/* ============ Доход магазинов: оборот по завершённым заказам ============ */}
            <div className="panel ana-panel">
              <h3>🏪 Доход магазинов</h3>
              <div className="panel-sub">Реальный оборот по завершённым заказам (покупатель подтвердил получение)</div>

              <div className="stat-row ana-mini">
                <div className="stat-card"><div className="ic" style={{ background: '#dcfce7' }}>💰</div><div className="sv">{fmt(pvTotalRev)} с.</div><div className="sl">Оборот магазинов всего</div></div>
                <div className="stat-card"><div className="ic" style={{ background: '#dbeafe' }}>📈</div><div className="sv">{fmt(pvRev30)} с.</div><div className="sl">За последние 30 дней</div></div>
                <div className="stat-card"><div className="ic" style={{ background: '#ede9fe' }}>🧾</div><div className="sv">{pvAvgOrder > 0 ? fmt(Math.round(pvAvgOrder)) : 0} с.</div><div className="sl">Средний чек платформы</div></div>
                <div className="stat-card"><div className="ic" style={{ background: '#ffedd5' }}>🏪</div><div className="sv">{pvActiveSellers} / {stores.length}</div><div className="sl">Продают / всего</div></div>
              </div>

              {pvStoreRev.filter((x) => x.count > 0).length === 0 && (
                <p className="muted">Пока ни один магазин не завершил заказы — оборот появится после первых «Готово».</p>
              )}
              {pvStoreRev.filter((x) => x.count > 0).slice(0, 8).map((x) => (
                <div className="bar-row" key={x.s.id}>
                  <span className="bl" title={x.s.name}>{x.s.emoji} {x.s.name}</span>
                  <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(5, (x.rev / pvRevMax) * 100)}%` }} /></span>
                  <span className="bv">{fmt(x.rev)} с. · {x.count} зак. · ср. {fmt(Math.round(x.avg))} с. · 30д {fmt(x.last30)} с.</span>
                </div>
              ))}
            </div>

            <div className="dash-grid">
              <div className="panel">
                <h3>🏆 Доход платформы с магазинов</h3>
                <div className="panel-sub">Подписка + комиссия платформы за месяц</div>
                {topIncome.map((s) => (
                  <div className="bar-row" key={s.id}>
                    <span className="bl" title={s.name}>{s.emoji} {s.name}</span>
                    <span className="bt"><span className="bf" style={{ display: 'block', width: `${Math.max(5, (s.platformIncome / maxIncome) * 100)}%` }} /></span>
                    <span className="bv">{fmt(s.platformIncome)} с.</span>
                  </div>
                ))}
                <button className="btn-view-shop" style={{ marginTop: 10 }} onClick={() => setPage('payments')}>Все оплаты и подписки →</button>
              </div>

              <div className="panel">
                <h3>⚠️ Требуют внимания</h3>
                <div className="panel-sub">Заявки, пробные сроки и неоплаченные доступы</div>
                {attention.length === 0 && <p style={{ fontSize: 13, color: '#16a34a', fontWeight: 700 }}>✓ Всё спокойно</p>}
                {attention.map((s) => (
                  <div className="low-item" key={s.id}>
                    <span className="store-ava" style={{ background: `${s.color}26` }}>{s.emoji}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 750, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</div>
                      <div className="muted">{s.city} · до {s.paidUntil}</div>
                    </div>
                    <span className={`pill access-${s.access}`}>{ACCESS_LABELS[s.access]}</span>
                    <button
                      className="act-btn gold"
                      onClick={() => setPage('stores')}
                    >
                      {s.access === 'pending' ? 'Рассмотреть' : 'Продлить 💳'}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel">
              <h3>🏪 Последние магазины и услуги</h3>
              <div className="panel-sub">Кто недавно подключился к платформе BozorTJ</div>
              <table className="tbl">
                <thead><tr><th>Магазин / услуга</th><th>Тип</th><th>Город</th><th>Подключился</th><th>Доступ</th><th /></tr></thead>
                <tbody>
                  {[...stores].slice(-5).reverse().map((s) => (
                    <tr key={s.id}>
                      <td><div className="t-prod"><span className="store-ava" style={{ background: `${s.color}26` }}>{s.emoji}</span><div>{s.name}<small>{s.owner} · {s.phone}</small></div></div></td>
                      <td><span className={`pill ${s.type === 'shop' ? 'accepted' : 'delivering'}`}>{s.type === 'shop' ? '🏪 Магазин' : '🛎️ Услуга'}</span></td>
                      <td className="muted">{s.city}</td>
                      <td className="muted">{s.joined}</td>
                      <td><span className={`pill access-${s.access}`}>{ACCESS_LABELS[s.access]}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {page === 'stores' && (
          <StoresPage
            stores={stores}
            query={query}
            categories={categories}
            countByStore={countByStore}
            notify={props.notify}
            onUpdateStore={props.onUpdateStore}
            onApproveTrial={approveWithTrial}
            onProlong={prolong}
            onRefresh={props.onRefresh}
            onApprovePaid={approvePaid}
            onDeleteStore={removeStore}
          />
        )}

        {page === 'buyers' && (
          <div className="panel">
            <h3>👥 Покупатели</h3>
            <div className="panel-sub">
              Все, кто входил как покупатель. Удаление стирает аккаунт, профиль, уведомления и заказы — из базы тоже.
            </div>
            <table className="tbl">
              <thead>
                <tr><th>Покупатель</th><th>Телефон</th><th>Город</th><th>Заказов</th><th>Сумма</th><th>Регистрация</th><th /></tr>
              </thead>
              <tbody>
                {buyers.map((b) => (
                  <tr key={b.userId}>
                    <td>
                      <b>{b.login || b.email || '—'}</b>
                      <div className="muted" style={{ fontSize: 11 }}>{b.fullName || b.email}</div>
                    </td>
                    <td>{b.phone || '—'}</td>
                    <td className="muted">{b.city || '—'}</td>
                    <td><b>{b.orders}</b></td>
                    <td>{fmt(b.total)} с.</td>
                    <td className="muted">{b.created || '—'}</td>
                    <td>
                      <button className="act-btn danger" onClick={() => removeBuyer(b)}>🗑 Удалить</button>
                    </td>
                  </tr>
                ))}
                {buyers.length === 0 && (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: '#64748b', padding: '22px 0' }}>Покупателей пока нет.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {page === 'payments' && (
          <PaymentsPage
            stores={stores}
            notify={props.notify}
            onProlong={prolong}
            onRefresh={props.onRefresh}
          />
        )}

        {page === 'seller-payments' && (
          <SellerPaymentsPage
            stores={stores}
            notify={props.notify}
            onRefresh={props.onRefresh}
          />
        )}
        {page === 'catalog' && (
          <CatalogPage
            categories={categories}
            products={products}
            countByCategory={countByCategory}
            notify={props.notify}
            onToggleCategory={props.onToggleCategory}
            onRefresh={props.onRefresh}
          />
        )}

        {page === 'settings' && <ParvizSettings notify={props.notify} stores={stores} onResetLoginPassword={props.onResetLoginPassword} onAssignSeller={props.onAssignSeller} />}
      </main>
    </div>
  )
}

/* ---------------- Магазины и услуги ---------------- */

function StoresPage(p: {
  stores: Store[]; query: string; categories: Category[]
  countByStore: (id: number) => number
  notify: (m: string) => void
  onUpdateStore: (id: number, patch: Partial<Store>) => void
  onApproveTrial: (s: Store) => void
  onProlong: (s: Store) => void
  onRefresh: () => void
  onApprovePaid: (s: Store) => void
  onDeleteStore: (s: Store) => void
}) {
  const [typeF, setTypeF] = useState<'all' | Store['type']>('all')
  const [accessF, setAccessF] = useState<'all' | AccessStatus>('all')
  const [card, setCard] = useState<Store | null>(null)
  const catName = (slug: string) => p.categories.find((c) => c.slug === slug)?.name || slug
  const filtered = p.stores.filter((s) =>
    (typeF === 'all' || s.type === typeF) &&
    (accessF === 'all' || s.access === accessF) &&
    (`${s.name} ${s.owner} ${s.phone} ${s.city}`.toLowerCase().includes(p.query.trim().toLowerCase())),
  )
  const counts: Record<string, number> = {}
  for (const s of p.stores) counts[s.access] = (counts[s.access] || 0) + 1

  return (
    <div className="panel">
      <div className="toolbar">
        <div className="chips">
          <button className={`chip-f ${typeF === 'all' ? 'on' : ''}`} onClick={() => setTypeF('all')}>Все</button>
          <button className={`chip-f ${typeF === 'shop' ? 'on' : ''}`} onClick={() => setTypeF('shop')}>🏪 Магазины</button>
          <button className={`chip-f ${typeF === 'service' ? 'on' : ''}`} onClick={() => setTypeF('service')}>🛎️ Услуги</button>
        </div>
        <select value={accessF} onChange={(e) => setAccessF(e.target.value as 'all' | AccessStatus)}>
          <option value="all">Любой доступ</option>
          <option value="active">Активные ({counts.active || 0})</option>
          <option value="trial">Пробные ({counts.trial || 0})</option>
          <option value="pending">Ждут одобрения ({counts.pending || 0})</option>
          <option value="paused">На паузе ({counts.paused || 0})</option>
          <option value="blocked">Заблокированные ({counts.blocked || 0})</option>
        </select>
        <span style={{ fontSize: 12.5, color: '#64748b', fontWeight: 700 }}>Показано: {filtered.length} из {p.stores.length}</span>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="tbl">
          <thead>
            <tr><th>Магазин / услуга</th><th>Тип и категория</th><th>Город</th><th>Товаров</th><th>Продажи / мес</th><th>Комиссия</th><th>Тариф</th><th>Доступ</th><th>Действия</th></tr>
          </thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.id} style={{ opacity: s.access === 'blocked' ? 0.55 : 1 }}>
                <td>
                  <div className="t-prod">
                    <span className="store-ava" style={{ background: `${s.color}26` }}>{s.parentId ? '🏬' : s.emoji}</span>
                    <div>
                      <button className="link-name" onClick={() => setCard(s)}>{s.name} </button>
                      {s.parentId && <span className="tag-branch">филиал</span>}
                      <small>{s.owner} · {s.phone}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <span className={`pill ${s.type === 'shop' ? 'accepted' : 'delivering'}`}>{s.type === 'shop' ? '🏪 Магазин' : '🛎️ Услуга'}</span>
                  <div className="muted" style={{ marginTop: 3 }}>{catName(s.mainCategory)}</div>
                </td>
                <td className="muted">{s.city}<div style={{ fontSize: 11 }}>{s.address}</div></td>
                <td><b>{p.countByStore(s.id)}</b></td>
                <td><b>{fmt(s.salesMonth)} с.</b></td>
                <td>{s.commission}%</td>
                <td>{s.plan}<div className="muted">{s.planPrice > 0 ? `${fmt(s.planPrice)} с.` : 'бесплатно'}</div></td>
                <td>
                  <span className={`pill access-${s.access}`}>{ACCESS_LABELS[s.access]}</span>
                  <div className="muted" style={{ marginTop: 3 }}>до {s.paidUntil}</div>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', maxWidth: 238 }}>
                    <button className="act-btn" onClick={() => setCard(s)}>📇 Карточка</button>
                    {s.access === 'pending' && (
                      <>
                        <button className="act-btn go" onClick={() => p.onApproveTrial(s)}>✅ Дать доступ</button>
                        <button className="act-btn gold" onClick={() => { p.onApprovePaid(s); p.onRefresh() }}>💰 С оплатой</button>
                      </>
                    )}
                    {(s.access === 'active' || s.access === 'trial') && (
                      <button className="act-btn" onClick={() => { p.onUpdateStore(s.id, { access: 'paused' }); p.notify(`⏸ Доступ ${s.name} поставлен на паузу — товары скрыты из каталога`) }}>⏸ Пауза</button>
                    )}
                    {s.access === 'paused' && (
                      <button className="act-btn go" onClick={() => p.onProlong(s)}>💳 Продлить</button>
                    )}
                    {s.access !== 'blocked' ? (
                      <button className="act-btn warn" onClick={async () => { if (await askConfirm(`Заблокировать ${s.name}?`, { text: 'Магазин потеряет доступ к программе.', confirmLabel: 'Да, заблокировать' })) { p.onUpdateStore(s.id, { access: 'blocked' }); p.notify(`⛔ ${s.name} заблокирован`) } }}>⛔ Блок</button>
                    ) : (
                      <button className="act-btn go" onClick={() => { p.onUpdateStore(s.id, { access: 'trial', paidUntil: fmtDateAdd(14) }); p.notify(`🔓 ${s.name} разблокирован — пробный доступ 14 дней`) }}>🔓 Разблок.</button>
                    )}
                    <button className="act-btn danger" onClick={() => p.onDeleteStore(s)}>🗑 Удалить</button>
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={9} style={{ textAlign: 'center', color: '#64748b', padding: '24px 0' }}>Никого не нашлось по этим фильтрам.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginTop: 10 }}>Когда доступ на «Паузе» или «Заблокирован», товары магазина сразу исчезают из каталога покупателя BozorTJ — проверь в магазине.</p>

      {card && (
        <StoreCardModal
          store={card}
          all={p.stores}
          notify={p.notify}
          onClose={() => setCard(null)}
          onUpdate={(patch) => { p.onUpdateStore(card.id, patch); setCard({ ...card, ...patch }); p.onRefresh() }}
          onProlong={() => p.onProlong(card)}
          onDone={() => { setCard(null); p.onRefresh() }}
        />
      )}
    </div>
  )
}

/* Карточка магазина: филиалы, тариф, комиссия, доступ, блокировка. */
function StoreCardModal(p: {
  store: Store
  all: Store[]
  notify: (m: string) => void
  onClose: () => void
  onUpdate: (patch: Partial<Store>) => void
  onProlong: () => void
  onDone: () => void
}) {
  const s = p.store
  const [plans, setPlans] = useState<store.PlanRow[]>([])
  const [form, setForm] = useState({
    name: s.name, owner: s.owner, phone: s.phone, city: s.city, address: s.address,
    commission: s.commission, plan: s.plan, paidUntil: fromDateDMY(s.paidUntil) || '', access: s.access,
  })
  const [grant, setGrant] = useState(false)
  const [saved, setSaved] = useState(false)
  const [subs, setSubs] = useState<store.Subscription[]>([])

  useEffect(() => {
    store.loadPlans().then((rows) => setPlans(rows))
    // История подписок (этап 6): видно, сколько и когда платили.
    store.loadMySubscriptions(s.parentId ?? s.id).then(setSubs).catch(() => setSubs([]))
  }, [s.id, s.parentId])

  const head = s.parentId ? p.all.find((x) => x.id === s.parentId) : null
  const branches = p.all.filter((x) => x.parentId === (s.parentId ?? s.id))

  function save() {
    p.onUpdate({
      name: form.name, owner: form.owner, phone: form.phone, city: form.city, address: form.address,
      commission: Number(form.commission), plan: form.plan,
      paidUntil: form.paidUntil ? toDateDMY(form.paidUntil) : '—',
      access: form.access as AccessStatus,
    })
    setSaved(true)
    p.notify(`✅ «${form.name}» сохранён`)
  }

  return (
    <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2>{s.parentId ? '🏬' : s.emoji} {s.name} <span className={`pill access-${s.access}`} style={{ verticalAlign: 'middle', marginLeft: 6 }}>{ACCESS_LABELS[s.access]}</span></h2>
            <p>
              {s.parentId ? `Филиал магазина «${head?.name || '—'}»` : `Головной магазин · филиалов: ${branches.length}`}
              {' · '}id {s.id} · на BozorTJ с {s.joined}
            </p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Название</label>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="field">
            <label>Владелец</label>
            <input value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} />
          </div>
          <div className="field">
            <label>Телефон</label>
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div className="field">
            <label>Город</label>
            <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
          </div>
          <div className="field">
            <label>Комиссия платформы, %</label>
            <input type="number" value={form.commission} onChange={(e) => setForm({ ...form, commission: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label>Тариф</label>
            <select value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
              {plans.map((pl) => <option key={pl.code} value={pl.code}>{pl.name}</option>)}
              {!plans.some((pl) => pl.code === form.plan) && <option value={form.plan}>{form.plan || '—'}</option>}
            </select>
          </div>
          <div className="field">
            <label>Оплачен до</label>
            <input type="date" value={form.paidUntil} onChange={(e) => setForm({ ...form, paidUntil: e.target.value })} />
          </div>
          <div className="field">
            <label>Доступ</label>
            <select value={form.access} onChange={(e) => setForm({ ...form, access: e.target.value as AccessStatus })}>
              <option value="active">Доступ активен</option>
              <option value="trial">Пробный доступ</option>
              <option value="pending">Ждёт одобрения</option>
              <option value="paused">Пауза (не оплачено)</option>
              <option value="blocked">Заблокирован</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label>Адрес</label>
          <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </div>

        <div className="stat-mini-row">
          <div><span>Товаров</span><b>{s.id ? '—' : '—'}</b></div>
          <div><span>Продажи / мес</span><b>{fmt(s.salesMonth)} с.</b></div>
          <div><span>Доход платформы</span><b>{fmt(s.platformIncome)} с.</b></div>
          <div><span>Последняя оплата</span><b>{s.lastPayment}</b></div>
        </div>

        {branches.length > 0 && (
          <div className="store-card-branches">
            <h4>🏬 Филиалы этой сети</h4>
            {branches.map((b) => (
              <div className="branch-mini" key={b.id}>
                <span>🏬</span>
                <div>
                  <b>{b.name}</b>
                  <small>{b.address || b.city || 'адрес не указан'} · 📞 {b.phone || '—'}</small>
                </div>
                <span className={`pill access-${b.access}`}>{ACCESS_LABELS[b.access]}</span>
              </div>
            ))}
          </div>
        )}

        {subs.length > 0 && (
          <div className="store-card-branches">
            <h4>📚 История подписок</h4>
            {subs.slice(0, 6).map((x) => (
              <div className="branch-mini" key={x.id}>
                <span>{x.source === 'manual' ? '✍️' : '🧾'}</span>
                <div>
                  <b>{x.planName || x.planCode} · {fmt(x.amount)} с. / {x.days} дн.</b>
                  <small>{x.startsOn} → {x.endsOn} · {x.source === 'manual' ? 'выдал Парвиз' : x.source === 'receipt' ? 'по чеку' : x.source}</small>
                </div>
                <span className="pill paid">{x.endsOn}</span>
              </div>
            ))}
          </div>
        )}

        <div className="modal-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button className="btn-cancel" onClick={p.onClose}>Закрыть</button>
          <button className="act-btn go" onClick={() => { p.onProlong(); setSaved(true) }}>💳 Продлить на месяц</button>
          <button className="act-btn" onClick={() => setGrant(true)}>📅 Выдать доступ</button>
          <button
            className="act-btn warn"
            onClick={async () => {
              if (s.access === 'blocked') { p.onUpdate({ access: 'trial', paidUntil: toDateDMY(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)) }); p.notify('🔓 Магазин разблокирован — пробный доступ'); return }
              if (await askConfirm(`Заблокировать «${s.name}»?`, { text: 'Магазин потеряет доступ, товары скроются.', confirmLabel: 'Да, заблокировать' })) {
                p.onUpdate({ access: 'blocked' })
                p.notify('⛔ Магазин заблокирован')
              }
            }}
          >
            {s.access === 'blocked' ? '🔓 Разблокировать' : '⛔ Заблокировать'}
          </button>
          <button className="btn-primary" onClick={save}>{saved ? '✓ Сохранено — ещё раз' : 'Сохранить'}</button>
        </div>

        {grant && (
          <GrantAccessModal
            stores={[s]}
            plans={plans}
            initial={s}
            notify={p.notify}
            onClose={() => setGrant(false)}
            onDone={() => { setGrant(false); p.onDone() }}
          />
        )}
      </div>
    </div>
  )
}

/* ---------------- Оплаты и подписки ---------------- */

function PaymentsPage(p: {
  stores: Store[]
  notify: (m: string) => void
  onProlong: (s: Store) => void
  onRefresh: () => void
}) {
  const [plans, setPlans] = useState<store.PlanRow[]>([])
  const [draft, setDraft] = useState<Record<string, store.PlanRow>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [grant, setGrant] = useState<Store | 'new' | null>(null)
  const [onlyOverdue, setOnlyOverdue] = useState(false)
  const [cards, setCards] = useState<store.PaymentCard[]>([])
  const [cardDraft, setCardDraft] = useState<store.PaymentCard | null>(null)
  const [cardBusy, setCardBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const rows = await store.loadPlans()
    setPlans(rows)
    setDraft(Object.fromEntries(rows.map((r) => [r.code, { ...r, features: [...r.features], limits: { ...r.limits } }])))
    setLoading(false)
  }, [])

  const loadCards = useCallback(() => {
    store.loadPaymentCards().then(setCards)
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => { loadCards() }, [loadCards])

  async function saveCard() {
    if (!cardDraft) return
    setCardBusy(true)
    const r = await store.adminSavePaymentCard(cardDraft)
    setCardBusy(false)
    if (!r.ok) { p.notify('⚠️ ' + (r.error || 'Не удалось сохранить реквизиты')); return }
    p.notify('✅ Реквизиты сохранены — продавцы увидят их при оплате')
    setCardDraft(null)
    loadCards()
  }

  async function removeCard(id: number) {
    const r = await store.adminDeletePaymentCard(id)
    if (!r.ok) { p.notify('⚠️ ' + (r.error || 'Не удалось удалить')); return }
    p.notify('🗑 Реквизиты удалены')
    loadCards()
  }

  function patch(code: string, patchValue: Partial<store.PlanRow>) {
    setDraft((prev) => ({ ...prev, [code]: { ...prev[code], ...patchValue } }))
  }

  async function save(code: string) {
    const d = draft[code]
    if (!d) return
    setBusy(code)
    const r = await store.adminSavePlan(d)
    setBusy('')
    p.notify(r.ok ? `✅ Тариф «${d.name}» сохранён — продавцы увидят новые условия` : '⚠️ ' + (r.error || 'Не удалось сохранить тариф'))
    if (r.ok) { load(); p.onRefresh() }
  }

  const overdue = (s: Store) => {
    const iso = fromDateDMY(s.paidUntil)
    if (!iso) return false
    return iso < new Date().toISOString().slice(0, 10) && (s.access === 'active' || s.access === 'trial')
  }

  const shown = p.stores.filter((s) => (onlyOverdue ? overdue(s) : true))
  const heads = p.stores.filter((s) => !s.parentId)

  return (
    <>
      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>💳 Тарифы платформы</h3>
            <div className="panel-sub">
              Меняй цену, срок и условия — продавцы увидят их в разделе «Мой тариф» сразу.
              Срок в днях используется при продлении доступа.
            </div>
          </div>
          <button className="btn-add" onClick={() => setGrant('new')}>＋ Выдать доступ вручную</button>
        </div>

        {loading ? (
          <div className="muted" style={{ padding: '18px 0' }}>Загружаю тарифы…</div>
        ) : (
          <div className="plan-edit-grid">
            {plans.map((plan) => {
              const d = draft[plan.code] || plan
              return (
                <div className={`plan-edit-card ${plan.isTrial ? 'trial' : ''}`} key={plan.code}>
                  <div className="pec-head">
                    <span className="pec-code">{plan.code}</span>
                    {plan.badge ? <span className="plan-badge">{plan.badge}</span> : null}
                  </div>
                  <div className="field">
                    <label>Название</label>
                    <input value={d.name} onChange={(e) => patch(plan.code, { name: e.target.value })} />
                  </div>
                  <div className="form-grid">
                    <div className="field">
                      <label>Цена, сомони</label>
                      <input type="number" value={d.price} onChange={(e) => patch(plan.code, { price: Number(e.target.value) })} />
                    </div>
                    <div className="field">
                      <label>Срок, дней</label>
                      <input type="number" value={d.days} onChange={(e) => patch(plan.code, { days: Number(e.target.value) })} />
                    </div>
                  </div>
                  <div className="field">
                    <label>Подпись срока</label>
                    <input value={d.period} onChange={(e) => patch(plan.code, { period: e.target.value })} placeholder="каждый месяц / 14 дней" />
                  </div>
                  <div className="form-grid">
                    <div className="field">
                      <label>Лимит товаров</label>
                      <input type="number" value={d.limits.products} onChange={(e) => patch(plan.code, { limits: { ...d.limits, products: Number(e.target.value) } })} />
                    </div>
                    <div className="field">
                      <label>Лимит филиалов</label>
                      <input type="number" value={d.limits.branches} onChange={(e) => patch(plan.code, { limits: { ...d.limits, branches: Number(e.target.value) } })} />
                    </div>
                  </div>
                  <div className="field">
                    <label>Условия (по одной строке)</label>
                    <textarea
                      rows={3}
                      value={d.features.join('\n')}
                      onChange={(e) => patch(plan.code, { features: e.target.value.split('\n') })}
                    />
                  </div>
                  <div className="field">
                    <label>Плашка</label>
                    <input value={d.badge} onChange={(e) => patch(plan.code, { badge: e.target.value })} placeholder="Выгодно / Лучший выбор" />
                  </div>
                  <button className="btn-primary" style={{ width: '100%' }} disabled={busy === plan.code} onClick={() => save(plan.code)}>
                    {busy === plan.code ? 'Сохраняю…' : 'Сохранить тариф'}
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>🏦 Реквизиты для оплаты</h3>
            <div className="panel-sub">
              Куда продавец переводит деньги за тариф. Эти карточки видит продавец в окне «Продлить» —
              он копирует номер и присылает чек.
            </div>
          </div>
          <button className="btn-add" onClick={() => setCardDraft({ id: 0, title: '', bank: '', cardNumber: '', holder: '', phone: '', note: '', active: true, sort: cards.length })}>
            ＋ Добавить реквизиты
          </button>
        </div>

        {cards.length === 0 ? (
          <div className="empty-hint">
            Реквизитов пока нет — продавцу некуда платить. Добавь карту или кошелёк, и окно оплаты сразу наполнится.
          </div>
        ) : (
          <div className="pay-cards admin">
            {cards.map((c) => (
              <div className={`pay-card ${c.active ? '' : 'off'}`} key={c.id}>
                <span className="pc-ic">💳</span>
                <span className="pc-main">
                  <b>{c.title}</b>
                  <small>{c.cardNumber ? prettyCardNumber(c.cardNumber) : c.phone}{c.holder ? ` · ${c.holder}` : ''}</small>
                  {c.note && <small className="pc-note">{c.note}</small>}
                </span>
                <span className="pc-actions">
                  <button className="icon-btn" title="Изменить" onClick={() => setCardDraft({ ...c })}>✏️</button>
                  <button className="icon-btn" title="Удалить" onClick={() => removeCard(c.id)}>🗑</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>🏪 Магазины, филиалы и сроки оплаты</h3>
            <div className="panel-sub">
              Всего {p.stores.length} ({heads.length} магазинов и {p.stores.length - heads.length} филиалов) ·
              платных тарифов: {p.stores.filter((s) => s.planPrice > 0).length} ·
              доход платформы: <b>{fmt(p.stores.reduce((sum, s) => sum + s.platformIncome, 0))} с.</b>
            </div>
          </div>
          <button className={`chip-f ${onlyOverdue ? 'on' : ''}`} onClick={() => setOnlyOverdue((v) => !v)}>
            ⏰ Только просроченные
          </button>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>Магазин / филиал</th><th>Тариф</th><th>Оплачен до</th><th>Последняя оплата</th><th>Сумма</th><th>Доступ</th><th>Действие</th></tr></thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id} style={{ opacity: s.access === 'blocked' ? 0.55 : 1 }}>
                  <td>
                    <div className="t-prod">
                      <span className="store-ava" style={{ background: `${s.color}26` }}>{s.emoji}</span>
                      <div>
                        {s.parentId ? '🏬 ' : ''}{s.name}
                        <small>{s.parentId ? 'филиал · ' : ''}{s.city}{s.owner ? ` · ${s.owner}` : ''}</small>
                      </div>
                    </div>
                  </td>
                  <td>{s.plan}<div className="muted">{s.planPrice > 0 ? `${fmt(s.planPrice)} с.` : 'бесплатно'}</div></td>
                  <td>
                    <b style={{ color: overdue(s) ? '#dc2626' : undefined }}>{s.paidUntil}</b>
                    {overdue(s) && <div className="muted" style={{ color: '#dc2626', fontWeight: 700 }}>просрочено</div>}
                  </td>
                  <td className="muted">{s.lastPayment}</td>
                  <td><b>{s.planPrice > 0 ? `${fmt(s.planPrice)} с.` : '—'}</b></td>
                  <td><span className={`pill access-${s.access}`}>{ACCESS_LABELS[s.access]}</span></td>
                  <td>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      <button className="act-btn go" onClick={() => setGrant(s)}>📅 Выдать доступ</button>
                      <button className="act-btn" onClick={() => p.onProlong(s)}>💳 +30 дней</button>
                    </div>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: '#64748b', padding: '24px 0' }}>Магазинов пока нет — их создают сами продавцы при регистрации.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          «Выдать доступ» ставит тариф и дату оплаты вручную и фиксирует это в истории оплат.
          Если срок прошёл, магазин автоматически уходит в «Паузу» — товары скрываются из каталога.
        </p>
      </div>

      {cardDraft && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setCardDraft(null)}>
          <div className="modal sm">
            <div className="modal-head">
              <div>
                <h2>{cardDraft.id ? '✏️ Изменить реквизиты' : '🏦 Новые реквизиты'}</h2>
                <p>Продавец увидит название, номер и примечание. Номер хранится без пробелов.</p>
              </div>
              <button className="x-btn" onClick={() => setCardDraft(null)}>✕</button>
            </div>
            <div className="field">
              <label>Название</label>
              <input value={cardDraft.title} onChange={(e) => setCardDraft({ ...cardDraft, title: e.target.value })} placeholder="Карта Душанбе Сити" />
            </div>
            <div className="flags-row" style={{ border: 'none', padding: 0, flexWrap: 'wrap', gap: 6 }}>
              {BANK_PRESETS.map((bank) => (
                <button
                  key={bank}
                  type="button"
                  className={`chip-f ${cardDraft.bank === bank ? 'on' : ''}`}
                  onClick={() => setCardDraft({
                    ...cardDraft,
                    bank,
                    title: cardDraft.title?.trim() ? cardDraft.title : `Карта ${bank}`,
                  })}
                >
                  {bank}
                </button>
              ))}
              {WALLET_PRESETS.map((bank) => (
                <button
                  key={bank}
                  type="button"
                  className={`chip-f ${cardDraft.bank === bank ? 'on' : ''}`}
                  onClick={() => setCardDraft({
                    ...cardDraft,
                    bank,
                    title: cardDraft.title?.trim() ? cardDraft.title : `Кошелёк ${bank}`,
                  })}
                >
                  💰 {bank}
                </button>
              ))}
            </div>
            <div className="form-grid">
              <div className="field">
                <label>Банк / сервис</label>
                <input value={cardDraft.bank} onChange={(e) => setCardDraft({ ...cardDraft, bank: e.target.value })} placeholder="Душанбе Сити" />
              </div>
              <div className="field">
                <label>Номер карты</label>
                <input value={cardDraft.cardNumber} onChange={(e) => setCardDraft({ ...cardDraft, cardNumber: e.target.value })} placeholder="5100224041234567" inputMode="numeric" />
              </div>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>Телефон кошелька</label>
                <input value={cardDraft.phone} onChange={(e) => setCardDraft({ ...cardDraft, phone: e.target.value })} placeholder="+992 90 000 00 00" inputMode="tel" />
              </div>
              <div className="field">
                <label>Владелец</label>
                <input value={cardDraft.holder} onChange={(e) => setCardDraft({ ...cardDraft, holder: e.target.value })} placeholder="ПАРВИЗ Б." />
              </div>
            </div>
            <div className="field">
              <label>Примечание</label>
              <input value={cardDraft.note} onChange={(e) => setCardDraft({ ...cardDraft, note: e.target.value })} placeholder="комиссия банка за счёт отправителя" />
            </div>
            <label className="check-row">
              <input type="checkbox" checked={cardDraft.active} onChange={(e) => setCardDraft({ ...cardDraft, active: e.target.checked })} />
              Показывать продавцам
            </label>
            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setCardDraft(null)}>Отмена</button>
              <button className="btn-primary" disabled={cardBusy} onClick={saveCard}>{cardBusy ? 'Сохраняю…' : 'Сохранить'}</button>
            </div>
          </div>
        </div>
      )}

      {grant && (
        <GrantAccessModal
          stores={p.stores}
          plans={plans}
          initial={grant === 'new' ? null : grant}
          onClose={() => setGrant(null)}
          onDone={() => { setGrant(null); load(); p.onRefresh() }}
          notify={p.notify}
        />
      )}
    </>
  )
}

/* Ручная выдача доступа: магазин → тариф → до какой даты. */
function GrantAccessModal(p: {
  stores: Store[]
  plans: store.PlanRow[]
  initial: Store | null
  notify: (m: string) => void
  onClose: () => void
  onDone: () => void
}) {
  const [storeId, setStoreId] = useState<number>(p.initial?.id ?? p.stores[0]?.id ?? 0)
  const [query, setQuery] = useState('')
  const [planCode, setPlanCode] = useState<string>(p.initial?.plan || p.plans[1]?.code || p.plans[0]?.code || 'month')
  const plan = p.plans.find((x) => x.code === planCode)
  const today = new Date()
  const plus = new Date(today.getTime() + (plan?.days ?? 30) * 86400000)
  const [until, setUntil] = useState<string>(plus.toISOString().slice(0, 10))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Быстрый поиск нужного магазина или филиала: по названию, городу и id.
  const q = query.trim().toLowerCase()
  const found = p.stores.filter((s) => !q
    || `${s.name} ${s.city} ${s.id} ${s.owner}`.toLowerCase().includes(q))
  const visibleStores = q ? found : p.stores

  async function submit() {
    if (!storeId) return setError('Выбери магазин.')
    setBusy(true)
    const r = await store.adminGrantAccess(storeId, planCode, until, note)
    setBusy(false)
    if (!r.ok) return setError(r.error || 'Не удалось выдать доступ')
    p.notify(`✅ Доступ выдан до ${toDateDMYHuman(until)}`)
    p.onDone()
  }

  return (
    <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal sm">
        <div className="modal-head">
          <div>
            <h2>📅 Выдать доступ вручную</h2>
            <p>Магазин → тариф → до какой даты. Запись попадёт в историю оплат продавцов.</p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>

        <div className="field">
          <label>Магазин / филиал</label>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="🔍 Поиск: название, город или номер магазина"
          />
          {p.stores.length === 0 ? (
            <div className="note-box warn" style={{ marginTop: 8 }}>
              Магазинов пока нет. Продавец появится здесь сразу после регистрации — нажми
              «Обновить список».
              <div style={{ marginTop: 8 }}>
                <button className="btn-view-shop" onClick={p.onDone}>↻ Обновить список</button>
              </div>
            </div>
          ) : (
            <select
              style={{ marginTop: 8 }}
              value={storeId}
              onChange={(e) => setStoreId(Number(e.target.value))}
            >
              {visibleStores.length === 0 && <option value={0}>— по запросу «{query}» ничего не найдено —</option>}
              {visibleStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.parentId ? '🏬 ' : '🏪 '}{s.name}{s.city ? ` · ${s.city}` : ''} · #{s.id}
                </option>
              ))}
            </select>
          )}
          <div className="hint">Найдено: {visibleStores.length} из {p.stores.length}. Филиалы — со значком 🏬.</div>
        </div>
        <div className="field">
          <label>Тариф</label>
          <select value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
            {p.plans.map((pl) => (
              <option key={pl.code} value={pl.code}>{pl.name} · {pl.price > 0 ? `${fmt(pl.price)} с.` : 'бесплатно'} / {pl.days} дн.</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Доступ до</label>
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          <small style={{ color: '#94a3b8' }}>По умолчанию — срок тарифа ({plan?.days ?? 30} дней).</small>
        </div>
        <div className="field">
          <label>Комментарий</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="оплата наличными / перевод на карту" />
        </div>

        {error && <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {error}</div>}

        <div className="modal-actions">
          <button className="btn-cancel" onClick={p.onClose}>Отмена</button>
          <button className="btn-primary" disabled={busy} onClick={submit}>{busy ? 'Выдаю…' : 'Выдать доступ'}</button>
        </div>
      </div>
    </div>
  )
}

/* ---------------- Оплаты продавцов (чеки за тариф) ---------------- */

/** Автопроверка чека: что нашли в тексте и совпадает ли с тарифом. */
function AutoCheckBlock(p: { r: store.SellerPayment }) {
  const r = p.r
  const auto = r.autoCheck || {}
  const amount = r.autoAmount ?? (auto.amount == null ? null : Number(auto.amount))
  const status = String(auto.status || r.autoStatus || '')
  const date = String(auto.date || '')
  const last4 = String(auto.card_last4 || '')
  const provider = String(auto.provider || '')

  if (amount == null && !status && !r.receiptText) return null

  const verdict: 'ok' | 'bad' | 'unknown' =
    amount == null ? 'unknown' : amount + 0.01 >= r.amount ? 'ok' : 'bad'
  const diff = amount == null ? 0 : Math.round((amount - r.amount) * 100) / 100

  return (
    <div className={`auto-check ${verdict}`}>
      <b>
        {verdict === 'ok' ? '✓ Автопроверка: сумма сходится' : verdict === 'bad' ? `⚠️ Автопроверка: не хватает ${Math.abs(diff)} с.` : '🔍 Автопроверка: сумма не распознана'}
      </b>
      {auto.verdict ? <div className="ac-verdict">📋 {String(auto.verdict)}</div> : null}
      <div className="ac-meta">
        {amount != null && <>в чеке <b>{fmt(amount)} с.</b> · тариф {fmt(r.amount)} с.</>}
        {status && <> · операция: {status}</>}
        {date && <> · {date}</>}
        {last4 && <> · карта **** {last4}</>}
        {provider && <> · {providerLabel(provider)}</>}
      </div>
    </div>
  )
}

function SellerPaymentsPage(p: {
  stores: Store[]
  notify: (m: string) => void
  onRefresh: () => void
}) {
  const [rows, setRows] = useState<store.SellerPayment[]>([])
  const [plans, setPlans] = useState<store.PlanRow[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'underpaid' | 'rejected'>('all')
  const [note, setNote] = useState<Record<number, string>>({})
  const [due, setDue] = useState<Record<number, string>>({})
  const [grant, setGrant] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const [list, planRows] = await Promise.all([store.loadSellerPayments(filter), store.loadPlans()])
    setRows(list)
    setPlans(planRows)
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function review(id: number, action: 'approve' | 'underpay' | 'reject' | 'wait') {
    const row = rows.find((x) => x.id === id)
    const dueSum = action === 'underpay' ? Number(String(due[id] || '').replace(',', '.')) : undefined
    if (action === 'underpay' && !(dueSum && dueSum > 0)) {
      // Не указали сумму — считаем сами: сколько не хватает до цены тарифа.
      const missing = Math.max(0, Math.round(((row?.amount || 0) - (row?.autoAmount ?? row?.amount ?? 0)) * 100) / 100)
      if (!missing) {
        p.notify('⚠️ Укажите, сколько нужно доплатить')
        return
      }
    }
    const r = await store.adminReviewSellerPayment(id, action, note[id] || '', dueSum)
    if (!r.ok) {
      p.notify('⚠️ ' + (r.error === 'already_reviewed' ? 'Этот чек уже проверен' : r.error || 'Не удалось'))
      return
    }
    p.notify(action === 'approve'
      ? `✅ Чек подтверждён — доступ продлён до ${toDateDMYHuman(r.paidUntil || '')}`
      : action === 'underpay'
        ? '💸 Отмечена недоплата — продавец получил уведомление'
        : action === 'reject' ? '❌ Чек отклонён' : '⏳ Чек вернулся в ожидание')
    load()
    p.onRefresh()
  }

  const count = (s: string) => rows.filter((r) => r.status === s).length

  return (
    <>
      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>🧾 Чеки продавцов за тариф</h3>
            <div className="panel-sub">
              Продавец присылает чек из раздела «Мой тариф» → чек попадает сюда.
              «Подтвердить» продлевает доступ на срок тарифа, «Отклонить» — с причиной.
            </div>
          </div>
          <button className="btn-add" onClick={() => setGrant(true)}>＋ Выдать доступ вручную</button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <button className={`chip-f ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>Все</button>
          <button className={`chip-f ${filter === 'pending' ? 'on' : ''}`} onClick={() => setFilter('pending')}>⏳ Ждут проверки</button>
          <button className={`chip-f ${filter === 'approved' ? 'on' : ''}`} onClick={() => setFilter('approved')}>✓ Подтверждённые</button>
          <button className={`chip-f ${filter === 'underpaid' ? 'on' : ''}`} onClick={() => setFilter('underpaid')}>💸 Недоплата</button>
          <button className={`chip-f ${filter === 'rejected' ? 'on' : ''}`} onClick={() => setFilter('rejected')}>❌ Отклонённые</button>
          <button className="chip-f" onClick={load}>↻ Обновить</button>
          <span style={{ fontSize: 12.5, color: '#64748b', fontWeight: 700, alignSelf: 'center' }}>
            в очереди: {count('pending')}
          </span>
        </div>
      </div>

      {loading ? (
        <div className="panel" style={{ textAlign: 'center' }}>Загружаю чеки…</div>
      ) : rows.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '34px 16px' }}>
          <div style={{ fontSize: 44 }}>🧾</div>
          <h3 style={{ margin: '8px 0 4px' }}>Чеков пока нет</h3>
          <p className="muted">Как только продавец пришлёт чек за тариф, он появится здесь. Доступ можно выдать и вручную.</p>
        </div>
      ) : (
        rows.map((r) => (
          <div className="panel" key={r.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <b style={{ fontSize: 16 }}>{r.storeName}</b>{' '}
                <span className={`pill ${r.status === 'approved' ? 'paid' : r.status === 'rejected' ? 'cancelled' : 'new'}`}>
                  {r.status === 'approved' ? '✓ Подтверждён' : r.status === 'rejected' ? '❌ Отклонён' : r.status === 'underpaid' ? '💸 Недоплата' : '⏳ Ждёт проверки'}
                </span>
                <div className="muted" style={{ marginTop: 5, fontSize: 12.5 }}>
                  Тариф <b>{r.planName}</b> · {r.days} дн. · чек от {r.createdAt} · оплачен до: {r.paidUntil}
                </div>
                {r.note && <div className="muted" style={{ fontSize: 12.5 }}>📝 {r.note}</div>}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="k">Сумма чека</div>
                <b style={{ fontSize: 18 }}>{fmt(r.amount)} с.</b>
              </div>
            </div>

            {r.receiptUrl ? (
              <a className="receipt-link" href={r.receiptUrl} target="_blank" rel="noreferrer">🧾 Открыть чек</a>
            ) : r.receiptText ? (
              <pre className="receipt-pre">{r.receiptText.slice(0, 400)}</pre>
            ) : (
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>чек не приложен — доступ выдан вручную</div>
            )}

            <AutoCheckBlock r={r} />

            {r.status === 'pending' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                <input
                  style={{ flex: 1, minWidth: 180 }}
                  placeholder="Комментарий (причина отказа видна продавцу)"
                  value={note[r.id] || ''}
                  onChange={(e) => setNote({ ...note, [r.id]: e.target.value })}
                />
                <button className="act-btn go" onClick={() => review(r.id, 'approve')}>✅ Подтвердить и продлить</button>
                <input
                  style={{ width: 130 }}
                  placeholder="доплатить, с."
                  value={due[r.id] || ''}
                  onChange={(e) => setDue({ ...due, [r.id]: e.target.value })}
                />
                <button className="act-btn warn" onClick={() => review(r.id, 'underpay')}>💸 Недоплата</button>
                <button className="act-btn warn" onClick={() => review(r.id, 'reject')}>❌ Отклонить</button>
              </div>
            )}
            {r.reviewNote && <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>📝 {r.reviewNote}</div>}
          </div>
        ))
      )}

      {grant && (
        <GrantAccessModal
          stores={p.stores}
          plans={plans}
          initial={null}
          onClose={() => setGrant(false)}
          onDone={() => { setGrant(false); load(); p.onRefresh() }}
          notify={p.notify}
        />
      )}
    </>
  )
}

/* ---------------- Каталог платформы ---------------- */

interface CategoryDraft {
  slug: string
  name: string
  icon: string
  parentSlug: string
  sort: number
  active: boolean
  isNew: boolean
}

function CatalogPage(p: {
  categories: Category[]
  products: Product[]
  countByCategory: (slug: string) => number
  notify: (m: string) => void
  onToggleCategory: (slug: string) => void
  onRefresh: () => void
}) {
  const [draft, setDraft] = useState<CategoryDraft | null>(null)
  const [slugTouched, setSlugTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const heads = p.categories
    .filter((c) => c.slug !== 'all' && !c.parentSlug)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name))
  const childrenOf = (slug: string) =>
    p.categories.filter((c) => c.parentSlug === slug).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name))

  function startNew(parentSlug = '') {
    setError('')
    setSlugTouched(false)
    setDraft({
      slug: '', name: '', icon: parentSlug ? '📦' : '🧱', parentSlug,
      sort: (parentSlug ? childrenOf(parentSlug).length : heads.length) + 1, active: true, isNew: true,
    })
  }

  function startEdit(c: Category) {
    setError('')
    setDraft({
      slug: c.slug, name: c.name, icon: c.icon || '🧱',
      parentSlug: c.parentSlug || '', sort: c.sort ?? 0, active: c.active !== false, isNew: false,
    })
  }

  async function submit() {
    if (!draft) return
    if (draft.name.trim().length < 2) return setError('Название — минимум 2 символа.')
    setBusy(true)
    setError('')
    const r = await store.adminSaveCategory({
      slug: draft.slug, name: draft.name, icon: draft.icon,
      parentSlug: draft.parentSlug || null, sort: draft.sort, active: draft.active,
    })
    setBusy(false)
    if (!r.ok) return setError(r.error || 'Не удалось сохранить категорию')
    p.notify(draft.isNew ? `✅ Категория «${draft.name}» добавлена` : `✅ Категория «${draft.name}» обновлена`)
    setDraft(null)
    p.onRefresh()
  }

  async function remove(c: Category) {
    if (!(await askConfirm(`Удалить категорию «${c.name}»?`, { text: 'Товары в ней должны отсутствовать.', confirmLabel: 'Да, удалить' }))) return
    const r = await store.adminDeleteCategory(c.slug)
    p.notify(r.ok ? `🗑 Категория «${c.name}» удалена` : '⚠️ ' + (r.error || 'Не удалось удалить'))
    if (r.ok) p.onRefresh()
  }

  function Row({ c, child }: { c: Category; child?: boolean }) {
    const on = c.active !== false
    return (
      <div className={`cat-row ${child ? 'child' : ''} ${on ? '' : 'off'}`}>
        <span className="cat-row-ic">{c.icon || '🧱'}</span>
        <div className="cat-row-main">
          <b>{c.name}</b>
          <small>{c.slug} · {p.countByCategory(c.slug)} товаров · порядок {c.sort ?? 0}</small>
        </div>
        <button
          className={`toggle ${on ? 'on' : ''}`}
          title={on ? 'Скрыть из каталога' : 'Показать в каталоге'}
          onClick={() => { p.onToggleCategory(c.slug); p.notify(`${c.icon} «${c.name}» ${on ? 'скрыта из каталога' : 'снова видна покупателям'}`) }}
        />
        {!child && <button className="act-btn" onClick={() => startNew(c.slug)}>＋ Подкатегория</button>}
        <button className="act-btn" onClick={() => startEdit(c)}>✏️ Изменить</button>
        <button className="act-btn warn" onClick={() => remove(c)}>🗑</button>
      </div>
    )
  }

  return (
    <>
      <div className="panel">
        <div className="panel-head-row">
          <div>
            <h3>🧱 Дерево каталога</h3>
            <div className="panel-sub">
              Категории и подкатегории покупателя. Скрытая категория не показывается в каталоге,
              удалить можно только пустую (без товаров и подкатегорий).
            </div>
          </div>
          <button className="btn-add" onClick={() => startNew('')}>＋ Добавить категорию</button>
        </div>

        {heads.length === 0 && <div className="empty-hint">Категорий нет — добавь первую.</div>}

        {heads.map((c) => (
          <div className="cat-group" key={c.slug}>
            <Row c={c} />
            {childrenOf(c.slug).map((ch) => <Row key={ch.slug} c={ch} child />)}
          </div>
        ))}
      </div>

      {draft && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setDraft(null)}>
          <div className="modal sm">
            <div className="modal-head">
              <div>
                <h2>{draft.isNew ? '＋ Новая категория' : '✏️ Категория'}</h2>
                <p>Категория сразу появляется у покупателя и у продавцов в форме товара.</p>
              </div>
              <button className="x-btn" onClick={() => setDraft(null)}>✕</button>
            </div>

            <div className="form-grid">
              <div className="field">
                <label>Название</label>
                <input
                  value={draft.name}
                  onChange={(e) => {
                    const name = e.target.value
                    setDraft({ ...draft, name, slug: draft.isNew && !slugTouched ? slugify(name) : draft.slug })
                  }}
                  placeholder="Смартфоны"
                />
              </div>
              <div className="field">
                <label>Иконка</label>
                <input value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })} placeholder="📱" />
              </div>
            </div>
            <div className="field">
              <label>Адрес (латиницей)</label>
              <input
                value={draft.slug}
                onChange={(e) => { setSlugTouched(true); setDraft({ ...draft, slug: e.target.value }) }}
                disabled={!draft.isNew}
                placeholder="заполнится сам: smartfony"
                lang="en"
                autoCapitalize="none"
              />
              {!draft.isNew
                ? <small style={{ color: '#94a3b8' }}>Адрес не меняется — иначе потеряются товары.</small>
                : <small style={{ color: '#94a3b8' }}>Можно не заполнять — программа сделает адрес сама из названия.</small>}
            </div>
            <div className="form-grid">
              <div className="field">
                <label>Родительская категория</label>
                <select value={draft.parentSlug} onChange={(e) => setDraft({ ...draft, parentSlug: e.target.value })}>
                  <option value="">— верхний уровень —</option>
                  {heads.filter((h) => h.slug !== draft.slug).map((h) => (
                    <option key={h.slug} value={h.slug}>{h.icon} {h.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Порядок</label>
                <input type="number" value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })} />
              </div>
            </div>
            <div className="flags-row" style={{ border: 'none', padding: 0 }}>
              <div>
                <b>Показывать покупателям</b>
                <small>Скрытая категория остаётся в панели, но не видна в каталоге</small>
              </div>
              <button className={`toggle ${draft.active ? 'on' : ''}`} onClick={() => setDraft({ ...draft, active: !draft.active })} />
            </div>

            {error && <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {error}</div>}

            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setDraft(null)}>Отмена</button>
              <button className="btn-primary" disabled={busy} onClick={submit}>{busy ? 'Сохраняю…' : 'Сохранить'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/* ---------------- Настройки платформы ---------------- */

/* ---------------- Пользователи (как в SmartMaktab) ---------------- */

const ROLE_LABELS: Record<string, string> = {
  super_admin: '👑 Владелец',
  seller: '🏪 Магазин',
  buyer: '🛒 Покупатель',
  pending: '⏳ Без роли',
}

function ParvizAccounts(p: { notify: (m: string) => void }) {
  const [accounts, setAccounts] = useState<store.AdminAccount[]>([])
  const [requests, setRequests] = useState<store.ResetRequestRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [custom, setCustom] = useState('')
  const [issued, setIssued] = useState<{ login: string; password: string } | null>(null)
  const [busy, setBusy] = useState('')

  async function load() {
    setLoading(true)
    const [r, list] = await Promise.all([store.adminListAccounts(), store.adminPendingResetRequests()])
    setLoading(false)
    setRequests(list)
    if (!r.ok) {
      setError(r.error || 'Не удалось загрузить список аккаунтов.')
      return
    }
    setError('')
    setAccounts(r.accounts)
  }

  useEffect(() => {
    void load()
  }, [])

  async function issuePassword(target: { userId?: string; login: string }) {
    const key = target.userId || target.login
    setBusy(key)
    const r = await store.adminResetAccountPassword({ userId: target.userId, login: target.userId ? '' : target.login }, custom)
    setBusy('')
    if (!r.ok) { p.notify('❌ ' + (r.error || 'Не удалось сменить пароль')); return }
    setIssued({ login: r.login || target.login, password: r.temporaryPassword || custom })
    p.notify('✅ Новый пароль выдан')
    void load()
  }

  async function attachEmail(a: store.AdminAccount) {
    const value = window.prompt(
      `Настоящая почта для «${a.login}» (пусто — убрать).\nНа неё будут приходить ссылки «Забыли пароль?»:`,
      a.contact_email || '',
    )
    if (value === null) return
    const r = await store.adminSetContactEmail({ userId: a.id }, value.trim())
    if (!r.ok) { p.notify('❌ ' + (r.error || 'Не удалось сохранить почту')); return }
    p.notify(value.trim() ? '✅ Почта привязана — сброс придёт на неё' : '✅ Почту убрали — пароль выдаёт владелец')
    void load()
  }

  return (
    <div className="panel" style={{ maxWidth: 960 }}>
      <h3>👥 Пользователи</h3>
      <div className="panel-sub">
        Все аккаунты платформы. «🔑 Новый пароль» выдаёт пароль сразу на экране — почта не нужна (так же сделано в SmartMaktab).
        Если привязать настоящую почту, человек сможет сам нажать «Забыли пароль?» в окне входа.
      </div>

      {requests.length > 0 && (
        <div className="note-box" style={{ background: '#fff7ed', borderColor: '#fed7aa', color: '#9a3412', marginBottom: 12 }}>
          <b>🔔 Заявки «Забыли пароль?» — {requests.length}</b>
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {requests.map((r) => (
              <div key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <b>{r.login}</b>
                <span style={{ fontSize: 11.5, opacity: .8 }}>
                  {new Date(r.created_at).toLocaleString('ru-RU')}
                  {r.channel === 'email' ? ' · письмо не ушло' : ' · без почты'}
                </span>
                <button
                  className="chip-f"
                  disabled={busy === (r.user_id || r.login)}
                  onClick={() => void issuePassword({ userId: r.user_id || undefined, login: r.login })}
                >
                  {busy === (r.user_id || r.login) ? '…' : '🔑 Выдать пароль'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="field">
        <label>Свой пароль для сброса (необязательно)</label>
        <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="пусто — сгенерируем временный (BZ-XXXX-XXXX)" />
      </div>
      {issued && (
        <div className="note-box" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}>
          ✅ Новый пароль для <b>{issued.login}</b>: <b>{issued.password}</b> — передай человеку, он сменит его в панели.
        </div>
      )}
      {error && (
        <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>{error}</div>
      )}
      {loading ? (
        <div className="panel-sub">Загружаем список…</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead>
              <tr><th>Логин</th><th>Роль</th><th>Магазин</th><th>Почта для сброса</th><th>Последний вход</th><th /></tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    <b>{a.login}</b>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>{a.full_name || a.email}</div>
                  </td>
                  <td>{ROLE_LABELS[a.role] || a.role}</td>
                  <td>{a.store_name || '—'}</td>
                  <td style={{ fontSize: 12 }}>
                    {a.contact_email
                      ? <span style={{ color: '#065f46' }}>{a.contact_email}</span>
                      : <span style={{ color: '#94a3b8' }}>нет</span>}
                    {' '}
                    <button className="chip-f" onClick={() => void attachEmail(a)}>✉️</button>
                  </td>
                  <td style={{ fontSize: 12, color: '#64748b' }}>
                    {a.last_sign_in_at ? new Date(a.last_sign_in_at).toLocaleString('ru-RU') : 'не входил'}
                  </td>
                  <td>
                    <button
                      className="chip-f"
                      disabled={busy === a.id}
                      onClick={() => void issuePassword({ userId: a.id, login: a.login })}
                    >
                      {busy === a.id ? '…' : '🔑 Новый пароль'}
                    </button>
                  </td>
                </tr>
              ))}
              {!accounts.length && (
                <tr><td colSpan={6} style={{ color: '#94a3b8' }}>Пока нет аккаунтов.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <button className="btn-primary" style={{ flex: 'none', padding: '12px 28px', marginTop: 8 }} onClick={() => void load()}>🔄 Обновить список</button>
    </div>
  )
}

function ParvizSettings(p: { notify: (m: string) => void; stores: Store[]; onResetLoginPassword: (login: string, newPassword: string) => void; onAssignSeller: (login: string, storeId: number) => void }) {
  const [commission, setCommission] = useState('5')
  const [supportPhone, setSupportPhone] = useState('+992 90 000 00 00')
  const [supportEmail, setSupportEmail] = useState('support@bozortj.tj')
  const [resetLogin, setResetLogin] = useState('')
  const [resetNewPassword, setResetNewPassword] = useState('')
  const [ownPassword, setOwnPassword] = useState('')
  const [sellerLogin, setSellerLogin] = useState('')
  const [sellerStore, setSellerStore] = useState<number>(p.stores[0]?.id ?? 1)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrResult, setOcrResult] = useState('')
  return (
    <>
      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>Платформа</h3>
        <div className="panel-sub">Название BozorTJ видно покупателям в приложении. Эти настройки сейчас только в дизайне.</div>
        <div className="form-grid">
          <div className="field">
            <label>Название платформы</label>
            <input value="BozorTJ" disabled style={{ background: '#f8fafc', color: '#64748b' }} />
          </div>
          <div className="field">
            <label>Комиссия платформы по умолчанию, %</label>
            <input type="number" value={commission} onChange={(e) => setCommission(e.target.value)} />
          </div>
          <div className="field">
            <label>Телефон поддержки магазинов</label>
            <input value={supportPhone} onChange={(e) => setSupportPhone(e.target.value)} />
          </div>
          <div className="field">
            <label>Email поддержки</label>
            <input value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
          </div>
        </div>
        <button className="btn-primary" style={{ flex: 'none', padding: '12px 28px' }} onClick={() => p.notify('✅ Настройки платформы сохранены')}>Сохранить</button>
      </div>

      <ParvizAccounts notify={p.notify} />

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🔑 Мой пароль (вход в панель)</h3>
        <div className="panel-sub">Сменить свой пароль можно здесь — почта не нужна. Письма со ссылками BozorTJ не отправляет: пароли выдаёт владелец из панели (как в SmartMaktab).</div>
        <div className="field">
          <label>Новый пароль</label>
          <input type="password" value={ownPassword} onChange={(e) => setOwnPassword(e.target.value)} placeholder="минимум 6 символов" />
        </div>
        <button
          className="btn-primary"
          style={{ flex: 'none', padding: '12px 28px' }}
          disabled={ownPassword.length < 6}
          onClick={() => {
            store.changeOwnPassword(ownPassword).then((r) => {
              p.notify(r.ok ? '✅ Пароль обновлён' : '❌ ' + (r.error || 'Не удалось сменить пароль'))
              if (r.ok) setOwnPassword('')
            })
          }}
        >✅ Сменить мой пароль</button>
      </div>

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🔐 Сброс пароля магазина / покупателя</h3>
        <div className="panel-sub">Если продавец или покупатель забыл пароль, напишите им новый пароль — вы установите его прямо здесь.</div>
        <div className="form-grid">
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Логин магазина / покупателя</label>
            <input value={resetLogin} onChange={(e) => setResetLogin(e.target.value)} placeholder="логин, например magazin_faraz" />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Новый пароль</label>
            <input type="password" value={resetNewPassword} onChange={(e) => setResetNewPassword(e.target.value)} placeholder="минимум 6 символов" />
          </div>
        </div>
        <button className="btn-primary" style={{ flex: 'none', padding: '12px 28px' }} disabled={!resetLogin.trim() || resetNewPassword.length < 6} onClick={() => { p.onResetLoginPassword(resetLogin.trim(), resetNewPassword); setResetLogin(''); setResetNewPassword('') }}>✅ Сбросить пароль</button>
      </div>

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🤝 Выдача доступа продавцу</h3>
        <div className="panel-sub">Привяжи продавца к магазину по логину, чтобы он мог войти в панель магазина.</div>
        <div className="form-grid">
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Логин продавца</label>
            <input value={sellerLogin} onChange={(e) => setSellerLogin(e.target.value)} placeholder="логин продавца" />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Магазин для доступа</label>
            <select value={sellerStore} onChange={(e) => setSellerStore(Number(e.target.value))}>
              {p.stores.map((s) => <option key={s.id} value={s.id}>{s.emoji} {s.name} — {s.city}</option>)}
            </select>
          </div>
        </div>
        <button className="btn-primary" style={{ flex: 'none', padding: '12px 28px' }} disabled={!sellerLogin.trim()} onClick={() => { p.onAssignSeller(sellerLogin.trim(), sellerStore); setSellerLogin('') }}>✅ Выдать доступ</button>
      </div>

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🔁 Дораспознать старые чеки (вручную)</h3>
        <div className="panel-sub">Распознавание чеков работает сразу при отправке чека (OCR.space внутри verify-payment-receipt). Эта кнопка — только страховка: она перебирает чеки заказа, у которых при отправке не получилось распознать текст, и дочитывает номер операции по сохранённому фото. По расписанию не запускается — по запросу.</div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="btn-primary"
            style={{ flex: 'none', padding: '12px 22px' }}
            disabled={ocrBusy}
            onClick={async () => {
              setOcrBusy(true)
              const r = await store.adminOcrBackfillNow()
              setOcrBusy(false)
              setOcrResult(r.ok ? '✅ Распознавание выполнено' : '❌ ' + (r.error || 'Не удалось запустить распознавание'))
              if (r.ok) p.notify('✅ Чеки перепроверены')
            }}
          >{ocrBusy ? '⏳ Распознаём…' : '🔁 Запустить распознавание'}</button>
          {ocrResult && <span style={{ fontSize: 12.5, color: '#475569' }}>{ocrResult}</span>}
        </div>
      </div>

      <div className="panel" style={{ maxWidth: 720 }}>
        <h3>🔑 Как Парвиз управляет доступами</h3>
        <div className="panel-sub">Три программы работают вместе</div>
        {[
          ['📱 BozorTJ покупатель', 'видит каталог всех магазинов и услуг с активным доступом'],
          ['🏪 Панель магазина', 'каждый продавец видит только свой магазин: товары, фото, скидки и заказы'],
          ['👑 Админ Парвиз', 'ты одобряешь заявки, выдаёшь доступы, принимаешь оплату подписки и комиссии'],
          ['⏸ Нет оплаты — нет продаж', 'доступ на паузе или блокировка скрывает товары магазина из каталога автоматически'],
        ].map(([t, d]) => (
          <div className="low-item" key={t}>
            <div>
              <div style={{ fontWeight: 750 }}>{t}</div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{d}</div>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
