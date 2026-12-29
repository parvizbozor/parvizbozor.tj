// Сжатие фото перед загрузкой в Supabase Storage.
// Задача: место в хранилище ограничено, поэтому фото товара уменьшаем
// до ~1000 px по длинной стороне и ~110 КБ, чек об оплате — до ~1400 px и ~220 КБ.
// Всё делается в браузере: на сервер уходит уже сжатый файл.

export interface CompressOptions {
  /** Длинная сторона, больше — уменьшаем (px). */
  maxSide?: number
  /** Целевой размер файла в байтах. */
  maxBytes?: number
  /** Стартовое качество 0..1. */
  quality?: number
  /** Пробовать webp (по умолчанию да), иначе jpeg. */
  preferWebp?: boolean
}

const DEFAULTS: Required<CompressOptions> = {
  maxSide: 1000,
  maxBytes: 110 * 1024,
  quality: 0.82,
  preferWebp: true,
}

function canUseDom() {
  return typeof window !== 'undefined' && typeof document !== 'undefined'
}

async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (canUseDom() && typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file)
    } catch {
      /* ниже попробуем через <img> */
    }
  }
  if (!canUseDom()) return null
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(null)
    }
    img.src = url
  })
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality))
}

function supportsType(type: string): boolean {
  if (!canUseDom()) return false
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  try {
    return canvas.toDataURL(type).startsWith(`data:${type}`)
  } catch {
    return false
  }
}

/**
 * Сжимает изображение. Если файл не картинка или браузер не умеет —
 * возвращает исходный файл (загрузка не должна падать из-за сжатия).
 */
export async function compressImage(file: File | Blob, options: CompressOptions = {}): Promise<Blob> {
  const opts = { ...DEFAULTS, ...options }
  if (!file || !file.size) return file
  if (file.type && !file.type.startsWith('image/')) return file
  // маленький файл и так экономит место — только перекодируем, если он больше цели
  if (!canUseDom()) return file

  const source = await loadBitmap(file)
  if (!source) return file

  const srcW = 'width' in source ? source.width : 0
  const srcH = 'height' in source ? source.height : 0
  if (!srcW || !srcH) return file

  const scale = Math.min(1, opts.maxSide / Math.max(srcW, srcH))
  const width = Math.max(1, Math.round(srcW * scale))
  const height = Math.max(1, Math.round(srcH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return file
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // белый фон: прозрачные PNG не станут чёрными при переводе в jpeg
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(source as CanvasImageSource, 0, 0, width, height)
  if ('close' in source && typeof source.close === 'function') source.close()

  const types: string[] = []
  if (opts.preferWebp && supportsType('image/webp')) types.push('image/webp')
  types.push('image/jpeg')

  let best: Blob | null = null
  for (const type of types) {
    let quality = opts.quality
    let blob = await toBlob(canvas, type, quality)
    // понижаем качество, пока не влезем в бюджет (максимум 6 шагов)
    for (let i = 0; i < 6 && blob && blob.size > opts.maxBytes; i += 1) {
      quality = Math.max(0.42, quality - 0.12)
      blob = await toBlob(canvas, type, quality)
    }
    if (blob && (!best || blob.size < best.size)) best = blob
    if (best && best.size <= opts.maxBytes) break
  }

  if (!best) return file
  // если исходник и так меньше — не раздуваем
  if (best.size >= file.size && scale === 1) return file
  return best
}

/** «118 КБ» — для подсказок в интерфейсе. */
export function humanBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 КБ'
  if (size < 1024) return `${size} Б`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} КБ`
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`
}
