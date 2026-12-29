// BozorTJ · блок «Программа для компьютера».
//
// Продавец может поставить BozorTJ на свой ПК прямо из панели магазина:
// кнопка ведёт на постоянную ссылку GitHub Releases, файл — официальный
// установщик BozorTJ-Setup.exe (сам выбирает 64 или 32 бита).
//
// Внутри программы для Windows блок не предлагает скачивать её саму, а
// показывает, что вы уже в ней, и даёт ссылку на новые версии.
import {
  DESKTOP_IA32_URL,
  DESKTOP_RELEASES_URL,
  DESKTOP_SETUP_URL,
  DESKTOP_X64_URL,
  isDesktopApp,
} from '../lib/desktop'

export default function DesktopDownload({ compact = false }: { compact?: boolean }) {
  const inApp = isDesktopApp()

  if (compact) {
    return (
      <p className="dl-compact">
        {inApp ? (
          <>
            💻 Вы работаете в программе для Windows.{' '}
            <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer">
              Проверить новую версию
            </a>
          </>
        ) : (
          <>
            💻 Работаете с компьютера?{' '}
            <a href={DESKTOP_SETUP_URL} target="_blank" rel="noreferrer">
              Скачать BozorTJ для Windows
            </a>
          </>
        )}
      </p>
    )
  }

  return (
    <div className="dl-card">
      <div className="dl-head">
        <span className="dl-ic" aria-hidden="true">🖥️</span>
        <div>
          <h3>Программа для компьютера</h3>
          <div className="panel-sub">
            Удобно, когда товаров много: большой экран, таблицы, склад. Телефон и компьютер
            работают с одними и теми же данными — вход тот же логин и пароль.
          </div>
        </div>
      </div>

      {inApp ? (
        <div className="dl-note ok">
          ✅ Вы уже работаете в программе для Windows. Обновлять вручную не нужно —
          новая версия ставится поверх старой.
        </div>
      ) : (
        <>
          <div className="dl-actions">
            <a className="dl-btn primary" href={DESKTOP_SETUP_URL} target="_blank" rel="noreferrer">
              ⬇ Скачать для Windows
            </a>
            <a className="dl-btn" href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer">
              Все версии и SHA-256
            </a>
          </div>
          <div className="dl-note">
            Установщик подходит для 64-битной и 32-битной Windows (10, 11 и старше).
            Сборка без цифровой подписи — при первом запуске Windows покажет синее окно
            «Система Windows защитила ваш компьютер»: нажмите <b>«Подробнее»</b> →
            <b> «Выполнить в любом случае»</b>.
          </div>
          <div className="dl-alt">
            Не запускается универсальный? Скачайте напрямую:{' '}
            <a href={DESKTOP_X64_URL} target="_blank" rel="noreferrer">64-битная</a>
            {' · '}
            <a href={DESKTOP_IA32_URL} target="_blank" rel="noreferrer">32-битная</a>
          </div>
        </>
      )}
    </div>
  )
}
