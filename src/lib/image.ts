// Сжатие фото перед загрузкой в Supabase Storage.
// Задача: место в хранилище ограничено (1 ГБ на бесплатном Supabase), поэтому
// фото товара уменьшаем до ~1280 px и ~120 КБ, чек об оплате — до ~1400 px и ~220 КБ.
// Формат выбираем по факту: AVIF (если телефон умеет его кодировать) → WebP → JPEG.
// AVIF при том же качестве обычно на 25–40 % легче WebP, WebP на 30–50 % легче JPEG.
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
  /** Пробовать avif (по умолчанию да), если браузер умеет его кодировать. */
  preferAvif?: boolean
}

const DEFAULTS: Required<CompressOptions> = {
  maxSide: 1280,
  maxBytes: 120 * 1024,
  quality: 0.8,
  preferWebp: true,
  preferAvif: true,
}

/** Сколько миллисекунд готовы ждать кодирование AVIF на телефоне. */
const AVIF_BUDGET_MS = 1200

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

function mimeOf(blob: Blob, fallback: string): string {
  const type = blob.type || fallback
  if (type.includes('avif')) return 'image/avif'
  if (type.includes('webp')) return 'image/webp'
  if (type.includes('png')) return 'image/png'
  return 'image/jpeg'
}

/**
 * Сжимает изображение. Если файл не картинка или браузер не умеет — возвращает
 * исходный файл (загрузка не должна падать из-за сжатия).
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
  if (opts.preferAvif && supportsType('image/avif')) types.push('image/avif')
  if (opts.preferWebp && supportsType('image/webp')) types.push('image/webp')
  types.push('image/jpeg')

  const started = Date.now()
  let best: Blob | null = null
  let bestType = 'image/jpeg'
  let avifMs = 0
  for (const type of types) {
    const t0 = Date.now()
    let quality = opts.quality
    let blob = await toBlob(canvas, type, quality)
    // понижаем качество, пока не влезем в бюджет (максимум 6 шагов)
    for (let i = 0; i < 6 && blob && blob.size > opts.maxBytes; i += 1) {
      quality = Math.max(0.42, quality - 0.12)
      blob = await toBlob(canvas, type, quality)
    }
    if (type === 'image/avif') avifMs = Date.now() - t0
    if (blob && (!best || blob.size < best.size)) {
      best = blob
      bestType = mimeOf(blob, type)
    }
    if (best && best.size <= opts.maxBytes) break
  }

  // AVIF на слабом телефоне может кодироваться слишком долго: если он не дал
  // заметной экономии по сравнению с WebP — берём WebP (быстрее и всё равно лёгкий).
  if (avifMs > AVIF_BUDGET_MS && bestType === 'image/avif') {
    const webp = await toBlob(canvas, 'image/webp', opts.quality)
    if (webp && webp.size <= (best?.size || 0) * 1.15) {
      best = webp
      bestType = 'image/webp'
    }
  }

  if (!best) return file
  // если исходник и так меньше — не раздуваем
  if (best.size >= file.size && scale === 1) return file
  const elapsed = Date.now() - started
  void elapsed
  return best
}

/** Расширение файла по MIME — чтобы Supabase Storage отдавал правильный Content-Type. */
export function extForMime(mime: string): string {
  const m = (mime || '').toLowerCase()
  if (m.includes('avif')) return 'avif'
  if (m.includes('webp')) return 'webp'
  if (m.includes('png')) return 'png'
  return 'jpg'
}

/** «118 КБ» — для подсказок в интерфейсе. */
export function humanBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 КБ'
  if (size < 1024) return `${size} Б`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} КБ`
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`
}

// ============================================================
// Отпечаток чека (dHash 16×16): скриншот того же чека тоже отклоняется.
// Байтовый SHA-256 скриншот не проходит (другие байты JPEG), поэтому
// считаем нормализованный отпечаток: картинку уменьшаем до 17×16 серого
// и сравниваем соседние пиксели. Тот же чек на скриншоте отличается на
// единицы бит, другой чек — на десятки. Сервер сравнивает по Хэммингу
// (<= 24 бит из 256) вместе с суммой.
// ============================================================

/** Сетка сравнения dHash: 17×16 пикселей дают 16×16 = 256 бит. */
export const PHASH_W = 17
export const PHASH_H = 16

/** dHash по серым пикселям (строки по H, в каждой W значений 0..255). */
export function phashFromGray(gray: number[][]): string {
  const bits: number[] = []
  for (let y = 0; y < PHASH_H; y += 1) {
    const row = gray[y] || []
    for (let x = 0; x < PHASH_W - 1; x += 1) {
      bits.push((row[x] ?? 0) > (row[x + 1] ?? 0) ? 1 : 0)
    }
  }
  let hex = ''
  for (let i = 0; i < bits.length; i += 4) {
    const nibble = (bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]
    hex += nibble.toString(16)
  }
  return hex
}

/** Расстояние Хэмминга между двумя dHash (hex): 0 = одинаковые картинки. */
export function phashDistance(a: string, b: string): number {
  const ha = String(a || '').toLowerCase()
  const hb = String(b || '').toLowerCase()
  if (!ha || !hb || ha.length !== hb.length) return 999
  let d = 0
  for (let i = 0; i < ha.length; i += 1) {
    const va = parseInt(ha[i], 16)
    const vb = parseInt(hb[i], 16)
    if (Number.isNaN(va) || Number.isNaN(vb)) return 999
    let x = va ^ vb
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

/** Отпечаток фото чека: картинка → серый 17×16 → dHash (64 hex-знака). */
export async function receiptFingerprint(file: File | Blob): Promise<string> {
  try {
    if (!file || !file.size || !canUseDom()) return ''
    const source = await loadBitmap(file)
    if (!source) return ''
    const srcW = 'width' in source ? source.width : 0
    const srcH = 'height' in source ? source.height : 0
    if (!srcW || !srcH) return ''
    const canvas = document.createElement('canvas')
    canvas.width = PHASH_W
    canvas.height = PHASH_H
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, PHASH_W, PHASH_H)
    ctx.drawImage(source as CanvasImageSource, 0, 0, PHASH_W, PHASH_H)
    if ('close' in source && typeof source.close === 'function') source.close()
    const data = ctx.getImageData(0, 0, PHASH_W, PHASH_H).data
    const gray: number[][] = []
    for (let y = 0; y < PHASH_H; y += 1) {
      const row: number[] = []
      for (let x = 0; x < PHASH_W; x += 1) {
        const i = (y * PHASH_W + x) * 4
        row.push(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]))
      }
      gray.push(row)
    }
    return phashFromGray(gray)
  } catch {
    return ''
  }
}

/** Отпечаток по base64-картинке (та же, что уходит на сервер). */
export async function receiptFingerprintFromBase64(base64: string): Promise<string> {
  try {
    if (!base64) return ''
    const raw = base64.replace(/^data:[^,]+,/, '')
    const bin = atob(raw)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const blob = new Blob([bytes], { type: 'image/jpeg' })
    return await receiptFingerprint(blob)
  } catch {
    return ''
  }
}