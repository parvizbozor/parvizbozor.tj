// Переключатель языка и вопрос о языке при первом запуске.
// Цвета вынесены в src/lang.css: кнопки должны читаться в светлой и тёмной теме.

import { useEffect, useState, type ReactNode } from 'react'
import '../lang.css'
import { startTranslator } from '../lib/tg'
import {
  LANG_OPTIONS,
  detectLang,
  getLang,
  needsLangChoice,
  setLang,
  subscribeLang,
  t,
  type Lang,
} from '../lib/i18n'

// Переводчик интерфейса включаем сразу: он сам смотрит на выбранный язык.
startTranslator()

export function useLang(): Lang {
  const [lang, setLocal] = useState<Lang>(getLang)
  useEffect(() => subscribeLang(() => setLocal(getLang())), [])
  return lang
}

/** Две маленькие кнопки: 🇹🇯 / 🇷🇺. */
export function LanguageSwitch() {
  const lang = useLang()
  return (
    <div className="lang-switch">
      {LANG_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => setLang(opt.value)}
          className={opt.value === lang ? 'lang-chip on' : 'lang-chip'}
          aria-pressed={opt.value === lang}
        >
          {opt.value === 'tg' ? '🇹🇯 ТҶ' : '🇷🇺 РУ'}
        </button>
      ))}
    </div>
  )
}

/**
 * Первый запуск: спрашиваем язык. Дальше выбор запоминается,
 * и этот блок просто показывает содержимое.
 */
export function LanguageGate({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<boolean>(() => needsLangChoice())
  useLang()

  // Первый запуск: сначала ТОЛЬКО окно выбора языка, остальные окна — после выбора.
  if (!ask) return <>{children}</>

  const choose = (lang: Lang) => {
    setLang(lang)
    setAsk(false)
  }

  return (
    <div className="lang-gate-backdrop lang-gate-first" role="dialog" aria-modal="true">
      <div className="lang-gate">
        <h2 className="lang-gate-title">Выберите язык</h2>
        <div className="lang-gate-sub">Забонро интихоб кунед</div>
        <p className="lang-gate-hint">{t('lang.hint')}</p>
        <div className="lang-gate-list">
          <button type="button" className="lang-gate-btn" onClick={() => choose('tg')}>
            <span className="lang-gate-flag">🇹🇯</span>
            <span>Тоҷикӣ</span>
          </button>
          <button type="button" className="lang-gate-btn" onClick={() => choose('ru')}>
            <span className="lang-gate-flag">🇷🇺</span>
            <span>Русский</span>
          </button>
        </div>
        <button type="button" className="lang-gate-continue" onClick={() => choose(detectLang())}>
          {t('lang.continue')}
        </button>
      </div>
    </div>
  )
}
