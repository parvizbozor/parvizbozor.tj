// BozorTJ · программа покупателя — полноценный экран профиля.
//
// Что можно сделать:
//   • изменить имя, телефон и город;
//   • сменить логин (через Edge Function «change-login» — логин это email в Auth);
//   • сменить пароль (supabase.auth.updateUser под своей сессией);
//   • выбрать адрес доставки (справочник Таджикистана);
//   • переключить светлую/тёмную тему;
//   • выйти из аккаунта.
import { useEffect, useMemo, useState } from 'react'
import { LanguageSwitch, useLang } from './components/lang'
import { APP_CONTACT, APP_OWNER, APP_VERSION, PRIVACY_URL, TERMS_URL } from './lib/legal'
import { BUYER_RULES } from './lib/rules'
import * as store from './store'
import { formatAddress, type AddressValue } from './lib/locations'

interface Props {
  buyer: store.BuyerProfile | null
  address: AddressValue | null
  ordersCount: number
  favsCount: number
  cartCount: number
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onAddress: () => void
  /** Открыть экран избранного со списком товаров. */
  onFavs: () => void
  onBack: () => void
  onLogin: () => void
  onLogout: () => void
  onProfileChange: (buyer: store.BuyerProfile) => void
  /** Переключиться в программу продавца (одно приложение на всех). */
  onSwitchToSeller: () => void
  notify: (msg: string) => void
}

export default function BuyerProfile(props: Props) {
  const { buyer, notify } = props
  const lang = useLang()
  const [fullName, setFullName] = useState(buyer?.fullName || '')
  const [phone, setPhone] = useState(buyer?.phone || '')
  const [city, setCity] = useState(buyer?.city || '')
  const [savingProfile, setSavingProfile] = useState(false)

  const [newLogin, setNewLogin] = useState('')
  const [savingLogin, setSavingLogin] = useState(false)

  const [pass1, setPass1] = useState('')
  const [pass2, setPass2] = useState('')
  const [savingPass, setSavingPass] = useState(false)

  const [openSection, setOpenSection] = useState<'none' | 'login' | 'password'>('none')
  const [error, setError] = useState('')

  useEffect(() => {
    setFullName(buyer?.fullName || '')
    setPhone(buyer?.phone || '')
    setCity(buyer?.city || '')
  }, [buyer?.email, buyer?.fullName, buyer?.phone, buyer?.city])

  const initials = useMemo(() => {
    const source = (buyer?.fullName || buyer?.login || '?').trim()
    return source
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('')
  }, [buyer?.fullName, buyer?.login])

  const profileDirty =
    !!buyer &&
    (fullName.trim() !== (buyer.fullName || '') || phone.trim() !== (buyer.phone || '') || city.trim() !== (buyer.city || ''))

  async function saveProfile() {
    setError('')
    if (fullName.trim().length < 2) {
      setError('Напиши имя — минимум 2 символа.')
      return
    }
    setSavingProfile(true)
    const r = await store.updateMyProfile({ fullName, phone, city })
    setSavingProfile(false)
    if (!r.ok) {
      setError(r.error || 'Не удалось сохранить.')
      return
    }
    props.onProfileChange({ ...buyer!, fullName: fullName.trim(), phone: phone.trim(), city: city.trim() })
    notify('✅ Профиль сохранён')
  }

  async function saveLogin() {
    setError('')
    if (newLogin.trim().length < 3) {
      setError('Логин — минимум 3 символа: латиница, цифры, точка, дефис.')
      return
    }
    setSavingLogin(true)
    const r = await store.changeMyLogin(newLogin)
    setSavingLogin(false)
    if (!r.ok) {
      setError(r.error || 'Не удалось сменить логин.')
      return
    }
    props.onProfileChange({ ...buyer!, login: r.login || newLogin.trim().toLowerCase() })
    setNewLogin('')
    setOpenSection('none')
    notify('✅ Логин изменён. Входить теперь нужно с новым логином.')
  }

  async function savePassword() {
    setError('')
    if (pass1.length < 6) {
      setError('Пароль — минимум 6 символов.')
      return
    }
    if (pass1 !== pass2) {
      setError('Пароли не совпадают.')
      return
    }
    setSavingPass(true)
    const r = await store.changeMyPassword(pass1)
    setSavingPass(false)
    if (!r.ok) {
      setError(r.error || 'Не удалось сменить пароль.')
      return
    }
    setPass1('')
    setPass2('')
    setOpenSection('none')
    notify('✅ Пароль изменён')
  }

  if (!buyer) {
    return (
      <div className="profile">
        <div className="back-row">
          <button onClick={props.onBack}>←</button>
          <h3>Профиль</h3>
        </div>
        <div className="profile-guest">
          <div className="profile-avatar guest">👤</div>
          <h2>Ты пока гость</h2>
          <p>Покупать можно и без аккаунта. Но с аккаунтом удобнее: заказы, адрес доставки и избранное сохраняются.</p>
          <button className="btn-primary" onClick={props.onLogin}>Войти или создать аккаунт</button>
          <button className="btn-outline" onClick={props.onBack}>Продолжить как гость</button>
        </div>

        <div className="profile-block">
          <button className="profile-row" onClick={props.onFavs}>
          <span className="pr-ic">❤️</span>
          <span className="pr-text"><b>Избранное</b><small>{props.favsCount > 0 ? `${props.favsCount} товаров сохранено` : 'Пока пусто — нажми сердечко у товара'}</small></span>
        </button>
        <button className="profile-row" onClick={props.onToggleTheme}>
            <span className="pr-ic">{props.theme === 'dark' ? '🌙' : '☀️'}</span>
            <span className="pr-text"><b>Тема оформления</b><small>{props.theme === 'dark' ? 'Тёмная' : 'Светлая'} — нажми, чтобы сменить</small></span>
            <span className="pr-arrow">›</span>
          </button>
          <button className="profile-row" onClick={props.onAddress}>
            <span className="pr-ic">📍</span>
            <span className="pr-text"><b>Адрес доставки</b><small>{formatAddress(props.address) || 'Не выбран'}</small></span>
            <span className="pr-arrow">›</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="profile">
      <div className="back-row">
        <button onClick={props.onBack}>←</button>
        <h3>Мой профиль</h3>
      </div>

      <div className="profile-hero">
        <div className="profile-avatar">{initials || '👤'}</div>
        <div className="profile-hero-text">
          <b>{buyer.fullName || 'Без имени'}</b>
          <span>@{buyer.login || buyer.email}</span>
          <span className="profile-role">Покупатель</span>
        </div>
      </div>

      <div className="profile-stats">
        <div><b>{props.ordersCount}</b><span>заказов</span></div>
        <button type="button" className="stat-btn" onClick={props.onFavs}><b>{props.favsCount}</b><span>в избранном</span></button>
        <div><b>{props.cartCount}</b><span>в корзине</span></div>
      </div>

      {error && <div className="note-box" style={{ margin: '0 14px 10px', background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>⚠️ {error}</div>}

      <div className="profile-block">
        <div className="profile-block-title">Личные данные</div>
        <div className="field"><label>Имя и фамилия</label><input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Фарход Ахмедов" /></div>
        <div className="field"><label>Телефон</label><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+992 90 000 00 00" inputMode="tel" /></div>
        <div className="field"><label>Город</label><input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Душанбе" /></div>
        <button className="btn-primary" style={{ width: '100%' }} disabled={savingProfile || !profileDirty} onClick={saveProfile}>
          {savingProfile ? 'Сохраняем…' : profileDirty ? 'Сохранить изменения' : 'Всё сохранено'}
        </button>
      </div>

      <div className="profile-block">
        <div className="profile-block-title">Язык / Забон</div>
        <div className="profile-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="pr-ic">🌐</span>
          <span className="pr-text"><b>{lang === 'tg' ? 'Тоҷикӣ' : 'Русский'}</b><small>РУ / ТҶ</small></span>
          <LanguageSwitch />
        </div>
      </div>

      <div className="profile-block">
        <div className="profile-block-title">Безопасность</div>
        <button className="profile-row" onClick={() => { setOpenSection(openSection === 'login' ? 'none' : 'login'); setError('') }}>
          <span className="pr-ic">🔑</span>
          <span className="pr-text"><b>Логин</b><small>@{buyer.login || buyer.email}</small></span>
          <span className="pr-arrow">{openSection === 'login' ? '▴' : '›'}</span>
        </button>
        {openSection === 'login' && (
          <div className="profile-sub">
            <div className="field"><label>Новый логин</label><input value={newLogin} onChange={(e) => setNewLogin(e.target.value)} placeholder="farhod.2027" autoCapitalize="none" /></div>
            <button className="btn-primary" style={{ width: '100%' }} disabled={savingLogin} onClick={saveLogin}>
              {savingLogin ? 'Меняем…' : 'Сменить логин'}
            </button>
            <p className="hint">После смены входить нужно с новым логином. Пароль остаётся прежним.</p>
          </div>
        )}

        <button className="profile-row" onClick={() => { setOpenSection(openSection === 'password' ? 'none' : 'password'); setError('') }}>
          <span className="pr-ic">🔒</span>
          <span className="pr-text"><b>Пароль</b><small>Сменить пароль</small></span>
          <span className="pr-arrow">{openSection === 'password' ? '▴' : '›'}</span>
        </button>
        {openSection === 'password' && (
          <div className="profile-sub">
            <div className="field"><label>Новый пароль</label><input type="password" value={pass1} onChange={(e) => setPass1(e.target.value)} placeholder="минимум 6 символов" /></div>
            <div className="field"><label>Повтори пароль</label><input type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} placeholder="ещё раз" /></div>
            <button className="btn-primary" style={{ width: '100%' }} disabled={savingPass} onClick={savePassword}>
              {savingPass ? 'Меняем…' : 'Сменить пароль'}
            </button>
          </div>
        )}
      </div>

      <div className="profile-block">
        <div className="profile-block-title">Удобства</div>
        <button className="profile-row" onClick={props.onToggleTheme}>
          <span className="pr-ic">{props.theme === 'dark' ? '🌙' : '☀️'}</span>
          <span className="pr-text"><b>Тема</b><small>{props.theme === 'dark' ? 'Тёмная' : 'Светлая'}</small></span>
          <span className="pr-switch">{props.theme === 'dark' ? 'вкл' : 'выкл'}</span>
        </button>
        <button className="profile-row" onClick={props.onAddress}>
          <span className="pr-ic">📍</span>
          <span className="pr-text"><b>Адрес доставки</b><small>{formatAddress(props.address) || 'Не выбран'}</small></span>
          <span className="pr-arrow">›</span>
        </button>
        <div className="profile-row plain">
          <span className="pr-ic">📧</span>
          <span className="pr-text"><b>Почта для входа</b><small>{buyer.email}</small></span>
        </div>
      </div>

      <div className="profile-block">
        <div className="profile-block-title">Программы</div>
        <button className="profile-row" onClick={props.onSwitchToSeller}>
          <span className="pr-ic">🏪</span>
          <span className="pr-text"><b>Я ещё и продавец</b><small>Переключиться в панель магазина</small></span>
          <span className="pr-arrow">›</span>
        </button>
      </div>

      <div style={{ padding: '4px 14px 28px' }}>
        <div className="profile-block">
          <div className="profile-block-title">Правила BozorTJ для покупателя</div>
          <ol className="rules-list">
            {BUYER_RULES.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ol>
        </div>

        <div className="profile-block">
        <div className="profile-block-title">О программе / Дар бораи барнома</div>
        <a className="profile-row" href={PRIVACY_URL} target="_blank" rel="noreferrer">
          <span className="pr-ic">🔒</span>
          <span className="pr-text"><b>Политика конфиденциальности</b><small>Сиёсати махфият</small></span>
          <span className="pr-arrow">›</span>
        </a>
        <a className="profile-row" href={TERMS_URL} target="_blank" rel="noreferrer">
          <span className="pr-ic">📄</span>
          <span className="pr-text"><b>Пользовательское соглашение</b><small>Шартномаи корбар</small></span>
          <span className="pr-arrow">›</span>
        </a>
        <div className="profile-row plain">
          <span className="pr-ic">ℹ️</span>
          <span className="pr-text"><b>BozorTJ · версия {APP_VERSION}</b><small>{APP_OWNER} · {APP_CONTACT}</small></span>
        </div>
      </div>

      <button className="btn-outline danger" style={{ width: '100%' }} onClick={props.onLogout}>Выйти из аккаунта</button>
      </div>
    </div>
  )
}
