// BozorTJ · экран выбора программы при запуске (одно приложение на всех).
//
// Приложение в Google Play — одно. При первом запуске этот экран спрашивает:
// «покупатель или продавец». Выбор запоминается (bozortj.role) и дальше
// программа открывается сразу, без вопросов: экран выбора показывается только
// при первом запуске или когда человек сам нажал «Сменить программу».
//
// Панель Парвиза обычному человеку не показываем: она открывается по прямой
// ссылке parviz.html, по адресу index.html?admin=1 или пятью быстрыми нажатиями
// по логотипу BozorTJ.
import { useEffect, useRef, useState } from 'react'
import { PRIVACY_URL, TERMS_URL } from './lib/legal'
import { createRoot } from 'react-dom/client'
import { hideBoot } from './lib/boot'
import './index.css'
import './sea-theme.css'
import './program.css'
import { Icon } from './icons'
import { initTheme } from './lib/theme'
import { clearRole, goToRole, roleTitle, saveRole, storedRole, type AppRole } from './lib/role'
import { clearCache } from './lib/cache'
import DesktopDownload from './components/desktop-download'

initTheme()

const CHOICES: { role: AppRole; ic: string; title: string; text: string }[] = [
  {
    role: 'buyer',
    ic: '🛒',
    title: 'Я покупатель',
    text: 'Каталог, скидки, корзина и заказы с доставкой по Таджикистану.',
  },
  {
    role: 'seller',
    ic: '🏪',
    title: 'Я продавец',
    text: 'Панель магазина: товары, склад, филиалы, заказы и тариф.',
  },
]

/** Сколько ждём перед автозапуском, чтобы успеть нажать «Сменить программу». */
const AUTO_OPEN_DELAY = 700

function query(name: string): string {
  try {
    return new URLSearchParams(window.location.search).get(name) || ''
  } catch {
    return ''
  }
}

function Entry() {
  const saved = storedRole()
  // ?change=1 — заставляем показать выбор программы.
  const forceChange = Boolean(query('change') || query('choose'))
  // ?admin=1 или #admin — показываем кнопку панели Парвиза.
  const [adminVisible, setAdminVisible] = useState(
    () => Boolean(query('admin')) || window.location.hash.toLowerCase() === '#admin',
  )
  const [choice, setChoice] = useState<AppRole | null>(saved)
  const [changing, setChanging] = useState(forceChange)
  const [autoOpening, setAutoOpening] = useState(Boolean(saved) && !forceChange)
  const taps = useRef<number[]>([])

  // Один раз выбрал — и дальше программа открывается сама.
  useEffect(() => {
    if (!saved || forceChange || changing) return
    const timer = setTimeout(() => {
      setAutoOpening(false)
      goToRole(saved)
    }, AUTO_OPEN_DELAY)
    return () => clearTimeout(timer)
  }, [saved, forceChange, changing])

  function start(role: AppRole) {
    setChoice(role)
    saveRole(role)
    goToRole(role)
  }

  function change() {
    setAutoOpening(false)
    setChanging(true)
    clearRole()
  }

  /** Пять быстрых нажатий по логотипу открывают вход в панель Парвиза. */
  function tapLogo() {
    const now = Date.now()
    taps.current = [...taps.current.filter((t) => now - t < 2500), now]
    if (taps.current.length >= 5) {
      taps.current = []
      setAdminVisible(true)
    }
  }

  // Автозапуск: показываем заставку «открываем программу», а не выбор роли —
  // иначе экран выбора мигал на мгновение перед входом.
  if (autoOpening && saved && !changing) {
    return (
      <div className="pick-wrap">
        <div className="pick-head">
          <img src="./bozortj-icon.png" alt="BozorTJ" onClick={tapLogo} style={{ cursor: 'pointer' }} />
          <h1>Bozor<b>TJ</b></h1>
          <p>Открываем программу «{roleTitle(saved)}»…</p>
        </div>
        <div className="boot-open"><span /></div>
        <div className="pick-actions">
          <button className="pick-ghost" onClick={change}>Сменить программу</button>
        </div>
        <div className="pick-foot">BozorTJ · маркетплейс Таджикистана</div>
      </div>
    )
  }

  const picked = CHOICES.find((c) => c.role === choice) || null
  const showPicker = !saved || changing

  return (
    <div className="pick-wrap">
      <div className="pick-head">
        <img src="./bozortj-icon.png" alt="BozorTJ" onClick={tapLogo} style={{ cursor: 'pointer' }} />
        <h1>Bozor<b>TJ</b></h1>
        <p>
          {autoOpening && saved
            ? `Открываем программу «${roleTitle(saved)}»…`
            : showPicker
              ? 'Одно приложение — две программы. Кем вы будете?'
              : `В прошлый раз вы открывали программу «${roleTitle(saved)}». Продолжить?`}
        </p>
      </div>

      {showPicker && (
        <div className="pick-grid">
          {CHOICES.map((c) => (
            <button
              key={c.role}
              className={`pick-card ${choice === c.role ? 'on' : ''}`}
              onClick={() => setChoice(c.role)}
            >
              <span className="pick-ic"><Icon e={c.ic} /></span>
              <span className="pick-txt">
                <b>{c.title}</b>
                <small>{c.text}</small>
              </span>
              <span className="pick-go">{choice === c.role ? '✓' : '›'}</span>
            </button>
          ))}
        </div>
      )}

      <div className="pick-actions">
        {showPicker ? (
          <button className="pick-primary" disabled={!picked} onClick={() => picked && start(picked.role)}>
            {picked ? `Открыть: ${roleTitle(picked.role)}` : 'Выберите, кем вы будете'}
          </button>
        ) : (
          <button className="pick-primary" onClick={() => saved && start(saved)}>
            Продолжить как {saved ? roleTitle(saved).toLowerCase() : ''}
          </button>
        )}
        {saved && (
          <button className="pick-ghost" onClick={change}>
            Сменить программу
          </button>
        )}
        {adminVisible && (
          <button
            className="pick-ghost"
            onClick={() => {
              clearCache()
              window.location.href = './parviz.html'
            }}
          >
            👑 Админка Парвиза
          </button>
        )}
      </div>

      <DesktopDownload compact />
      <div className="pick-foot">
        BozorTJ · маркетплейс Таджикистана · выбор запоминается, поменять можно здесь
      </div>
      <div className="pick-foot" style={{ display: 'flex', gap: 14, justifyContent: 'center', flexWrap: 'wrap', paddingBottom: 18 }}>
        <a href={PRIVACY_URL} style={{ color: '#1d4ed8', fontWeight: 700 }}>Политика конфиденциальности</a>
        <a href={TERMS_URL} style={{ color: '#1d4ed8', fontWeight: 700 }}>Пользовательское соглашение</a>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Entry />)
hideBoot()
