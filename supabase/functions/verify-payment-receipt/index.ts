// Проверка чека покупателя — «как в SmartMaktab».
//
// Правила:
//   * чек никогда не «отклоняется» — максимум уходит продавцу на ручную проверку;
//   * отпечаток фото считается здесь, на сервере, по байтам картинки:
//     один чек нельзя применить дважды и нельзя переиспользовать в другом заказе;
//   * номер операции банка (если распознан) тоже уникален;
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
  const m = text.match(/(?:сч[её]т\s*получател[яь]|получател[ьи]|на\s*сч[её]т|карта|номер\s*карты)[^\d]{0,24}([\d*\s]{6,30})/i)
  return m ? (m[1] || '').replace(/\D/g, '') : ''
}

export function parseOperationNumber(text: string): string {
  const m = text.match(/(?:номер\s*операции|№\s*операции|код\s*операции|операция\s*№|operation\s*(?:id|number))[^\d]{0,16}(\d{5,20})/i)
  return m ? m[1] : ''
}

/** Дата и время перевода из текста чека (Душанбе = UTC+5). */
export function parseReceiptAt(text: string): string {
  const d = text.match(/(?:дата(?:\s*операции)?)[^\d]{0,12}(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/i)
  if (!d) return ''
  const t = text.match(/(?:время(?:\s*операции)?)[^\d]{0,12}(\d{1,2}):(\d{2})(?::(\d{2}))?/i)
  const year = Number(d[3]) < 100 ? 2000 + Number(d[3]) : Number(d[3])
  const month = Number(d[2])
  const day = Number(d[1])
  if (!year || !month || !day) return ''
  const hours = t ? Number(t[1]) : 0
  const minutes = t ? Number(t[2]) : 0
  const seconds = t && t[3] ? Number(t[3]) : 0
  const ms = Date.UTC(year, month - 1, day, hours - 5, minutes, seconds)
  if (!Number.isFinite(ms)) return ''
  return new Date(ms).toISOString()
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
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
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
    for (const row of rows.slice(0, 25)) {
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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST')
    return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), { status: 200, headers: corsHeaders })

  try {
    const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '')
    const serviceKey =
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || Deno.env.get('SUPABASE_ANON_KEY') || ''
    const ocrKey = Deno.env.get('OCR_SPACE_API_KEY') || ''

    const body = await req.json().catch(() => ({}))
    const orderId = Number(body.order_id || body.orderId || 0)
    const receiptUrl = String(body.receipt_url || '').trim()
    const imageBase64 = String(body.image_base64 || '').trim()
    const clientAmount = Number(body.amount_declared) > 0 ? Number(body.amount_declared) : null
    let ocrText = String(body.receipt_text || body.ocr_text || '').trim()

    if (!orderId) return new Response(JSON.stringify({ ok: false, error: 'order_not_found' }), { status: 200, headers: corsHeaders })

    // Отпечаток фото считаем здесь, а не в браузере: клиенту доверять нельзя.
    const photoHash = imageBase64 ? await imageHash(imageBase64) : ''
    const receiptHash = photoHash || String(body.receipt_hash || '').trim()

    if (ocrKey && imageBase64.length > 32) {
      try {
        const payload = imageBase64.includes(',') ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`
        const res = await fetch('https://api.ocr.space/parse/image', {
          method: 'POST',
          headers: { apikey: ocrKey, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ base64Image: payload, language: 'rus', OCREngine: '2', scale: 'true', isTable: 'false' }),
        })
        const data = await res.json().catch(() => null)
        const text = (Array.isArray(data?.ParsedResults) ? data.ParsedResults : [])
          .map((r: { ParsedText?: string }) => r?.ParsedText || '')
          .join('\n')
          .trim()
        if (text) ocrText = text
      } catch (err) {
        console.warn('ocr failed', (err as Error)?.message)
      }
    }

    // Тот же чек уже применяли (даже если старая запись была без отпечатка)?
    if (receiptHash) {
      const used = await findUsedReceipt(supabaseUrl, serviceKey, orderId, receiptHash)
      if (used) {
        return new Response(
          JSON.stringify({ ok: false, error: 'receipt_already_used', used_for_order: used.number }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
        )
      }
    }

    const parsedAmount = parseAmount(ocrText)
    const amount = parsedAmount ?? clientAmount ?? null
    const confirmed = looksSuccessful(ocrText)
    const recipient = parseRecipient(ocrText)
    const operationNumber = parseOperationNumber(ocrText)
    const receiptAt = parseReceiptAt(ocrText)

    const payload = {
      source: imageBase64 ? 'photo' : ocrText ? 'receipt' : 'client',
      ocr_amount: parsedAmount,
      status_confirmed: confirmed,
      recipient_account: recipient,
      receipt_number: operationNumber,
      receipt_at: receiptAt,
      ocr_text: ocrText.slice(0, 4000),
    }

    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/submit_payment_receipt_v2`, {
      method: 'POST',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_order_id: orderId,
        p_amount: amount,
        p_provider: String(body.provider_code || 'dcity').toLowerCase(),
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
          ocr: Boolean(ocrText),
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    console.warn('internal', (err as Error)?.message)
    return new Response(JSON.stringify({ ok: false, error: 'internal_error' }), { status: 200, headers: corsHeaders })
  }
})
