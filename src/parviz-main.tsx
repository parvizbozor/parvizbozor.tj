// Самостоятельная программа BozorTJ · Админ Парвиз (parviz)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { hideBoot } from './lib/boot'
import './index.css'
import './sea-theme.css'
import './program.css'
import * as store from './store'
import { useCacheRefresh } from './lib/use-cache-refresh'
import { setCacheScope } from './lib/cache'
import { LIVE } from './store'
import Parviz, { ParvizLogin, ParvizRecovery } from './parviz'
import type { Category, DemoOrder, Product, Store } from './store'
import { initTheme } from './lib/theme'

// Кэш этой программы отдельный: у покупателя, магазина и Парвиза разные данные.
setCacheScope('admin')

export default function ParvizApp() {
  const [parvizLoggedIn, setParvizLoggedIn] = useState(false)
  const [stores, setStores] = useState<Store[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [toast, setToast] = useState('')
  const [loading, setLoading] = useState(true)
  const [recovery, setRecovery] = useState(store.PASSWORD_RECOVERY)
  /**
   * Проверили ли мы сохранённый вход. Пока false — показываем «восстанавливаем вход»,
   * а не форму логина: иначе после обновления страницы панель выглядит так, будто
   * Парвиза выкинули из аккаунта.
   */
  const [authChecked, setAuthChecked] = useState(!LIVE)
  // Диагностика входа: если сервер не подтверждает права владельца — скажем прямо,
  // а не будем молча получать «forbidden» при сохранении.
  const [ownerIssue, setOwnerIssue] = useState('')

  const notify = useCallback((msg: string) => setToast(msg), [])

  const refresh = useCallback(async () => {
    // Автопауза (этап 5): просроченные магазины закрываются при входе в панель.
    const paused = await store.runStoreAutopause()
    if (paused > 0) notify(`⏸ ${paused} магазин(ов) закрыто: срок оплаты истёк — товары скрыты из каталога`)
    const [catalog, st, pr] = await Promise.all([
      store.loadCatalog(),
      store.loadStores(),
      store.loadProducts(),
    ])
    setCategories(catalog.categories)
    setStores(st)
    setProducts(pr)
    setOrders(await store.loadAllOrders())
    setLoading(false)
  }, [notify])

  useEffect(() => {
    refresh().catch(() => setLoading(false))
    if (!store.LIVE) return
    let alive = true
    // Ждём восстановления сохранённого входа: иначе после обновления страницы
    // панель Парвиза просила войти заново.
    store.waitForSession().then(async (session) => {
      if (!alive) return
      if (!session) return
      const p = await store.getMyProfile()
      if (!alive) return
      if (p?.role === 'super_admin') setParvizLoggedIn(true)
    }).catch(() => { /* вход просто не восстановился */ }).finally(() => {
      if (alive) setAuthChecked(true)
    })
    return () => { alive = false }
  }, [refresh])

  // Гибрид: кэш обновился в фоне — тихо перечитываем панель.
  useCacheRefresh(refresh)

  // Проверяем сессию у сервера (whoami) при входе и при возврате на вкладку:
  // если права владельца не подтверждены — показываем кнопку «Войти заново».
  useEffect(() => {
    if (!store.LIVE) return
    let alive = true
    const check = async () => {
      const me = await store.whoAmI()
      if (!alive || !me) return
      if (me.isOwner) {
        setOwnerIssue('')
        setParvizLoggedIn(true)
      } else {
        setOwnerIssue(
          `Сервер видит вас как «${me.role || 'без роли'}»${me.email ? ` (${me.email})` : ''}. ` +
          'Сохранение изменений будет отклонено — войдите заново как владелец.',
        )
      }
    }
    void check()
    const onFocus = () => {
      void check()
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  // Ссылка из письма «сброс пароля» уже истекла/использована — говорим об этом.
  useEffect(() => {
    if (store.AUTH_LINK_ERROR_TEXT) {
      notify('❌ Ссылка недействительна: ' + store.AUTH_LINK_ERROR_TEXT)
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [notify])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  function loginParviz(email: string, password: string) {
    store.loginParviz(email, password).then((res) => {
      if (res.ok) {
        setParvizLoggedIn(true)
        notify('👑 Добро пожаловать, Парвиз!')
      } else {
        notify('❌ ' + (res.error || 'Неверный доступ'))
      }
    })
  }

  function logoutParviz() {
    store.logoutParviz()
    setParvizLoggedIn(false)
  }

  function updateStore(id: number, patch: Partial<Store>) {
    setStores((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
    store.adminUpdateStore(id, patch)
      .catch((e) => {
        notify('⚠️ ' + ((e as Error)?.message || 'Не удалось сохранить магазин'))
        refresh()
      })
  }

  function toggleCategory(slug: string) {
    setCategories((prev) => prev.map((c) => (c.slug === slug ? { ...c, active: !c.active } : c)))
    const c = categories.find((x) => x.slug === slug)
    if (c) store.adminToggleCategory(slug, !c.active).catch(() => {})
  }

  if (recovery) {
    return (
      <ParvizRecovery
        errorText={store.AUTH_LINK_ERROR_TEXT}
        onSave={async (password) => {
          const r = await store.changeOwnPassword(password)
          if (r.ok) {
            await store.logoutParviz()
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

  // Ждём восстановления входа — без формы логина и без «выкидывания» из аккаунта.
  if (!authChecked) {
    return (
      <div className="boot-check">
        <div className="boot-check-card">
          <div style={{ fontSize: 26, marginBottom: 6 }}>👑</div>
          <b>Восстанавливаем вход…</b>
          <span>Проверяем сохранённый аккаунт Парвиза</span>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
        <div style={{ fontSize: 22, marginBottom: 8 }}>👑</div>
        Загружаем Админ Парвиз…
        <div style={{ fontSize: 12, marginTop: 6 }}>
          {LIVE ? ' онлайн-режим' : ' данные в браузере'}
        </div>
      </div>
    )
  }

  return (
    <>
      {toast && <div className="toast">{toast}</div>}
      {parvizLoggedIn && ownerIssue && (
        <div className="note-box warn" style={{ margin: '10px 16px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>⚠️ {ownerIssue}</span>
          <button className="btn-view-shop" onClick={() => { logoutParviz(); setOwnerIssue('') }}>Войти заново</button>
        </div>
      )}
      {parvizLoggedIn ? (
        <Parviz
          stores={stores}
          products={products}
          orders={orders}
          categories={categories}
          notify={notify}
          onLogout={logoutParviz}
          onUpdateStore={updateStore}
          onToggleCategory={toggleCategory}
          onRefresh={refresh}
          onResetLoginPassword={(login, newPassword) => store.adminResetLoginPassword(login, newPassword).then((r) => notify(r.ok ? `✅ Пароль для «${login}» обновлён${r.temporaryPassword ? `: ${r.temporaryPassword}` : ''}` : '❌ ' + (r.error || 'Сброс не удался')))}
          onAssignSeller={(login, sid) => store.adminAssignSeller(login, sid).then((r) => notify(r.ok ? '✅ Доступ выдан' : '❌ ' + (r.error || 'Не удалось выдать доступ')))}
          onReviewPayment={(id, action, note) => store.adminReviewPayment(id, action, note).then((r) => notify(r.ok ? '✅ Решение принято' : '❌ ' + (r.error || 'Не удалось'))) }
        />
      ) : (
        <ParvizLogin onLogin={loginParviz} />
      )}
    </>
  )
}

initTheme()

createRoot(document.getElementById('root')!).render(<ParvizApp />)
hideBoot()
