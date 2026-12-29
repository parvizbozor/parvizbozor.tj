import { useRef, useState } from 'react'

/**
 * Все фото товара в одной «ленте»: листается свайпом, точки внизу показывают,
 * сколько ещё фото. Картинка всегда целиком (object-fit: contain), без обрезки.
 */
export default function PhotoStrip({
  images,
  alt = '',
  onTap,
  className = '',
}: {
  images?: string[]
  alt?: string
  onTap?: () => void
  className?: string
}) {
  const list = (images || []).filter(Boolean)
  const safe = list.length ? list : ['']
  const [idx, setIdx] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const startX = useRef(0)
  const moved = useRef(false)

  function onScroll() {
    const el = ref.current
    if (!el) return
    const w = el.clientWidth || 1
    const next = Math.round(el.scrollLeft / w)
    if (next !== idx) setIdx(Math.max(0, Math.min(safe.length - 1, next)))
  }

  return (
    <div className={`p-strip ${className}`.trim()}>
      <div
        className="p-strip-scroll"
        ref={ref}
        onScroll={onScroll}
        onPointerDown={(e) => { startX.current = e.clientX; moved.current = false }}
        onPointerMove={(e) => { if (Math.abs(e.clientX - startX.current) > 8) moved.current = true }}
      >
        {safe.map((src, i) => (
          <img
            key={`${src.slice(-24)}-${i}`}
            src={src}
            alt={i === 0 ? alt : ''}
            loading={i === 0 ? 'eager' : 'lazy'}
            decoding="async"
            draggable={false}
            onClick={() => { if (!moved.current) onTap?.() }}
          />
        ))}
      </div>
      {safe.length > 1 && (
        <div className="p-strip-dots" aria-hidden="true">
          {safe.map((_, i) => <i key={i} className={i === idx ? 'on' : ''} />)}
        </div>
      )}
    </div>
  )
}
