import { useEffect, useState } from 'react'
import type { AccessStatus, Category, DemoOrder, Product, Store } from './data'
import { PLANS, fmt } from './data'
import * as store from './store'
import { PasswordInput, RecoveryScreen, ResetPasswordPanel, hasCirillic } from './auth-ui'

type ParvizPage = 'dash' | 'stores' | 'applications' | 'payments' | 'receipts' | 'catalog' | 'settings'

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
  stores: { title: '🏪 Магазины и услуги', sub: 'Все филиалы на платформе. Отсюда даёшь и отзываешь доступ к программе магазина' },
  applications: { title: '🆕 Заявки на подключение', sub: 'Новые магазины и сервисы просят доступ — одобряй или отклоняй' },
  payments: { title: '💳 Оплаты и подписки', sub: 'Магазины платят за пользование программой. Следи за сроками и продлевай доступы' },
  receipts: { title: '🧾 Чеки и недоплаты', sub: 'Проверь чеки покупателей: подтверди оплату, прими недоплату или отклони чек' },
  catalog: { title: '🧱 Каталог платформы', sub: 'Категории, которые видит покупатель в BozorTJ' },
  settings: { title: '⚙️ Настройки платформы', sub: 'Как работает доступ магазинов и услуги на BozorTJ' },
}

function fmtDateAdd(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return d.toLocaleDateString('ru-RU')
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
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-hero">
          <img className="login-emblem" src="./bozortj-icon.png" alt="BozorTJ" />
          <span className="login-badge">👑 BozorTJ Control Center</span>
          <h2>Панель владельца</h2>
        </div>
        <p>Только ты, Парвиз: все магазины, оплата за программу и пароли сотрудников.</p>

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

        <div className="login-actions">
          <button className="btn-primary" type="submit" disabled={busy}>
            {busy ? 'Подожди…' : 'Войти'}
          </button>
          <button className="btn-alt" type="button" onClick={() => { setReset(true); setMsg(null) }}>
            🔑 Забыли пароль?
          </button>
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
  const [query, setQuery] = useState('')
  const { stores, products, orders, categories } = props

  const pending = stores.filter((s) => s.access === 'pending')
  const paused = stores.filter((s) => s.access === 'paused')
  const withAccess = stores.filter((s) => s.access === 'active' || s.access === 'trial')
  const platformIncome = stores.reduce((sum, s) => sum + s.platformIncome, 0)
  const attention = stores.filter((s) => s.access === 'pending' || s.access === 'paused' || s.access === 'trial')
  const topIncome = [...stores].filter((s) => s.platformIncome > 0).sort((a, b) => b.platformIncome - a.platformIncome).slice(0, 6)
  const maxIncome = topIncome[0]?.platformIncome || 1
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
    { key: 'applications', icon: '🆕', label: 'Заявки', badge: pending.length || undefined },
    { key: 'payments', icon: '💳', label: 'Оплаты и подписки' },
    { key: 'receipts', icon: '🧾', label: 'Чеки и недоплаты' },
    { key: 'catalog', icon: '🧱', label: 'Каталог' },
    { key: 'settings', icon: '⚙️', label: 'Настройки' },
  ]

  return (
    <div className="admin-shell">
      <aside className="admin-side parviz">
        <div className="logo"><img className="side-icon" src="./bozortj-icon.png" alt="" />Админ <b>Парвиз</b><small>Владелец платформы BozorTJ</small></div>
        <nav className="side-nav">
          {nav.map((n) => (
            <button key={n.key} className={page === n.key ? 'on' : ''} onClick={() => setPage(n.key)}>
              {n.icon} {n.label}
              {n.badge != null && n.badge > 0 && <span className="cnt">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <div className="side-user">
          <div className="ava" style={{ background: 'linear-gradient(135deg, #f59e0b, #f43f5e)' }}>П</div>
          <div><b>Парвиз</b><span>Главный админ</span></div>
          <button title="Выйти" onClick={props.onLogout}>⏻</button>
        </div>
      </aside>

      <main className="admin-main">
        <div className="admin-top">
          <div>
            <h1>{PAGE_TITLES[page].title}</h1>
            <div className="sub">{PAGE_TITLES[page].sub}</div>
          </div>
          <div className="top-search">
            <span>🔍</span>
            <input placeholder="Поиск магазина или услуги…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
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

            <div className="dash-grid">
              <div className="panel">
                <h3>🏆 Доход с магазинов</h3>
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
                      onClick={() => (s.access === 'pending' ? setPage('applications') : prolong(s))}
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
            onGoApplications={() => setPage('applications')}
          />
        )}

        {page === 'applications' && (
          <ApplicationsPage
            stores={pending}
            notify={props.notify}
            onUpdateStore={props.onUpdateStore}
            onApproveTrial={approveWithTrial}
            onApprovePaid={approvePaid}
          />
        )}

        {page === 'payments' && (
          <PaymentsPage
            stores={stores}
            notify={props.notify}
            categories={categories}
            onUpdateStore={props.onUpdateStore}
            onProlong={prolong}
            onGoApplications={() => setPage('applications')}
          />
        )}

        {page === 'receipts' && (
          <ReceiptsPage
            notify={props.notify}
            onRefresh={props.onRefresh}
            onReview={props.onReviewPayment}
          />
        )}
        {page === 'catalog' && (
          <div className="panel">
            <h3>🧱 Категории каталога BozorTJ</h3>
            <div className="panel-sub">Выключи категорию — она сразу исчезнет из каталога покупателя. Включи — вернётся обратно.</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: 10 }}>
              {categories.filter((c) => c.slug !== 'all').map((c) => {
                const on = c.active !== false
                return (
                  <div key={c.slug} className="plan-card" style={{ opacity: on ? 1 : 0.6 }}>
                    <div style={{ fontSize: 30, marginBottom: 6 }}>{c.icon}</div>
                    <h4>{c.name}</h4>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>{countByCategory(c.slug)} товаров и услуг</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button className={`toggle ${on ? 'on' : ''}`} onClick={() => { props.onToggleCategory(c.slug); props.notify(`${c.icon} «${c.name}» ${on ? 'скрыта из каталога' : 'снова видна покупателям'}`) }} />
                      <span style={{ fontSize: 12, fontWeight: 800, color: on ? '#166534' : '#64748b' }}>{on ? 'Видна' : 'Скрыта'}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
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
  onGoApplications: () => void
}) {
  const [typeF, setTypeF] = useState<'all' | Store['type']>('all')
  const [accessF, setAccessF] = useState<'all' | AccessStatus>('all')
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
                    <span className="store-ava" style={{ background: `${s.color}26` }}>{s.emoji}</span>
                    <div>{s.name}<small>{s.owner} · {s.phone}</small></div>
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
                    {s.access === 'pending' && (
                      <>
                        <button className="act-btn go" onClick={() => p.onApproveTrial(s)}>✅ Дать доступ</button>
                        <button className="act-btn" onClick={p.onGoApplications}>Рассмотреть</button>
                      </>
                    )}
                    {(s.access === 'active' || s.access === 'trial') && (
                      <button className="act-btn" onClick={() => { p.onUpdateStore(s.id, { access: 'paused' }); p.notify(`⏸ Доступ ${s.name} поставлен на паузу — товары скрыты из каталога`) }}>⏸ Пауза</button>
                    )}
                    {s.access === 'paused' && (
                      <button className="act-btn go" onClick={() => p.onProlong(s)}>💳 Продлить</button>
                    )}
                    {s.access !== 'blocked' ? (
                      <button className="act-btn warn" onClick={() => { if (window.confirm(`Заблокировать ${s.name}? Магазин потеряет доступ к программе.`)) { p.onUpdateStore(s.id, { access: 'blocked' }); p.notify(`⛔ ${s.name} заблокирован`) } }}>⛔ Блок</button>
                    ) : (
                      <button className="act-btn go" onClick={() => { p.onUpdateStore(s.id, { access: 'trial', paidUntil: fmtDateAdd(14) }); p.notify(`🔓 ${s.name} разблокирован — пробный доступ 14 дней`) }}>🔓 Разблок.</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={9} style={{ textAlign: 'center', color: '#64748b', padding: '24px 0' }}>Никого не нашлось по этим фильтрам.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginTop: 10 }}>Когда доступ на «Паузе» или «Заблокирован», товары магазина сразу исчезают из каталога покупателя BozorTJ — проверь в магазине.</p>
    </div>
  )
}

/* ---------------- Заявки ---------------- */

function ApplicationsPage(p: {
  stores: Store[]; notify: (m: string) => void
  onUpdateStore: (id: number, patch: Partial<Store>) => void
  onApproveTrial: (s: Store) => void
  onApprovePaid: (s: Store) => void
}) {
  return (
    <>
      <div className="panel">
        <h3>Как магазин получает доступ</h3>
        <div className="panel-sub">1) Магазин или услуга подаёт заявку → 2) Ты проверяешь → 3) Даёшь пробный доступ или сразу платный тариф → 4) Магазин работает в своей панели, а ты получаешь подписку и комиссию</div>
      </div>
      {p.stores.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '34px 16px' }}>
          <div style={{ fontSize: 44 }}>🎉</div>
          <h3 style={{ margin: '8px 0 4px' }}>Новых заявок нет</h3>
          <p className="muted">Все магазины и услуги уже рассмотрены.</p>
        </div>
      ) : (
        p.stores.map((s) => (
          <div className="panel" key={s.id} style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="store-ava" style={{ background: `${s.color}26`, width: 54, height: 54, fontSize: 27 }}>{s.emoji}</span>
            <div style={{ flex: 1, minWidth: 240 }}>
              <b style={{ fontSize: 16 }}>{s.name}</b>{' '}
              <span className={`pill ${s.type === 'shop' ? 'accepted' : 'delivering'}`}>{s.type === 'shop' ? '🏪 Магазин' : '🛎️ Услуга'}</span>{' '}
              <span className="pill access-pending">Новая заявка · {s.joined}</span>
              <div className="muted" style={{ marginTop: 5, fontSize: 12.5 }}>
                📍 {s.city} · {s.address}<br />
                👤 {s.owner} · 📞 {s.phone}<br />
                Запрошен тариф: <b style={{ color: '#0f172a' }}>{s.plan} ({fmt(s.planPrice)} с.)</b> · комиссия платформы {s.commission}%
              </div>
            </div>
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              <button className="act-btn go" style={{ padding: '9px 13px' }} onClick={() => p.onApproveTrial(s)}>✅ Пробный доступ 14 дней</button>
              <button className="act-btn gold" style={{ padding: '9px 13px' }} onClick={() => p.onApprovePaid(s)}>💰 Сразу с оплатой {fmt(s.planPrice > 0 ? s.planPrice : 149)} с.</button>
              <button className="act-btn warn" style={{ padding: '9px 13px' }} onClick={() => { if (window.confirm(`Отклонить заявку «${s.name}»?`)) { p.onUpdateStore(s.id, { access: 'blocked' }); p.notify(`❌ Заявка ${s.name} отклонена`) } }}>❌ Отклонить</button>
            </div>
          </div>
        ))
      )}
    </>
  )
}

/* ---------------- Оплаты ---------------- */

function PaymentsPage(p: {
  stores: Store[]; categories: Category[]; notify: (m: string) => void
  onUpdateStore: (id: number, patch: Partial<Store>) => void
  onProlong: (s: Store) => void
  onGoApplications: () => void
}) {
  const catName = (slug: string) => p.categories.find((c) => c.slug === slug)?.name || slug
  const paying = p.stores.filter((s) => s.planPrice > 0 && s.access !== 'pending')
  return (
    <>
      <div className="plan-grid">
        {PLANS.map((plan) => (
          <div key={plan.id} className={`plan-card ${plan.badge ? 'popular' : ''}`}>
            {plan.badge && <span className="plan-badge">{plan.badge}</span>}
            <h4>{plan.name}</h4>
            <div className="plan-price">{plan.price === 0 ? '0 с.' : `${fmt(plan.price)} с.`} <small>{plan.period}</small></div>
            <ul>{plan.features.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        ))}
      </div>

      <div className="panel">
        <h3>💳 Подписки магазинов</h3>
        <div className="panel-sub">Платных тарифов: {paying.length} · доход платформы за месяц: <b>{fmt(p.stores.reduce((sum, s) => sum + s.platformIncome, 0))} с.</b> (подписки + комиссии с продаж)</div>
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>Магазин / услуга</th><th>Тариф</th><th>Оплачен до</th><th>Последняя оплата</th><th>Доход платформы / мес</th><th>Доступ</th><th>Действие</th></tr></thead>
            <tbody>
              {p.stores.map((s) => (
                <tr key={s.id} style={{ opacity: s.access === 'blocked' ? 0.55 : 1 }}>
                  <td>
                    <div className="t-prod">
                      <span className="store-ava" style={{ background: `${s.color}26` }}>{s.emoji}</span>
                      <div>{s.name}<small>{s.type === 'shop' ? '🏪 Магазин' : '🛎️ Услуга'} · {catName(s.mainCategory)} · {s.city}</small></div>
                    </div>
                  </td>
                  <td>{s.plan}<div className="muted">{s.planPrice > 0 ? `${fmt(s.planPrice)} с. / период` : 'бесплатно'}</div></td>
                  <td>
                    <b style={{ color: s.access === 'paused' ? '#dc2626' : undefined }}>{s.paidUntil}</b>
                    {s.access === 'paused' && <div className="muted" style={{ color: '#dc2626', fontWeight: 700 }}>просрочено!</div>}
                  </td>
                  <td className="muted">{s.lastPayment}</td>
                  <td><b>{s.platformIncome > 0 ? `${fmt(s.platformIncome)} с.` : '—'}</b><div className="muted">комиссия {s.commission}%</div></td>
                  <td><span className={`pill access-${s.access}`}>{ACCESS_LABELS[s.access]}</span></td>
                  <td>
                    {s.access === 'pending' ? (
                      <button className="act-btn gold" onClick={p.onGoApplications}>Рассмотреть заявку</button>
                    ) : s.access === 'blocked' ? (
                      <span className="muted">заблокирован</span>
                    ) : s.planPrice === 0 ? (
                      <button className="act-btn go" onClick={() => {
                        p.onUpdateStore(s.id, { plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: fmtDateAdd(30), lastPayment: fmtDateAdd(0), platformIncome: s.platformIncome + 149 })
                        p.notify(`💰 ${s.name} перешёл на платный тариф «Месяц» — 149 с.`)
                      }}>💰 Перевести на платный</button>
                    ) : (
                      <button className="act-btn go" onClick={() => p.onProlong(s)}>💳 Продлить на месяц</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>Если магазин не оплатил вовремя — поставь доступ на паузу на вкладке «Магазины и услуги»: его товары скрываются из каталога BozorTJ автоматически.</p>
      </div>
    </>
  )
}

/* ---------------- Чеки и недоплаты ---------------- */

function ReceiptsPage(p: {
  notify: (m: string) => void
  onRefresh: () => void
  onReview: (id: number, action: 'approve' | 'reject' | 'wait', note: string) => void
}) {
  const [subs, setSubs] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const [note, setNote] = useState<Record<number, string>>({})

  async function load() {
    setLoading(true)
    const r = await store.loadAllPayments()
    setSubs(r)
    setLoading(false)
  }

  useState(() => { load(); return undefined })

  const filtered = filter === 'all' ? subs : subs.filter((s) => s.status === filter)

  const stat = (status: string) => subs.filter((s) => s.status === status).length

  return (
    <>
      <div className="panel">
        <h3>🧾 Чеки покупателей</h3>
        <div className="panel-sub">
          Покупатели оплачивают заказы банковскими переводами и присылают чеки.
          Здесь ты проверяешь каждую оплату: подтверждаешь оплату, принимаешь недоплату или отклоняешь чек.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <button className={`chip-f ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>Все: {subs.length}</button>
          <button className={`chip-f ${filter === 'pending' ? 'on' : ''}`} onClick={() => setFilter('pending')}>⏳ Ожидание: {stat('pending')}</button>
          <button className={`chip-f ${filter === 'underpaid' ? 'on' : ''}`} onClick={() => setFilter('underpaid')}>⚠ Недоплата: {stat('underpaid')}</button>
          <button className={`chip-f ${filter === 'approved' ? 'on' : ''}`} onClick={() => setFilter('approved')}>✓ Подтверждено: {stat('approved')}</button>
          <button className={`chip-f ${filter === 'rejected' ? 'on' : ''}`} onClick={() => setFilter('rejected')}>❌ Отклонено: {stat('rejected')}</button>
          <button className="chip-f" onClick={load}>↻ Обновить</button>
        </div>
      </div>

      {loading ? (
        <div className="panel" style={{ textAlign: 'center' }}>Загружаю чеки…</div>
      ) : filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '34px 16px' }}>
          <div style={{ fontSize: 44 }}>🧾</div>
          <h3 style={{ margin: '8px 0 4px' }}>Чеков пока нет</h3>
          <p className="muted">После того как покупатель отправит чек, он появится здесь.</p>
        </div>
      ) : (
        filtered.map((s) => (
          <div className="panel" key={s.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <b style={{ fontSize: 16 }}>Заказ № {s.order_number ?? s.order_id}</b>{' '}
                <span className={`pill ${s.status === 'approved' ? 'paid' : s.status === 'underpaid' ? 'unpaid' : s.status === 'rejected' ? 'cancelled' : 'new'}`}>
                  {s.status === 'approved' ? '✓ Подтверждено' : s.status === 'underpaid' ? '⚠ Недоплата' : s.status === 'rejected' ? '❌ Отклонено' : '⏳ Ожидание'}
                </span>
                <div className="muted" style={{ marginTop: 5, fontSize: 12.5 }}>
                  🏪 {s.store_name || '—'} · {s.provider_code} · {s.recipient_account ? 'счёт: ' + s.recipient_account : 'счёт не совпал'}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="k">Внесено</div>
                <b style={{ fontSize: 18 }}>{fmt(Number(s.amount_declared || 0))} с.</b>
                <div className="k" style={{ marginTop: 4 }}>Ожидалось</div>
                <b style={{ fontSize: 13, color: s.shortfall_amount > 0 ? '#dc2626' : undefined }}>{fmt(Number(s.expected_amount || 0))} с.</b>
                {s.shortfall_amount > 0 && (
                  <div style={{ color: '#dc2626', fontWeight: 700, fontSize: 12.5 }}>⚠ Недоплата: {fmt(s.shortfall_amount)} с.</div>
                )}
                {s.status_confirmed ? <div style={{ color: '#059669', fontSize: 12 }}>✓ статус перевода подтверждён</div> : <div style={{ color: '#dc2626', fontSize: 12 }}>⚠ статус не подтверждён</div>}
              </div>
            </div>
            {s.ocr_text && (
              <pre style={{ margin: '10px 0', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 10, fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto', color: '#475569' }}>
                {String(s.ocr_text).slice(0, 400)}
              </pre>
            )}
            {s.status !== 'approved' && s.status !== 'rejected' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  style={{ flex: 1, minWidth: 180 }}
                  placeholder="Комментарий (необязательно)"
                  value={note[s.id] || ''}
                  onChange={(e) => setNote({ ...note, [s.id]: e.target.value })}
                />
                <button className="act-btn go" onClick={() => { p.onReview(s.id, 'approve', note[s.id] || ''); p.notify('✅ Чек подтверждён, оплата принята'); load() }}>✅ Принять оплату</button>
                <button className="act-btn gold" onClick={() => { p.onReview(s.id, 'wait', note[s.id] || ''); p.notify('⏳ Чек на дополнительной проверке'); load() }}>⏳ Проверить</button>
                <button className="act-btn warn" onClick={() => { p.onReview(s.id, 'reject', note[s.id] || ''); p.notify('❌ Чек отклонён'); load() }}>❌ Отклонить</button>
              </div>
            )}
            {s.review_note && <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>📝 {s.review_note}</div>}
          </div>
        ))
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
