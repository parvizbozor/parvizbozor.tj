// Переключатель языка и вопрос о языке при первом запуске.

import { useEffect, useState, type ReactNode } from 'react'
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

export function useLang(): Lang {
  const [lang, setLocal] = useState<Lang>(getLang)
  useEffect(() => subscribeLang(() => setLocal(getLang())), [])
  return lang
}

/** Две маленькие кнопки: 🇹🇯 / 🇷🇺. */
export function LanguageSwitch({ style }: { style?: React.CSSProperties }) {
  const lang = useLang()
  return (
    <div className="lang-switch" style={{ display: 'inline-flex', gap: 6, ...style }}>
      {LANG_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => setLang(opt.value)}
          className={opt.value === lang ? 'lang-chip on' : 'lang-chip'}
          style={{
            border: opt.value === lang ? '1px solid #2563eb' : '1px solid #cbd5e1',
            background: opt.value === lang ? '#eff6ff' : '#fff',
            color: '#0f172a',
            borderRadius: 999,
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {opt.flag} {opt.value === 'tg' ? 'ТҶ' : 'РУ'}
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

  if (!ask) return <>{children}</>

  const choose = (lang: Lang) => {
    setLang(lang)
    setAsk(false)
  }

  return (
    <>
      {children}
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9999,
          background: 'rgba(15,23,42,0.55)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 18,
        }}
      >
        <div
          style={{
            background: '#fff',
            color: '#0f172a',
            borderRadius: 18,
            padding: '22px 20px',
            maxWidth: 360,
            width: '100%',
            boxShadow: '0 20px 60px rgba(2,6,23,0.35)',
          }}
        >
          <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Выберите язык</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>Забонро интихоб кунед</div>
          <p style={{ fontSize: 13, color: '#475569', margin: '0 0 16px' }}>
            {t('lang.hint')}
          </p>
          <div style={{ display: 'grid', gap: 10 }}>
            <button
              type="button"
              onClick={() => choose('tg')}
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                border: '1px solid #cbd5e1',
                background: '#fff',
                fontSize: 16,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🇹🇯 Тоҷикӣ
            </button>
            <button
              type="button"
              onClick={() => choose('ru')}
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                border: '1px solid #cbd5e1',
                background: '#fff',
                fontSize: 16,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🇷🇺 Русский
            </button>
          </div>
          <button
            type="button"
            onClick={() => choose(detectLang())}
            style={{
              marginTop: 12,
              width: '100%',
              padding: '10px 12px',
              borderRadius: 12,
              border: 'none',
              background: '#eff6ff',
              color: '#1d4ed8',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('lang.continue')}
          </button>
        </div>
      </div>
    </>
  )
}
