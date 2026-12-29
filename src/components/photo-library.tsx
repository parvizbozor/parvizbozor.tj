// Галерея готовых фото товаров: продавец ищет по слову («телефон», «куртка»)
// и вставляет фото в товар одним кликом — ничего не загружая в Storage.
import { useEffect, useMemo, useState } from 'react'
import {
  PHOTO_CATEGORIES,
  libraryPhotoUrl,
  searchLibraryPhotos,
  type LibraryPhoto,
} from '../lib/photo-library'

export function PhotoLibraryModal(p: {
  onPick: (urls: string[]) => void
  onClose: () => void
  notify?: (m: string) => void
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [picked, setPicked] = useState<string[]>([])

  const items = useMemo(() => searchLibraryPhotos(query, category), [query, category])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') p.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p.onClose])

  function toggle(photo: LibraryPhoto) {
    const url = libraryPhotoUrl(photo.file)
    setPicked((prev) => (prev.includes(url) ? prev.filter((x) => x !== url) : [...prev, url]))
  }

  function apply() {
    if (picked.length === 0) {
      p.notify?.('⚠️ Выбери хотя бы одно фото')
      return
    }
    p.onPick(picked)
    p.onClose()
  }

  return (
    <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>🖼️ Готовая коллекция фото</h2>
            <p>
              Фото уже в приложении — выбирай по слову, они ничего не занимают в хранилище.
              Можно выбрать несколько.
            </p>
          </div>
          <button className="x-btn" onClick={p.onClose}>✕</button>
        </div>

        <div className="field">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск: телефон, телевизор, чайник, куртка…"
          />
        </div>

        <div className="flags-row" style={{ border: 'none', padding: 0, flexWrap: 'wrap', gap: 8 }}>
          {PHOTO_CATEGORIES.map((c) => (
            <button
              key={c.slug}
              type="button"
              className={`chip-f ${category === c.slug ? 'on' : ''}`}
              onClick={() => setCategory(c.slug)}
            >
              {c.icon} {c.title}
            </button>
          ))}
        </div>

        {items.length === 0 ? (
          <div className="empty-hint" style={{ marginTop: 12 }}>
            По слову «{query}» ничего нет. Попробуй «техника», «дом», «обувь» — или загрузи своё фото.
          </div>
        ) : (
          <div className="photo-library-grid">
            {items.map((photo) => {
              const url = libraryPhotoUrl(photo.file)
              const on = picked.includes(url)
              return (
                <button
                  type="button"
                  key={photo.id}
                  className={`pl-card ${on ? 'on' : ''}`}
                  onClick={() => toggle(photo)}
                  title={photo.title}
                >
                  <img src={url} alt={photo.title} loading="lazy" />
                  <span>{photo.title}</span>
                  {on && <b className="pl-check">✓</b>}
                </button>
              )
            })}
          </div>
        )}

        <div className="modal-actions">
          <button className="btn-cancel" onClick={p.onClose}>Отмена</button>
          <button className="btn-primary" onClick={apply} disabled={picked.length === 0}>
            Добавить{picked.length ? ` (${picked.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  )
}
