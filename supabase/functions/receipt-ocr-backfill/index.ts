// Распознавание чеков, которые пришли без OCR (фото есть, а номер операции — нет).
//
// Зачем: покупатель прислал фото чека, функция verify-payment-receipt не успела
// распознать (или фото ушло в запасной путь без OCR) — в базе остался пустой
// ocr_text, и продавец видел «Номер операции не распознан — продавец сверит чек
// вручную». Этот же чек можно было прислать ещё раз: проверка «один чек = одна
// оплата» его не узнавала.
//
// Что делает: раз в 10 минут (cron) берёт чеки «на проверке» без текста, распознаёт
// их по сохранённому фото, запоминает номер операции, дату и сумму — и пишет
// продавцу вердикт: «уже использован для заказа №…» или «можно принимать».

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SUM_RE = /(?:сумма|маблағ|маблаг|итого|к оплате|перевод|оплата)[^\d]{0,24}(\d[\d\s.,]*)/gi
const TJS_RE = /(\d[\d\s.,]{0,12})\s*(?:сомон[иь]?|тжс|tjs|c\.|смн)/gi
const SUCCESS_RE = /(успешн|исполнен|завершен|завершён|выполнен|проведен|проведён|оплачен|переведен|переведён|approved|success|completed)/i
const FAIL_RE = /(в\s*ожидании|ожидает|отклонен|отклонён|отказ|ошибка|не\s*выполнен|возврат|cancel|failed|declined)/i
const PLACEHOLDER = 'Фото чека приложено (распознавание недоступно)'

function toNumber(raw: string): number | null {
  const cleaned = raw.replace(/\s/g, '').replace(/,/g, '.')
  const m = cleaned.match(/\d+(?:\.\d{1,2})?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) && n > 0 ? n : null
}

function parseAmount(text: string): number | null {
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

function parseRecipient(text: string): string {
  const m = text.match(
    /(?:сч[её]т\s*получател[яь]|получател[ьи]|на\s*сч[её]т|карта|номер\s*карты|кошел[её]к\s*получателя|ҳисоби\s*гиранда|қабулкунанда)[^\d]{0,24}([\d*\s]{6,30})/i,
  )
  const digits = m ? (m[1] || '').replace(/\D/g, '') : ''
  if (digits.length === 9) return '992' + digits
  return digits.length >= 10 && digits.length <= 15 ? digits : ''
}

function parseOperationNumber(text: string): string {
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

function detectProvider(text: string, fallback = 'dcity'): string {
  const clean = String(text || '')
  if (/амонатбонк|амонат|\bamo\*+/i.test(clean)) return 'amonat'
  if (/душанбе\s+сити|dushanbe\s+city|510022404|\bdc\s+city\b|\bdc\s+cry\b|\bdc\s+next\b/i.test(clean)) return 'dcity'
  if (/алиф|alif/i.test(clean)) return 'alif'
  if (/эсхата|eskhata/i.test(clean)) return 'eskhata'
  return fallback
}

function looksSuccessfulByProvider(text: string, provider: string): boolean {
  if (!text) return false
  if (FAIL_RE.test(text)) return false
  if (provider === 'dcity') {
    const st = text.match(/статус\s*:?\s*([а-яёa-z0-9_-]+(?:\s+[а-яёa-z0-9_-]+)?)/i)
    return Boolean(st?.[1] && /^успешн(?:ый|о)(?![а-яёa-z0-9_])/i.test(st[1].trim()))
  }
  return SUCCESS_RE.test(text) || !FAIL_RE.test(text)
}

function parseReceiptAt(text: string): string {
  const clean = String(text || '').replace(/\r/g, ' ')
  let year = 0
  let month = 0
  let day = 0
  const dmy = clean.match(/\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/)
  const isoDate = clean.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/)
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
  const t = clean.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/)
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

async function ocrByUrl(ocrKey: string, url: string): Promise<string> {
  if (!ocrKey || !url) return ''
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    // ВАЖНО: у OCR.space адрес /parse/imageurl отвечает только на GET. Распознавание
    // по ссылке делаем через POST /parse/image с полем url — иначе всегда 404.
    const res = await fetch('https://api.ocr.space/parse/image', {
      method: 'POST',
      headers: { apikey: ocrKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ url, language: 'rus', OCREngine: '2', scale: 'true', isTable: 'false' }),
      signal: controller.signal,
    })
    clearTimeout(timer)
    const data = await res.json().catch(() => null)
    return (Array.isArray(data?.ParsedResults) ? data.ParsedResults : [])
      .map((r: { ParsedText?: string }) => r?.ParsedText || '')
      .join('\n')
      .trim()
  } catch (err) {
    console.warn('ocr url failed', (err as Error)?.message)
    return ''
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const url = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '')
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || ''
    const ocrKey = Deno.env.get('OCR_SPACE_API_KEY') || ''
    const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }

    const listRes = await fetch(
      `${url}/rest/v1/payment_submissions?select=id,order_id,receipt_url,receipt_number,ocr_text,status,orders(number,total)&status=eq.pending&order=id.desc&limit=10`,
      { headers },
    )
    const rows = await listRes.json().catch(() => [])
    const report: Record<string, unknown>[] = []

    for (const row of Array.isArray(rows) ? rows : []) {
      const id = Number(row?.id || 0)
      const receiptUrl = String(row?.receipt_url || '').trim()
      const stored = String(row?.ocr_text || '').trim()
      const number = Number(row?.orders?.number || 0)
      // Чек уже с текстом или без фото — сюда нечего распознавать.
      if (!id || !receiptUrl || number <= 0) continue
      if (stored && stored !== PLACEHOLDER) continue

      // OCR.space не читает webp (а старые чеки могли сохраниться именно в webp).
      const head = await fetch(receiptUrl).then((r) => r.arrayBuffer()).catch(() => null)
      const magic = head ? new Uint8Array(head.slice(0, 16)) : new Uint8Array()
      const isWebp = magic.length >= 12 && String.fromCharCode(...magic.slice(0, 4)) === 'RIFF' && String.fromCharCode(...magic.slice(8, 12)) === 'WEBP'

      const text = isWebp ? '' : await ocrByUrl(ocrKey, receiptUrl)
      if (text.length < 20) {
        const note = isWebp
          ? 'Фото в формате webp — распознать не удалось, проверьте вручную'
          : 'Распознать не удалось — проверьте вручную'
        await fetch(`${url}/rest/v1/payment_submissions?id=eq.${id}`, {
          method: 'PATCH',
          headers: { ...headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ review_note: note }),
        })
        report.push({ id, number, ok: false, why: isWebp ? 'webp' : 'ocr_empty' })
        continue
      }

      const provider = detectProvider(text)
      const amount = parseAmount(text)
      const recipient = parseRecipient(text)
      const operation = parseOperationNumber(text)
      const receiptAt = parseReceiptAt(text)
      const confirmed = looksSuccessfulByProvider(text, provider)

      const payload = {
        source: 'ocr_space',
        ocr_amount: amount,
        status_confirmed: confirmed,
        recipient_account: recipient,
        receipt_number: operation,
        receipt_at: receiptAt,
        ocr_text: text.slice(0, 4000),
      }

      const patchRes = await fetch(`${url}/rest/v1/payment_submissions?id=eq.${id}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({
          ocr_text: text.slice(0, 12000),
          ocr_payload: payload,
          receipt_number: operation || null,
          receipt_at: receiptAt || null,
          recipient_account: recipient,
          provider_code: provider,
          status_confirmed: confirmed,
          amount_declared: amount ?? row?.orders?.total ?? null,
        }),
      })

      // Ключ чека по тексту — чтобы тот же чек ловился проверкой «один чек = одна оплата».
      await fetch(`${url}/rest/v1/rpc/receipt_set_ocr_text`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_id: id, p_ocr: text.slice(0, 4000) }),
      })

      // Этот же чек уже оплачивал другой заказ?
      const usedRes = await fetch(`${url}/rest/v1/rpc/receipt_used_anywhere`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_tx: operation || null, p_hash: null, p_ocr_text: text.slice(0, 4000) }),
      })
      const used = await usedRes.json().catch(() => null)
      const usedNumber = Number(used?.order_number || 0)
      const usedAt = String(used?.used_at || '')

      let note = ''
      if (used?.found && usedNumber > 0 && usedNumber !== number) {
        const day = usedAt ? usedAt.slice(0, 10).split('-').reverse().join('.') : ''
        note = `Этот чек уже использован для оплаты заказа №${usedNumber}${day ? ` (${day})` : ''} — не принимайте`
      } else if (operation && confirmed) {
        note = `№ операции ${operation}, сумма ${amount ?? 0} с. — можно принимать`
      } else if (operation) {
        note = `№ операции ${operation}, сумма ${amount ?? 0} с. — в чеке нет подтверждения «успешный», проверьте вручную`
      } else {
        note = 'Распознать не удалось — проверьте вручную'
      }

      await fetch(`${url}/rest/v1/payment_submissions?id=eq.${id}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({ review_note: note }),
      })

      report.push({ id, number, ok: patchRes.ok, operation, amount, confirmed, usedNumber, note })
    }

    return new Response(JSON.stringify({ ok: true, checked: report.length, report }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: (err as Error)?.message || 'internal' }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})