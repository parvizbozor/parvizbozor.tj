import { createRoot } from 'react-dom/client'

/**
 * Своё окно подтверждения вместо системного `window.confirm`:
 * у системного сверху стоит адрес сайта («Сообщение с parvizbozor.github.io»),
 * и оно выглядит как ошибка браузера, а не как часть программы.
 */
export function AskDialog({
  open,
  title,
  text,
  confirmLabel = 'Да, удалить',
  cancelLabel = 'Отмена',
  danger = true,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  text?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  if (!open) return null
  return (
    <div className="ask-bg" onClick={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div className="ask-box" role="dialog" aria-modal="true">
        <h3>{title}</h3>
        {text && <p>{text}</p>}
        <div className="ask-actions">
          <button className="ask-cancel" onClick={onCancel}>{cancelLabel}</button>
          <button className={`ask-ok ${danger ? 'danger' : ''}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}

/**
 * `askConfirm('Удалить заказ?')` → Promise<boolean>. Показывает наше окно,
 * а не системное «Сообщение с …».
 */
export function askConfirm(
  title: string,
  options: { text?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(false)
      return
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const close = (value: boolean) => {
      root.unmount()
      host.remove()
      resolve(value)
    }
    root.render(
      <AskDialog
        open
        title={title}
        text={options.text}
        confirmLabel={options.confirmLabel}
        cancelLabel={options.cancelLabel}
        danger={options.danger ?? true}
        onConfirm={() => close(true)}
        onCancel={() => close(false)}
      />,
    )
  })
}
