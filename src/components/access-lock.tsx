import { useCallback, useEffect, useMemo, useState } from 'react'
import * as store from '../store'
import type { Store } from '../data'
import { Icon } from '../icons'

/**
 * Экран «магазин закрыт»: пауза (не оплачен тариф), блокировка или заявка на проверке.
 * Продавец видит свой тариф и способы оплаты, отправляет чек — и как только Парвиз
 * подтверждает оплату, программа открывается сама (страница сама проверяет доступ).
 */
export const SUPPORT_PHONE = '907 97 22 95'
export const SUPPORT_PHONE_TEL = '+992907972295'

export default function AccessLockScreen(p: {
  store: Store
  headStore: Store
  notify: (m: string) => void
  /** Флаг «доступ появился» — продавец может работать дальше. */
  onUnlocked: () => void
  onLogout: () => void
}) {
  const access = p.headStore.access || p.store.access
  const blocked = access === 'blocked'
  const pending = access === 'pending'

  const [plans, setPlans] = useState<store.PlanRow[]>([])
  const [cards, setCards] = useState<store.PaymentCard[]>([])
  const [payments, setPayments] = useState<store.SellerPayment[]>([])
  const [planCode, setPlanCode] = useState(p.headStore.plan || 'base')
  const [receiptText, setReceiptText] = useState('')
  const [note, setNote] = useState('')
  const [receiptUrl, setReceiptUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [sent, setSent] = useState(false)

  const reload = useCallback(() => {
    store.loadPlans().then((list) => setPlans(list.filter((x) => x.active && !x.isTrial)))
    store.loadPaymentCards().then((list) => setCards(list.filter((c) => c.active)))
    store.loadMySellerPayments(p.headStore.id).then(setPayments)
  }, [p.headStore.id])

  useEffect(() => { reload() }, [reload])

  // Проверяем доступ сами: как только Парвиз подтвердит оплату — экран закроется.
  useEffect(() => {
    let alive = true
    const tick = () => {
      store.getSellerAccess(p.store.id).then((r) => {
        if (!alive) return
        const a = r.store?.access
        if (r.allowed || a === 'active' || a === 'trial') p.onUnlocked()
      })
    }
    tick()
    const t = setInterval(tick, 20000)
    return () => { alive = false; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.store.id])

  const plan = useMemo(
    () => plans.find((x) => x.code === planCode) || plans[0] || null,
    [plans, planCode],
  )
  const waiting = payments.some((x) => x.status === 'pending') || sent

  async function onFile(files: FileList | null) {
    const file = files?.[0]
    if (!file) return
    setUploading(true)
    const r = await store.uploadReceiptPhoto(p.headStore.id, file, file.name)
    setUploading(false)
    if (!r.ok || !r.url) {
      p.notify('⚠️ ' + (r.error || 'Не удалось загрузить чек'))
      return
    }
    setReceiptUrl(r.url)
    p.notify('🧾 Чек прикреплён')
  }

  async function send() {
    if (!plan) return
    if (!receiptUrl && !receiptText.trim()) {
      p.notify('⚠️ Прикрепите фото чека или напишите текст перевода')
      return
    }
    setBusy(true)
    const r = await store.submitSellerPayment({
      storeId: p.headStore.id,
      planCode: plan.code,
      receiptUrl: receiptUrl.trim(),
      receiptText: receiptText.trim(),
      note: note.trim(),
    })
    setBusy(false)
    if (!r.ok) {
      p.notify('⚠️ ' + (r.error || 'Чек не отправился'))
      return
    }
    setSent(true)
    setReceiptText('')
    setReceiptUrl('')
    p.notify('🧾 Чек отправлен — как только оплату подтвердят, программа откроется сама')
    reload()
  }

  async function checkNow() {
    setChecking(true)
    const r = await store.getSellerAccess(p.store.id)
    setChecking(false)
    const a = r.store?.access
    if (r.allowed || a === 'active' || a === 'trial') {
      p.onUnlocked()
      return
    }
    p.notify('Ещё нет подтверждения — позвоните по номеру ниже, если оплата прошла давно')
  }

  const title = pending
    ? '⏳ Заявка на рассмотрении'
    : blocked
      ? '⛔ Магазин заблокирован'
      : '⏸ Магазин на паузе'
  const subtitle = pending
    ? 'Аккаунт ещё не подтверждён. Позвоните Парвизу — включим доступ.'
    : blocked
      ? 'Доступ закрыт. Ниже — ваш тариф и способы оплаты: оплатите, и программа откроется сама.'
      : 'Тариф не оплачен, поэтому магазин закрыт для покупателей. Оплатите — и он заработает снова.'

  return (
    <div className="lock-wrap">
      <div className="lock-card">
        <div className={`lock-badge ${blocked ? 'bad' : pending ? 'wait' : 'pause'}`}>
          <Icon e={pending ? '⏳' : blocked ? '⛔' : '⏸'} />
        </div>
        <h2>{title}</h2>
        <p className="lock-sub">{subtitle}</p>

        <div className="lock-store">
          <b>{p.headStore.name}</b>
          <span>{p.headStore.city}{p.headStore.address ? ` · ${p.headStore.address}` : ''}</span>
        </div>

        <div className="lock-plan">
          <div>
            <small>Тариф</small>
            <b>{plan?.name || p.headStore.plan || 'Не выбран'}</b>
          </div>
          <div>
            <small>Цена</small>
            <b>{plan ? `${fmt(plan.price)} с.` : '—'}</b>
          </div>
          <div>
            <small>{pending ? 'Статус' : 'Оплачено до'}</small>
            <b>{pending ? 'ждём подтверждения' : p.headStore.paidUntil || '—'}</b>
          </div>
        </div>

        <a className="lock-call" href={`tel:${SUPPORT_PHONE_TEL}`}>
          <Icon e="📞" /> Позвонить: {SUPPORT_PHONE}
        </a>

        {!pending && (
          <div className="lock-pay">
            <h3>Оплатить тариф</h3>
            {cards.length ? (
              <div className="lock-cards">
                {cards.map((c) => (
                  <div className="lock-card-row" key={c.id}>
                    <div>
                      <small>{c.bank || c.title || 'Карта'}</small>
                      <b>{c.cardNumber || c.phone}</b>
                      {c.holder && <em>{c.holder}</em>}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const value = c.cardNumber || c.phone
                        try {
                          navigator.clipboard?.writeText(value)
                          p.notify('📋 Скопировано: ' + value)
                        } catch {
                          p.notify('Номер: ' + value)
                        }
                      }}
                    >
                      Скопировать
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="lock-empty">Реквизиты не заполнены — позвоните по номеру выше, подскажем, куда перевести.</div>
            )}

            {plans.length > 1 && (
              <select value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
                {plans.map((x) => (
                  <option key={x.code} value={x.code}>{x.name} — {fmt(x.price)} с.</option>
                ))}
              </select>
            )}

            <label className="lock-file">
              <input type="file" accept="image/*" hidden disabled={uploading} onChange={(e) => onFile(e.target.files)} />
              <b>{uploading ? 'Загружаем…' : receiptUrl ? '✓ Чек прикреплён — можно отправлять' : '📷 Прикрепить фото чека'}</b>
            </label>
            <textarea
              placeholder="Или напишите текст перевода: сумма, дата, номер карты отправителя"
              value={receiptText}
              onChange={(e) => setReceiptText(e.target.value)}
              rows={3}
            />
            <input placeholder="Комментарий (необязательно)" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="lock-send" disabled={busy} onClick={send}>
              {busy ? 'Отправляем…' : 'Отправить чек на проверку'}
            </button>
            {waiting && <div className="lock-wait">Чек уже отправлен — ждём подтверждения. Программа откроется сама.</div>}
          </div>
        )}

        <div className="lock-actions">
          <button onClick={checkNow} disabled={checking}>{checking ? 'Проверяем…' : 'Проверить доступ'}</button>
          <button onClick={p.onLogout}>Выйти</button>
        </div>
      </div>
    </div>
  )
}

function fmt(n: number) {
  return new Intl.NumberFormat('ru-RU').format(Math.round(n)).replace(/\u00a0/g, ' ')
}
