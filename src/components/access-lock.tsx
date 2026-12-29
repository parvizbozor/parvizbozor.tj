import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../lib/i18n'
import { LanguageSwitch } from './lang'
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
      p.notify('⚠️ ' + (r.error || t('lock.noReceipt')))
      return
    }
    setReceiptUrl(r.url)
    p.notify('🧾 Чек прикреплён')
  }

  async function send() {
    if (!plan) return
    if (!receiptUrl) {
      p.notify('⚠️ Прикрепите фото чека из банка')
      return
    }
    setBusy(true)
    const r = await store.submitSellerPayment({
      storeId: p.headStore.id,
      planCode: plan.code,
      receiptUrl: receiptUrl.trim(),
      receiptText: '',
      note: note.trim(),
    })
    setBusy(false)
    if (!r.ok) {
      p.notify('⚠️ ' + (r.error || t('lock.sendFailed')))
      return
    }
    setSent(true)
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
    p.notify(t('lock.noConfirm'))
  }

  const title = pending
    ? '⏳ Заявка на рассмотрении'
    : blocked
      ? '⛔ Магазин заблокирован'
      : '⏸ Магазин на паузе'
  const subtitle = pending
    ? t('lock.unverified')
    : blocked
      ? t('lock.blocked')
      : t('lock.unpaidShop')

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
            <small>{t('lock.plan')}</small>
            <b>{plan?.name || p.headStore.plan || t('lock.notChosen')}</b>
          </div>
          <div>
            <small>{t('lock.price')}</small>
            <b>{plan ? `${fmt(plan.price)} с.` : '—'}</b>
          </div>
          <div>
            <small>{pending ? t('lock.status') : t('lock.paidUntil')}</small>
            <b>{pending ? t('lock.waitingConfirm') : p.headStore.paidUntil || '—'}</b>
          </div>
        </div>

        <a className="lock-call" href={`tel:${SUPPORT_PHONE_TEL}`}>
          <Icon e="📞" /> Позвонить: {SUPPORT_PHONE}
        </a>

        {!pending && (
          <div className="lock-pay">
            <h3 style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>{t('lock.title')}<LanguageSwitch /></h3>
            {cards.length ? (
              <div className="lock-cards">
                {cards.map((c) => (
                  <div className="lock-card-row" key={c.id}>
                    <div>
                      <small>{c.bank || c.title || t('lock.card')}</small>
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
              <div className="lock-empty">{t('lock.noRequisites')}</div>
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
              <b>{uploading ? t('lock.uploading') : receiptUrl ? t('lock.attached') : t('lock.attach')}</b>
            </label>
            <input placeholder={t('lock.note')} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="lock-send" disabled={busy} onClick={send}>
              {busy ? t('lock.busy') : t('lock.send')}
            </button>
            {waiting && <div className="lock-wait">{t('lock.sent')}</div>}
          </div>
        )}

        <div className="lock-actions">
          <button onClick={checkNow} disabled={checking}>{checking ? t('lock.checking') : t('lock.check')}</button>
          <button onClick={p.onLogout}>{t('lock.logout')}</button>
        </div>
      </div>
    </div>
  )
}

function fmt(n: number) {
  return new Intl.NumberFormat('ru-RU').format(Math.round(n)).replace(/\u00a0/g, ' ')
}
