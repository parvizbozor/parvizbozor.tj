// BozorTJ · общие экраны входа и восстановления пароля.
//
// Сделано по образцу окна входа SmartMaktab (admin/index.html):
//   • эмблема + бейдж + заголовок;
//   • поле пароля с глазиком;
//   • рядом с «Войти» — кнопка «Забыли пароль?», которая отправляет
//     ссылку для задания пароля на почту;
//   • экран «Задайте новый пароль» — открывается по ссылке из письма.
//
// Отличие BozorTJ: у магазинов почта синтетическая (<логин>@bozortj.local),
// поэтому сервер (Edge Function «password-reset») сам выбирает канал:
// письмо на настоящую почту или заявка владельцу в панель.

import { useState } from 'react'
import * as store from './store'

export const CIRILLIC_RE = /[\u0400-\u04FF]/

/** Система предупреждает, если в логине набрали кириллицей (как в SmartMaktab). */
export function hasCirillic(value: string): boolean {
  return CIRILLIC_RE.test(String(value || ''))
}

export function PasswordInput(p: {
  value: string
  onChange: (v: string) => void
  autoComplete?: string
  placeholder?: string
}) {
  const [shown, setShown] = useState(false)
  return (
    <div className="pass-wrap">
      <input
        type={shown ? 'text' : 'password'}
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        placeholder={p.placeholder || '••••••••'}
        lang="en"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoComplete={p.autoComplete || 'current-password'}
      />
      <button
        type="button"
        className="pass-eye"
        aria-label={shown ? 'Скрыть пароль' : 'Показать пароль'}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
      >
        {shown ? '🙈' : '👁'}
      </button>
    </div>
  )
}

/**
 * Кнопка «Забыли пароль?» — панель внутри окна входа.
 * Ничего не выдумывает: спрашивает логин и просит сервер прислать ссылку.
 */
export function ResetPasswordPanel(p: {
  page: 'parviz' | 'seller' | 'shop'
  defaultLogin?: string
  onBack: () => void
}) {
  const [login, setLogin] = useState(p.defaultLogin || '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [done, setDone] = useState<{ channel: store.ResetChannel; email: string; login: string; reason: string } | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!login.trim()) { setMsg({ type: 'err', text: 'Введи свой логин или почту.' }); return }
    setBusy(true); setMsg(null)
    const r = await store.requestPasswordReset(login.trim(), p.page)
    setBusy(false)
    if (!r.ok) { setMsg({ type: 'err', text: r.error || 'Не удалось отправить запрос.' }); return }
    setDone({
      channel: r.channel || 'owner',
      email: r.emailMasked || '',
      login: r.login || login.trim(),
      reason: r.reason || '',
    })
    if (r.channel === 'email') setMsg({ type: 'ok', text: `✅ Ссылка отправлена на ${r.emailMasked || 'твою почту'}` })
    else setMsg({ type: 'ok', text: '✅ Заявка передана владельцу платформы' })
  }

  return (
    <form className="login-card" onSubmit={submit}>
      <div className="login-hero">
        <img className="login-emblem" src="./bozortj-icon.png" alt="BozorTJ" />
        <span className="login-badge">🔑 Восстановление пароля</span>
        <h2>Забыли пароль?</h2>
      </div>
      <p>
        Введи свой логин (или почту, если привязывал). Если у аккаунта есть настоящая
        почта — придёт письмо со ссылкой, по ней сам задашь новый пароль.
        Если почты нет — заявка уйдёт владельцу, он выдаст новый пароль.
      </p>

      {!done && (
        <>
          <div className="field">
            <label>Логин или почта</label>
            <input
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              placeholder="например 030303"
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
          <div className="login-actions">
            <button className="btn-primary" type="submit" disabled={busy}>
              {busy ? 'Отправляем…' : 'Отправить ссылку'}
            </button>
            <button className="btn-alt" type="button" onClick={p.onBack}>← Назад ко входу</button>
          </div>
        </>
      )}

      {done?.channel === 'email' && (
        <div className="note-box" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}>
          <b>Письмо отправлено на {done.email || 'почту аккаунта'}.</b><br />
          Открой ссылку из письма (загляни и в «Спам») — сайт сразу предложит задать новый пароль.
          Ссылка живёт 1 час и срабатывает один раз.
        </div>
      )}

      {done?.channel === 'owner' && (
        <div className="note-box" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}>
          <b>Заявка принята.</b><br />
          {done.reason === 'mail_rate_limited'
            ? 'Письмо с подтверждением отправить не удалось, поэтому заявка сразу ушла владельцу. '
            : 'У аккаунта нет настоящей почты, поэтому заявка ушла владельцу. '}
          Напиши Парвизу и назови логин <b>{done.login}</b> — он выдаст новый пароль
          (Настройки → «👥 Пользователи» → «🔑 Новый пароль»).
        </div>
      )}

      {msg && msg.type === 'err' && (
        <div className="note-box" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
          {msg.text}
        </div>
      )}

      {done && (
        <div className="login-actions" style={{ marginTop: 12 }}>
          <button className="btn-primary" type="button" onClick={p.onBack}>Понятно, ко входу</button>
        </div>
      )}
    </form>
  )
}

/** Экран «задайте новый пароль» — открывается по ссылке из письма. */
export function RecoveryScreen(p: {
  errorText?: string
  onSave: (password: string) => Promise<{ ok: boolean; error?: string }>
  onCancel: () => void
}) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    p.errorText ? { type: 'err', text: 'Ссылка уже недействительна — запроси новую кнопкой «Забыли пароль?».' } : null,
  )

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (pw.length < 6) { setMsg({ type: 'err', text: 'Пароль слишком короткий — минимум 6 символов.' }); return }
    if (pw !== pw2) { setMsg({ type: 'err', text: 'Пароли не совпадают.' }); return }
    setBusy(true); setMsg(null)
    const r = await p.onSave(pw)
    setBusy(false)
    if (!r.ok) { setMsg({ type: 'err', text: r.error || 'Не удалось сохранить пароль.' }); return }
    setMsg({ type: 'ok', text: '✅ Пароль обновлён — теперь войди с новым паролем.' })
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-hero">
          <img className="login-emblem" src="./bozortj-icon.png" alt="BozorTJ" />
          <span className="login-badge">🔐 Ссылка из письма</span>
          <h2>Новый пароль</h2>
        </div>
        <p>Придумай новый пароль для своего аккаунта. Минимум 6 символов.</p>
        <div className="field">
          <label>Новый пароль</label>
          <PasswordInput value={pw} onChange={setPw} autoComplete="new-password" />
        </div>
        <div className="field">
          <label>Повтори пароль</label>
          <PasswordInput value={pw2} onChange={setPw2} autoComplete="new-password" />
        </div>
        {msg && (
          <div
            className="note-box"
            style={msg.type === 'ok'
              ? { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }
              : { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}
          >
            {msg.text}
          </div>
        )}
        <div className="login-actions">
          <button className="btn-primary" type="submit" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить пароль'}</button>
          <button className="btn-alt" type="button" onClick={p.onCancel}>Отмена</button>
        </div>
      </form>
    </div>
  )
}
