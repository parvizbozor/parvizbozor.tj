// Самостоятельная программа BozorTJ · Админ Парвиз (parviz)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import * as store from './store'
import { LIVE } from './store'
import Parviz, { ParvizLogin } from './parviz'
import type { Category, DemoOrder, Product, Store } from './store'

export default function ParvizApp() {
  const [parvizLoggedIn, setParvizLoggedIn] = useState(false)
  const [stores, setStores] = useState<Store[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [orders, setOrders] = useState<DemoOrder[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [toast, setToast] = useState('')
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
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
  }, [])

  useEffect(() => {
    refresh()
    if (store.LIVE) {
      store.getMyProfile().then((p) => {
        if (p?.role === 'super_admin') setParvizLoggedIn(true)
      })
    }
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3400)
    return () => clearTimeout(t)
  }, [toast])

  const notify = (msg: string) => setToast(msg)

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
    store.adminUpdateStore(id, patch).catch(() => {})
  }

  function toggleCategory(slug: string) {
    setCategories((prev) => prev.map((c) => (c.slug === slug ? { ...c, active: !c.active } : c)))
    const c = categories.find((x) => x.slug === slug)
    if (c) store.adminToggleCategory(slug, !c.active).catch(() => {})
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
          onResetPassword={(email) => store.adminResetPassword(email).then((r) => notify(r.ok ? '✉️ Запрос сброса пароля отправлен' : '❌ ' + (r.error || 'Сброс не удался')))}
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

createRoot(document.getElementById('root')!).render(<ParvizApp />)
