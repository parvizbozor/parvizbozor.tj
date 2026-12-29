// BozorTJ · экран выбора программы при запуске (одно приложение на всех).
//
// Приложение в Google Play — одно. При первом запуске этот экран спрашивает:
// «покупатель или продавец». Выбор запоминается (bozortj.role) и дальше
// приложение сразу открывает нужную часть, а поменять решение можно здесь же
// или в настройках.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './sea-theme.css'
import './program.css'
import { Icon } from './icons'
import { initTheme } from './lib/theme'
import { clearRole, goToRole, roleTitle, saveRole, storedRole, type AppRole } from './lib/role'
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

function Entry() {
  const saved = storedRole()
  const [choice, setChoice] = useState<AppRole | null>(saved)
  const [changing, setChanging] = useState(false)

  function start(role: AppRole) {
    setChoice(role)
    saveRole(role)
    goToRole(role)
  }

  const picked = CHOICES.find((c) => c.role === choice) || null

  return (
    <div className="pick-wrap">
      <div className="pick-head">
        <img src="./bozortj-icon.png" alt="BozorTJ" />
        <h1>Bozor<b>TJ</b></h1>
        <p>
          {saved && !changing
            ? `В прошлый раз вы открывали программу «${roleTitle(saved)}». Продолжить?`
            : 'Одно приложение — две программы. Кем вы будете?'}
        </p>
      </div>

      {(!saved || changing) && (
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
        {saved && !changing ? (
          <>
            <button className="pick-primary" onClick={() => start(saved)}>
              Продолжить как {roleTitle(saved).toLowerCase()}
            </button>
            <button className="pick-ghost" onClick={() => { setChanging(true); clearRole() }}>
              Сменить программу
            </button>
          </>
        ) : (
          <button className="pick-primary" disabled={!picked} onClick={() => picked && start(picked.role)}>
            {picked ? `Открыть: ${roleTitle(picked.role)}` : 'Выберите, кем вы будете'}
          </button>
        )}
        <button className="pick-ghost" onClick={() => { window.location.href = './parviz.html' }}>
          Админка Парвиза
        </button>
      </div>

      <DesktopDownload compact />
      <div className="pick-foot">BozorTJ · маркетплейс Таджикистана · выбор можно поменять в настройках</div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Entry />)
