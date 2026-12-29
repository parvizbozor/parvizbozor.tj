// «Адрес (латиницей)» для категорий: заполняется сам из названия.
// Тот же алгоритм, что public.slugify() в базе — чтобы подсказка в панели
// совпадала с тем, что сохранит сервер.

const MAP: Record<string, string> = {
  щ: 'sch', ш: 'sh', ч: 'ch', ж: 'zh', ю: 'yu', я: 'ya', ё: 'e', й: 'y',
  ъ: '', ь: '', ы: 'y', э: 'e',
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', з: 'z', и: 'i', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'c',
  ӯ: 'u', ў: 'u', қ: 'q', ғ: 'g', ҳ: 'h', ҷ: 'j', ӣ: 'i',
}

/** «Мобильные телефоны (смартфоны)» → «mobilnye-telefony-smartfony». */
export function slugify(input: string): string {
  const source = String(input || '').toLowerCase()
  let out = ''
  for (const ch of source) out += MAP[ch] ?? ch
  return out
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

/** Артикул, если продавец не написал свой: «ART-00124». */
export function autoSku(productId: number, brand = ''): string {
  const prefix = slugify(brand).replace(/-/g, '').slice(0, 4).toUpperCase()
  const num = String(Math.max(0, Math.round(productId))).padStart(5, '0')
  return prefix ? `${prefix}-${num}` : `ART-${num}`
}
