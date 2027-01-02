// Проверка чека покупателя — правила взяты из открытого SmartMaktab
// (github.com/smartmaktabtj/smartmaktab, supabase/functions/verify-payment-receipt).
//
// Правила:
//   * чек никогда не «отклоняется» — максимум уходит продавцу на ручную проверку;
//   * номер операции/транзакции — главный признак повторного чека (уникален);
//   * дата и время перевода читаются с чека (Душанбе, +05:00);
//   * Душанбе Сити засчитывается только при явном «Статус: Успешный»;
//   * отпечаток фото считается здесь, на сервере, по байтам картинки;
//   * сумма не распозналась — берём сумму заказа.

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SUM_RE = /(?:сумма|маблағ|маблаг|итого|к оплате|перевод|оплата)[^\d]{0,24}(\d[\d\s.,]*)/gi
const TJS_RE = /(\d[\d\s.,]{0,12})\s*(?:сомон[иь]?|тжс|tjs|c\.|смн)/gi
const SUCCESS_RE = /(успешн|исполнен|завершен|завершён|выполнен|проведен|проведён|оплачен|переведен|переведён|approved|success|completed)/i
const FAIL_RE = /(в\s*ожидании|ожидает|отклонен|отклонён|отказ|ошибка|не\s*выполнен|возврат|cancel|failed|declined)/i

function toNumber(raw: string): number | null {
  const cleaned = raw.replace(/\s/g, '').replace(/,/g, '.')
  const m = cleaned.match(/\d+(?:\.\d{1,2})?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) && n > 0 ? n : null
}

export function parseAmount(text: string): number | null {
  const found: number[] = []
  for (const re of [SUM_RE, TJS_RE]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const n = toNumber(m[1] || '')
      if (n) found.push(n)
    }
  }
  if (!found.length) return null
  return found.sort((a, b) => b - a)[0]
}

export function parseRecipient(text: string): string {
  const m = text.match(
    /(?:сч[её]т\s*получател[яь]|получател[ьи]|на\s*сч[её]т|карта|номер\s*карты|кошел[её]к\s*получателя|ҳисоби\s*гиранда|қабулкунанда)[^\d]{0,24}([\d*\s]{6,30})/i,
  )
  const digits = m ? (m[1] || '').replace(/\D/g, '') : ''
  if (digits.length === 9) return '992' + digits
  return digits.length >= 10 && digits.length <= 15 ? digits : ''
}

/** Номер операции/транзакции — как в SmartMaktab: главный признак повторного чека. */
export function parseOperationNumber(text: string): string {
  const clean = text.replace(/\r/g, ' ').replace(/[ \t]+/g, ' ')
  const labeled = clean.match(
    /(?:номер\s*транзакции|номер\s*операции|id\s*операции|код\s*операции|рақами\s*амалиёт|рақами\s*амал|transaction\s*(?:id|number)|operation\s*(?:id|number))[^A-Za-zА-Яа-яЁёӢӣ0-9]{0,6}([A-Za-zА-Яа-я0-9-]{3,32})/i,
  )
  const fallback = clean.match(
    /(?:чек|квитанция|расид)[^A-Za-zА-Яа-яЁё0-9]{0,6}(?:№|номер|no\.?)[^A-Za-zА-Яа-яЁё0-9]{0,4}([A-Za-z0-9-]{3,32})/i,
  )
  const value = (labeled?.[1] || fallback?.[1] || '').trim()
  if (!value) return ''
  const normalized = value.toUpperCase().replace(/[^A-Z0-9-]/g, '')
  return normalized.length >= 3 ? normalized : ''
}

/** Банк-провайдер по маркерам из текста чека. */
export function detectProvider(text: string, fallback = 'dcity'): string {
  const clean = String(text || '')
  if (/амонатбонк|амонат|\bamo\*+/i.test(clean)) return 'amonat'
  if (/душанбе\s+сити|dushanbe\s+city|510022404|\bdc\s+city\b|\bdc\s+cry\b|\bdc\s+next\b/i.test(clean)) return 'dcity'
  if (/алиф|alif/i.test(clean)) return 'alif'
  if (/эсхата|eskhata/i.test(clean)) return 'eskhata'
  return fallback
}

/** Строгий статус: Душанбе Сити требует явное «Статус: Успешный». */
export function looksSuccessfulByProvider(text: string, provider: string): boolean {
  if (!text) return false
  if (FAIL_RE.test(text)) return false
  if (provider === 'dcity') {
    const st = text.match(/статус\s*:?\s*([а-яёa-z0-9_-]+(?:\s+[а-яёa-z0-9_-]+)?)/i)
    return Boolean(st?.[1] && /^успешн(?:ый|о)(?![а-яёa-z0-9_])/i.test(st[1].trim()))
  }
  return SUCCESS_RE.test(text) || !FAIL_RE.test(text)
}

/**
 * Дата и время перевода из текста чека → ISO со смещением +05:00 (Душанбе).
 * Если на чеке только дата — ставим полдень, как в SmartMaktab.
 */
export function parseReceiptAt(text: string): string {
  const clean = String(text || '').replace(/\r/g, ' ')
  let year = 0
  let month = 0
  let day = 0
  const dmy = clean.match(/\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/)
  const isoDate = clean.match(/\b(20\d{2})-(\d{2})-(\d{2})(?!\d)/)
  if (dmy) {
    day = Number(dmy[1])
    month = Number(dmy[2])
    const y = Number(dmy[3])
    year = y < 100 ? 2000 + y : y
  } else if (isoDate) {
    year = Number(isoDate[1])
    month = Number(isoDate[2])
    day = Number(isoDate[3])
  }
  if (!year || !month || !day || month > 12 || day > 31) return ''
  const t = clean.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/)
  let hours = 12
  let minutes = 0
  let seconds = 0
  if (t) {
    const h = Number(t[1])
    const m = Number(t[2])
    if (h < 24 && m < 60) {
      hours = h
      minutes = m
      seconds = t[3] ? Number(t[3]) : 0
    }
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${year}-${pad(month)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}+05:00`
}

export function looksSuccessful(text: string): boolean {
  if (!text) return false
  if (SUCCESS_RE.test(text)) return true
  return !FAIL_RE.test(text)
}

/** SHA-256 от байтов: одинаковое фото даёт одинаковый отпечаток. */
export async function bytesHash(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  try {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    const digest = await crypto.subtle.digest('SHA-256', data)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    return ''
  }
}

/** SHA-256 от base64-картинки из браузера. */
export async function imageHash(base64: string): Promise<string> {
  try {
    if (!base64) return ''
    const raw = base64.replace(/^data:[^,]+,/, '')
    const bin = atob(raw)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    return await bytesHash(bytes)
  } catch {
    return ''
  }
}

/**
 * Один чек = одна оплата, даже если у старой записи не было отпечатка:
 * скачиваем ранее присланные чеки магазина и сравниваем байты.
 */
export async function findUsedReceipt(
  supabaseUrl: string,
  key: string,
  orderId: number,
  hash: string,
): Promise<{ number: number } | null> {
  if (!hash) return null
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/order_receipt_photos`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_order_id: orderId, p_days: 90 }),
    })
    const rows = await res.json().catch(() => [])
    if (!Array.isArray(rows)) return null
    for (const row of rows.slice(0, 8)) {
      const url = String(row?.url || '')
      if (!url) continue
      const file = await fetch(url).catch(() => null)
      if (!file || !file.ok) continue
      const buf = await file.arrayBuffer()
      if (!buf || buf.byteLength > 2_000_000) continue
      if ((await bytesHash(buf)) === hash) return { number: Number(row?.number || 0) }
    }
    return null
  } catch {
    return null
  }
}

/** Распознавание чека на сервере: движок 2, затем 1, таймаут 9 секунд на движок. */
async function ocrReceipt(ocrKey: string, imageBase64: string): Promise<{ text: string; ran: boolean }> {
  if (!ocrKey || imageBase64.length <= 32) return { text: '', ran: false }
  const payload = imageBase64.includes(',') ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`
  for (const engine of ['2', '1']) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 9_000)
      const res = await fetch('https://api.ocr.space/parse/image', {
        method: 'POST',
        headers: { apikey: ocrKey, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          base64Image: payload,
          language: 'rus',
          OCREngine: engine,
          scale: 'true',
          isTable: 'false',
        }),
        signal: controller.signal,
      })
      clearTimeout(timer)
      const data = await res.json().catch(() => null)
      const text = (Array.isArray(data?.ParsedResults) ? data.ParsedResults : [])
        .map((r: { ParsedText?: string }) => r?.ParsedText || '')
        .join('\n')
        .trim()
      if (text) return { text, ran: true }
    } catch (err) {
      console.warn('ocr failed', engine, (err as Error)?.message)
    }
  }
  return { text: '', ran: false }
}

/**
 * Распознавание чека: сначала по картинке из браузера, а если её не прислали —
 * по сохранённому в хранилище файлу. Так номер операции появляется и у чеков,
 * которые пришли без распознавания (например, когда функция не успела ответить).
 */
async function ocrAny(ocrKey: string, imageBase64: string, receiptUrl: string): Promise<{ text: string; ran: boolean }> {
  const first = await ocrReceipt(ocrKey, imageBase64)
  if (first.text) return first
  if (receiptUrl) {
    const byUrl = await ocrReceiptUrl(ocrKey, receiptUrl)
    if (byUrl) return { text: byUrl, ran: true }
  }
  return { text: '', ran: false }
}

/** Общий REST-вызов RPC. */
async function restRpc(supabaseUrl: string, key: string, fn: string, body: unknown): Promise<unknown> {
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) return null
    return await res.json().catch(() => null)
  } catch {
    return null
  }
}

interface OrderRow {
  id: number
  number: number
  payment_status: string
  phone: string
}

/** Заказ по id или номеру — нужно ДО распознавания, чтобы не тратить лимит OCR. */
async function findOrder(supabaseUrl: string, key: string, value: number): Promise<OrderRow | null> {
  try {
    const url =
      `${supabaseUrl}/rest/v1/orders?select=id,number,payment_status,phone` +
      `&or=(id.eq.${value},number.eq.${value})&limit=1`
    const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
    if (!res.ok) return null
    const rows = await res.json().catch(() => [])
    const row = Array.isArray(rows) ? rows[0] : null
    return row ? { id: Number(row.id), number: Number(row.number), payment_status: String(row.payment_status || ''), phone: String(row.phone || '') } : null
  } catch {
    return null
  }
}

/**
 * Телефон в цифрах — сравниваем по последним 9 цифрам: у покупателя может быть
 * «+992907972295», а в заказе «907972295» — это один и тот же человек.
 */
const digitsOf = (value: unknown) => {
  const digits = String(value ?? '').replace(/\D/g, '')
  return digits.length > 9 ? digits.slice(-9) : digits
}

/**
 * Чек уже применяли — объясняем по-разному, как в SmartMaktab:
 * свой повтор (тот же телефон) — без наказания, чужой чек — предупреждение 1/3…3/3.
 */
async function classifyUsedReceipt(
  supabaseUrl: string,
  key: string,
  order: OrderRow,
  usedNumber: number,
  usedAt: string,
): Promise<Record<string, unknown>> {
  if (usedNumber && usedNumber === order.number) {
    return { ok: true, status: 'pending', duplicate: true, order_id: order.id, number: order.number }
  }
  const usedPhone = digitsOf(await restRpc(supabaseUrl, key, 'order_phone_by_number', { p_number: usedNumber }))
  const myPhone = digitsOf(order.phone)
  if (usedPhone && myPhone && usedPhone === myPhone) {
    return { ok: false, error: 'duplicate_own_receipt', prev_order: usedNumber, used_for_order: usedNumber, prev_used_at: usedAt }
  }
  const strikes = await restRpc(supabaseUrl, key, 'record_receipt_strike', {
    p_phone: myPhone,
    p_order_id: order.id,
    p_reason: 'fraud_other_user',
  })
  return {
    ok: false,
    error: 'fraud_other_user',
    strike_count: Number(strikes || 1),
    used_for_order: usedNumber,
    prev_used_at: usedAt,
  }
}

/**
 * Лимит попыток проверки чека: не больше 5 раз за 10 минут на один заказ и на один IP.
 * В базе лимит тоже есть (submit_payment_receipt_v2), но сама функция вызывается
 * под служебным ключом — поэтому считаем попытки здесь.
 */
const attempts = new Map<string, { n: number; t: number }>()
function tooManyAttempts(key: string, max = 5, windowMs = 10 * 60 * 1000): boolean {
  const now = Date.now()
  const rec = attempts.get(key)
  if (!rec || now - rec.t > windowMs) {
    attempts.set(key, { n: 1, t: now })
    return false
  }
  rec.n += 1
  return rec.n > max
}

/** Заглушка вместо текста чека у старых записей: распознавания тогда ещё не было. */
const OCR_PLACEHOLDER = 'Фото чека приложено (распознавание недоступно)'

/** Только буквы и цифры в нижнем регистре — для сравнения двух распознанных чеков. */
const normOcr = (value: string) => String(value || '').toLowerCase().replace(/[^a-zа-яё0-9]/g, '')

/** SHA-256 файла по ссылке — сравниваем сохранённые фото чеков. */
async function urlHash(url: string): Promise<string> {
  try {
    if (!url) return ''
    const res = await fetch(url)
    if (!res.ok) return ''
    const buf = await res.arrayBuffer()
    if (!buf || buf.byteLength > 2_000_000) return ''
    return await bytesHash(buf)
  } catch {
    return ''
  }
}

/** Распознавание по ссылке — для старых чеков, принятых без OCR. */
async function ocrReceiptUrl(ocrKey: string, url: string): Promise<string> {
  if (!ocrKey || !url) return ''
  try {
    // ВАЖНО: у OCR.space адрес /parse/imageurl отвечает только на GET. Распознавание
    // по ссылке делаем через POST /parse/image с полем url — иначе всегда 404.
    const res = await fetch('https://api.ocr.space/parse/image', {
      method: 'POST',
      headers: { apikey: ocrKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ url, language: 'rus', OCREngine: '2', scale: 'true', isTable: 'false' }),
    })
    const data = await res.json().catch(() => null)
    return (Array.isArray(data?.ParsedResults) ? data.ParsedResults : [])
      .map((r: { ParsedText?: string }) => r?.ParsedText || '')
      .join('\n')
      .trim()
  } catch {
    return ''
  }
}

/** Насколько похожи два распознанных текста (0…1): OCR одного чека может отличаться парой знаков. */
function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > Math.max(8, Math.floor(Math.max(m, n) * 0.15))) return 0
  let prev = new Array<number>(n + 1)
  let cur = new Array<number>(n + 1)
  for (let j = 0; j <= n; j += 1) prev[j] = j
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return 1 - prev[n] / Math.max(m, n)
}

/**
 * Старые чеки, принятые до распознавания: в базе вместо текста — заглушка, а отпечатка
 * фото нет. Чтобы «один чек = одна оплата» работало и для них, скачиваем сохранённое
 * фото и сравниваем с новым: сначала байты, потом распознанный текст.
 */
async function findUsedLegacyReceipt(
  supabaseUrl: string,
  key: string,
  ocrKey: string,
  newFileHash: string,
  newOcrText: string,
): Promise<{ id: number; number: number; usedAt: string; ocrText: string } | null> {
  if (!newFileHash && !newOcrText) return null
  try {
    const url =
      `${supabaseUrl}/rest/v1/payment_submissions?select=id,order_id,receipt_url,ocr_text,created_at,status,orders(number)` +
      `&status=neq.rejected&order=id.desc&limit=25`
    const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
    if (!res.ok) return null
    const rows = await res.json().catch(() => [])
    if (!Array.isArray(rows)) return null
    const newNorm = normOcr(newOcrText)
    for (const row of rows.slice(0, 8)) {
      const stored = String(row?.ocr_text || '').trim()
      if (stored && stored !== OCR_PLACEHOLDER) continue
      const fileUrl = String(row?.receipt_url || '').trim()
      if (!fileUrl) continue
      let same = Boolean(newFileHash && (await urlHash(fileUrl)) === newFileHash)
      let oldOcr = ''
      if (!same && newNorm) {
        oldOcr = await ocrReceiptUrl(ocrKey, fileUrl)
        const oldNorm = normOcr(oldOcr)
        if (oldNorm && similarity(oldNorm, newNorm) >= 0.9) same = true
      }
      if (!same) continue
      const num = Number(row?.orders?.number || 0)
      if (num <= 0) continue
      return { id: Number(row?.id || 0), number: num, usedAt: String(row?.created_at || ''), ocrText: oldOcr }
    }
    return null
  } catch {
    return null
  }
}

// ============ Шаблоны банков: скриншоты и оригиналы чеков ============
//
// Покупателю выбирать банк не нужно: шаблон определяется по маркерам текста,
// а поля (номер операции, сумма, дата/время, статус, получатель) вытаскиваются
// своими правилами. Один и тот же блок лежит в core.ts и в index.ts —
// совпадение проверяется тестом.
//
// Проверено на реальных чеках 30.12.2026:
//   • DC Кошелек (Амонатбанк): «Чек №107725195», «Номер транзакции: 107725195»,
//     «Счет зачисления: 992206800600», «Счет списания: 9762***AMO***3242»,
//     «Сумма списания: 1500.00 TJS», «Комиссия: 15.00 TJS», «Итого: 1515.00 TJS», «Исполнен»;
//   • DC City (Душанбе Сити, по номеру телефона): «Платеж выполнен»,
//     «Получатель: 206800600», «К зачислению: 2 TJS», «Комиссия: 0.00 TJS»,
//     «Дата: 29.12.26», «Время: 21:38:42» — номера операции на скриншоте нет,
//     такой чек ловится по времени + сумме + получателю.
// Оригиналы (30.12.2026, письма из банков) отличаются подписями полей, поэтому
// между подписью и значением допускается до 20 знаков:
//   • DC City: «Дата операции: 29.12.2026», «Время операции: 21:38:41»,
//     «Номер операции: 2341579769», «Счет отправителя: 9762***1826»,
//     «Счет получателя: 992206800600», «Сумма операции: 2.00 TJS»,
//     «Комиссия:: 0.00 TJS», «Статус: Успешный», штамп «ОПЕРАЦИЯ ВЫПОЛЛНЕНА»;
//   • DC Кошелек: «Дата: 01.12.2026 22:44», «Номер транзакции: 107725195»,
//     «Счет зачисления: 992206800600», «Счет списания: 9762***AMO***3242»,
//     «Сумма списания: 1500.00 TJS», «Комиссия: 15.00 TJS», «Итого: 1515.00 TJS»,
//     печать «СБ РТ «Амонатбонк» — Исполнен».

export interface BankTemplate {
  /** Код банка для базы: amonat / dcity / alif / eskhata. */
  code: string
  /** Как банк показывается человеку. */
  label: string
  markers: RegExp[]
  operation: RegExp[]
  amount: RegExp[]
  fee: RegExp[]
  total: RegExp[]
  date: RegExp[]
  time: RegExp[]
  status: RegExp[]
  recipient: RegExp[]
  sender: RegExp[]
}

export const BANK_TEMPLATES: BankTemplate[] = [
  {
    code: 'amonat',
    label: 'DC Кошелек (Амонатбанк)',
    markers: [/амонат/i, /dc\s*кошел[её]к/i, /сч[её]т\s+зачисления/i],
    operation: [
      /номер\s+транзакции[^0-9]{0,20}(\d{4,20})/i,
      /номер\s+операции[^0-9]{0,20}(\d{4,20})/i,
      /чек\s*№?\s*(\d{4,20})/i,
    ],
    amount: [
      /сумма\s+списания[^0-9]{0,20}(\d[\d\s.,]*)/i,
      /сумма\s+перевода[^0-9]{0,20}(\d[\d\s.,]*)/i,
      /сумма[^0-9]{0,20}(\d[\d\s.,]*)/i,
    ],
    fee: [/комиссия[^0-9]{0,20}(\d[\d\s.,]*)/i],
    total: [/итого[^0-9]{0,20}(\d[\d\s.,]*)/i],
    date: [/дата[^0-9]{0,20}(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4})/i],
    time: [/время[^0-9]{0,20}(\d{1,2}:\d{2}(?::\d{2})?)/i, /(\d{1,2}:\d{2})(?!\d)/],
    status: [/исполнен/i, /выполнен/i, /успешн/i],
    recipient: [/сч[её]т\s+зачисления[^0-9]{0,20}([\d\s]{9,20})/i, /получател[ьи][^0-9]{0,20}([\d\s]{9,20})/i],
    sender: [/сч[её]т\s+списания[^0-9]{0,20}([0-9*]{2,}[A-Za-zА-Яа-яЁё0-9*]{0,18})/i],
  },
  {
    code: 'dcity',
    label: 'DC City (Душанбе Сити)',
    markers: [/dushanbe\s+city/i, /душанбе\s+сити/i, /\(по\s+номеру\s+телефона\)/i, /к\s+зачислению/i],
    operation: [/номер\s+(?:операции|транзакции)[^0-9]{0,20}([A-Za-z0-9-]{4,32})/i],
    amount: [/к\s+зачислению[^0-9]{0,20}(\d[\d\s.,]*)/i, /сумма[^0-9]{0,20}(\d[\d\s.,]*)/i],
    fee: [/комиссия[^0-9]{0,20}(\d[\d\s.,]*)/i],
    total: [/итого[^0-9]{0,20}(\d[\d\s.,]*)/i],
    date: [/дата[^0-9]{0,20}(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4})/i],
    time: [/время[^0-9]{0,20}(\d{1,2}:\d{2}(?::\d{2})?)/i, /(\d{1,2}:\d{2})(?!\d)/],
    status: [/статус[^:\n]{0,6}(успешн|выполнен|исполнен)/i, /выполнен/i, /успешн/i, /исполнен/i],
    recipient: [/сч[её]т\s+получател[яьи][^0-9]{0,20}([\d\s]{9,20})/i, /получател[ьи][^0-9]{0,20}([\d\s]{9,20})/i],
    sender: [
      /сч[её]т\s+отправител[яьи][^0-9]{0,20}([0-9*]{2,}[A-Za-zА-Яа-яЁё0-9*]{0,18})/i,
      /поставщик[^:\n]{0,4}:?\s*([^\n]{3,40})/i,
    ],
  },
]

/** Слова, которые означают «платёж не прошёл» — их ищем до статуса. */
const BANK_REJECT = /(?:не\s+исполнен|не\s+выполнен|отклонен|отменен|отказ|ошибка|в\s+ожидании|ожидает|failed|declined|cancel)/i

function bankFirst(text: string, list: RegExp[]): string {
  for (const re of list) {
    const m = text.match(re)
    if (m && m[1]) return m[1].trim()
  }
  return ''
}

function bankNumber(raw: string, allowZero = false): number | null {
  const n = Number(String(raw || '').replace(/\s/g, '').replace(',', '.'))
  if (!Number.isFinite(n) || n < 0) return null
  if (n === 0 && !allowZero) return null
  return n
}

/** Дата и время из чека банка → ISO со смещением +05:00 (Душанбе). */
export function bankDateIso(text: string, dateRe: RegExp[], timeRe: RegExp[]): string {
  const d = bankFirst(text, dateRe)
  if (!d) return ''
  const parts = d.split(/[.\-/]/).map((x) => Number(x))
  if (parts.length !== 3) return ''
  const dd = parts[0]
  const mm = parts[1]
  let yy = parts[2]
  if (yy < 100) yy += 2000
  if (!dd || !mm || !yy || mm > 12 || dd > 31) return ''
  const t = bankFirst(text, timeRe)
  let hh = 12
  let mi = 0
  let ss = 0
  if (t) {
    const tp = t.split(':').map((x) => Number(x))
    if (tp[0] < 24 && tp[1] < 60) {
      hh = tp[0]
      mi = tp[1]
      ss = tp[2] || 0
    }
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${yy}-${pad(mm)}-${pad(dd)}T${pad(hh)}:${pad(mi)}:${pad(ss)}+05:00`
}

/** Банк чека по маркерам текста (null — незнакомый банк). */
export function detectBank(raw: string): BankTemplate | null {
  const clean = String(raw || '')
  for (const tpl of BANK_TEMPLATES) {
    if (tpl.markers.some((re) => re.test(clean))) return tpl
  }
  return null
}

export interface ParsedBankReceipt {
  bank: string
  bankLabel: string
  operation: string
  amount: number | null
  fee: number | null
  total: number | null
  dateISO: string
  statusConfirmed: boolean
  recipient: string
  sender: string
}

/** Разбор чека по шаблону банка. Незнакомый банк → пустые поля. */
export function parseBankReceipt(raw: string): ParsedBankReceipt {
  const clean = String(raw || '').replace(/\r/g, ' ').replace(/[ \t]+/g, ' ').trim()
  const out: ParsedBankReceipt = {
    bank: '',
    bankLabel: '',
    operation: '',
    amount: null,
    fee: null,
    total: null,
    dateISO: '',
    statusConfirmed: false,
    recipient: '',
    sender: '',
  }
  const tpl = detectBank(clean)
  if (!tpl) return out
  out.bank = tpl.code
  out.bankLabel = tpl.label
  out.operation = bankFirst(clean, tpl.operation)
  out.amount = bankNumber(bankFirst(clean, tpl.amount))
  out.fee = bankNumber(bankFirst(clean, tpl.fee), true)
  out.total = bankNumber(bankFirst(clean, tpl.total))
  out.dateISO = bankDateIso(clean, tpl.date, tpl.time)
  out.statusConfirmed = !BANK_REJECT.test(clean) && tpl.status.some((re) => re.test(clean))
  const digits = bankFirst(clean, tpl.recipient).replace(/\D/g, '')
  out.recipient = digits.length === 9 ? '992' + digits : digits.length >= 10 && digits.length <= 15 ? digits : ''
  out.sender = bankFirst(clean, tpl.sender)
  return out
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST')
    return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
      status: 200,
      headers: corsHeaders,
    })

  const reply = (payload: Record<string, unknown>) =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  try {
    const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '')
    const serviceKey =
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
      Deno.env.get('SUPABASE_SECRET_KEY') ||
      Deno.env.get('SUPABASE_ANON_KEY') ||
      ''
    const ocrKey = Deno.env.get('OCR_SPACE_API_KEY') || ''

    const body = await req.json().catch(() => ({}))
    const orderId = Number(body.order_id || body.orderId || 0)
    const clientIp = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    if (tooManyAttempts(`order:${orderId}`) || (clientIp && tooManyAttempts(`ip:${clientIp}`))) {
      return new Response(JSON.stringify({ ok: false, error: 'too_many_attempts' }), { status: 200, headers: corsHeaders })
    }
    const receiptUrl = String(body.receipt_url || '').trim()
    const imageBase64 = String(body.image_base64 || '').trim()
    const clientAmount = Number(body.amount_declared) > 0 ? Number(body.amount_declared) : null
    let ocrText = String(body.receipt_text || body.ocr_text || '').trim()

    // Отпечаток фото считаем только здесь, по байтам картинки. Значение receipt_hash
    // из тела запроса больше не принимаем: браузеру верить нельзя, иначе отпечаток
    // можно подделать и обойти защиту «один чек = одна оплата».
    const receiptHash = imageBase64 ? await imageHash(imageBase64) : ''
    // Нормализованный отпечаток изображения (dHash из браузера): скриншот того же
    // чека даёт другие байты, но тот же отпечаток. Сам по себе он не решает —
    // сервер сравнивает его вместе с суммой и нормализованным OCR-ключом.
    const receiptPhashRaw = String(body.receipt_phash || '').toLowerCase().trim()
    const receiptPhash = /^[0-9a-f]{32,}$/.test(receiptPhashRaw) ? receiptPhashRaw : ''

    /**
     * Главное правило: сначала выясняем, не применяли ли уже этот чек.
     * Пока чек не проверен, покупателю нельзя говорить «заказа нет» —
     * иначе на повторный чек он видит непонятное «оформите заказ заново».
     */
    const usedAnywhere = async (text: string, amount?: number | null) =>
      (await restRpc(supabaseUrl, serviceKey, 'receipt_used_anywhere_v2', {
        p_tx: parseOperationNumber(text),
        p_hash: receiptHash,
        p_ocr_text: text ? text.slice(0, 4000) : null,
        p_phash: receiptPhash || null,
        p_amount: amount ?? null,
      })) as { found?: boolean; order_number?: number; kind?: string; used_at?: string } | null

    const alreadyUsedReply = (
      used: { order_number?: number | string | null; kind?: string; used_at?: string },
    ) =>
      reply({
        ok: false,
        error: 'receipt_already_used',
        used_for_order: used.order_number ?? null,
        used_kind: used.kind || 'order',
        used_at: used.used_at || '',
      })

    /**
     * Старый чек без распознавания: в базе заглушка вместо текста. Сравниваем с
     * сохранённым фото (байты или текст) — и, если нашли, запоминаем настоящий текст
     * в базе, чтобы дальше тот же чек ловился обычной проверкой по ключу.
     */
    let fileHash = ''
    const legacyUsed = async (text: string) => {
      if (!receiptUrl && !text) return null
      if (receiptUrl && !fileHash) fileHash = await urlHash(receiptUrl)
      const found = await findUsedLegacyReceipt(supabaseUrl, serviceKey, ocrKey, fileHash, text)
      if (found && found.id > 0 && found.ocrText) {
        void restRpc(supabaseUrl, serviceKey, 'receipt_set_ocr_text', { p_id: found.id, p_ocr: found.ocrText })
      }
      return found
    }

    /** Что поняли из текста чека — отдаём в ответ, когда заказа нет (проверка без записи в базу). */
    const notFoundParsed = (text: string) => {
      const b = parseBankReceipt(text)
      return {
        parsed: {
          bank: b.bank,
          bank_label: b.bankLabel,
          amount: b.amount,
          fee: b.fee,
          total: b.total,
          receipt_number: b.operation || parseOperationNumber(text),
          receipt_at: b.dateISO || parseReceiptAt(text),
          recipient: b.recipient || parseRecipient(text),
          sender: b.sender,
          status_confirmed: b.bank ? b.statusConfirmed : looksSuccessfulByProvider(text, detectProvider(text)),
          provider_code: b.bank || detectProvider(text),
        },
      }
    }

    if (!orderId) {
      const ocrMissing = await ocrAny(ocrKey, imageBase64, receiptUrl)
      const missingText = ocrMissing.text || ocrText
      const used = await usedAnywhere(missingText)
      if (used && used.found) return alreadyUsedReply(used)
      const legacyNoOrder = await legacyUsed(missingText)
      if (legacyNoOrder)
        return alreadyUsedReply({ order_number: legacyNoOrder.number, kind: 'order', used_at: legacyNoOrder.usedAt })
      return reply({ ...notFoundParsed(missingText), ok: false, error: 'order_not_found', receipt_checked: true })
    }

    // 1) Заказ проверяем ДО распознавания: нет заказа или уже оплачен — OCR не нужен.
    const order = await findOrder(supabaseUrl, serviceKey, orderId)
    if (!order) {
      // Заказ не нашёлся. Но если этот чек уже применяли — говорим именно об этом,
      // а не «заказ не найден»: покупатель должен понять, что чек уже использован.
      const ocrMissing = await ocrAny(ocrKey, imageBase64, receiptUrl)
      const missingText = ocrMissing.text || ocrText
      const used = await usedAnywhere(missingText)
      if (used && used.found) return alreadyUsedReply(used)
      const legacyMissing = await legacyUsed(missingText)
      if (legacyMissing)
        return alreadyUsedReply({ order_number: legacyMissing.number, kind: 'order', used_at: legacyMissing.usedAt })
      return reply({ ...notFoundParsed(missingText), ok: false, error: 'order_not_found', receipt_checked: true })
    }
    if (order.payment_status === 'paid') {
      return reply({ ok: true, status: 'paid', already_paid: true, order_id: order.id, number: order.number })
    }

    // 2) Тот же файл уже присылали? Отвечаем сразу — лимит OCR не тратится.
    if (receiptHash) {
      const used = await findUsedReceipt(supabaseUrl, serviceKey, order.id, receiptHash)
      if (used) return reply(await classifyUsedReceipt(supabaseUrl, serviceKey, order, used.number, ''))
    }

    // 3) Только теперь распознаём новый чек.
    const ocr = await ocrAny(ocrKey, imageBase64, receiptUrl)
    if (ocr.text) ocrText = ocr.text
    const ocrRan = ocr.ran

    // 3) Шаблон банка: у каждого банка свой вид чека — банк определяем сами,
    //    покупателю выбирать его не нужно (скриншот или оригинал — не важно).
    const bank = parseBankReceipt(ocrText)
    const provider = bank.bank || detectProvider(ocrText, String(body.provider_code || 'dcity').toLowerCase())
    const parsedAmount = bank.amount ?? parseAmount(ocrText)
    const amount = parsedAmount ?? clientAmount ?? null
    const confirmed = bank.bank ? bank.statusConfirmed : looksSuccessfulByProvider(ocrText, provider)
    const recipient = bank.recipient || parseRecipient(ocrText)
    const operationNumber = bank.operation || parseOperationNumber(ocrText)
    const receiptAt = bank.dateISO || parseReceiptAt(ocrText)

    // Чек уже применяли в другом заказе или как оплата тарифа? Тогда не принимаем.
    // Скриншот того же чека ловится здесь же: нормализованный OCR-ключ и отпечаток
    // изображения совпадают, хотя байты JPEG другие.
    const usedNow = await usedAnywhere(ocrText, amount)
    if (usedNow && usedNow.found) {
      const usedNumber = Number(usedNow.order_number || 0)
      if (usedNow.kind === 'plan' || !usedNumber) {
        return alreadyUsedReply(usedNow)
      }
      const classified = await classifyUsedReceipt(
        supabaseUrl,
        serviceKey,
        order,
        usedNumber,
        String(usedNow.used_at || ''),
      )
      // Свой повтор по тому же заказу — «ждём продавца», чужой — предупреждение/страйк.
      return reply(classified)
    }

    // Старый чек без распознавания: в базе заглушка вместо текста — ищем по фото.
    const legacy = await legacyUsed(ocrText)
    if (legacy) {
      return reply(await classifyUsedReceipt(supabaseUrl, serviceKey, order, legacy.number, legacy.usedAt))
    }

    const payload = {
      source: ocrRan ? 'ocr_space' : imageBase64 ? 'photo' : ocrText ? 'receipt' : 'client',
      bank: bank.bank,
      bank_label: bank.bankLabel,
      fee: bank.fee,
      total: bank.total,
      sender: bank.sender,
      ocr_amount: parsedAmount,
      status_confirmed: confirmed,
      recipient_account: recipient,
      receipt_number: operationNumber,
      receipt_at: receiptAt,
      ocr_text: ocrText.slice(0, 4000),
      receipt_phash: receiptPhash,
    }

    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/submit_payment_receipt_v2`, {
      method: 'POST',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_order_id: orderId,
        p_amount: amount,
        p_provider: provider,
        p_ocr_text: ocrText.slice(0, 12000),
        p_receipt_url: receiptUrl,
        p_status_confirmed: confirmed,
        p_payload: payload,
        p_recipient_account: recipient,
        p_receipt_hash: receiptHash,
      }),
    })
    const data = await rpcRes.json().catch(() => null)
    if (!rpcRes.ok || !data) {
      console.warn('rpc failed', rpcRes.status, JSON.stringify(data)?.slice(0, 300))
      return new Response(JSON.stringify({ ok: false, error: 'rpc_unavailable' }), { status: 200, headers: corsHeaders })
    }

    // Чек уже применён: объясняем покупателю по-разному (свой повтор / чужой чек).
    if (data.ok === false && data.error === 'receipt_already_used') {
      const classified = await classifyUsedReceipt(
        supabaseUrl,
        serviceKey,
        order,
        Number(data.used_for_order || 0),
        String(data.used_at || ''),
      )
      return reply(classified)
    }

    return new Response(
      JSON.stringify({
        ...data,
        parsed: {
          amount,
          ocr_amount: parsedAmount,
          status_confirmed: confirmed,
          recipient,
          receipt_number: operationNumber,
          receipt_at: receiptAt,
          receipt_hash: receiptHash,
          receipt_phash: receiptPhash,
          provider_code: provider,
          bank: bank.bank,
          bank_label: bank.bankLabel,
          fee: bank.fee,
          total: bank.total,
          sender: bank.sender,
          ocr: ocrRan,
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    console.warn('internal', (err as Error)?.message)
    return new Response(JSON.stringify({ ok: false, error: 'internal_error' }), { status: 200, headers: corsHeaders })
  }
})
