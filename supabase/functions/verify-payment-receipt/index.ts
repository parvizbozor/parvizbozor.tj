// Проверка чека покупателя — «как в SmartMaktab»: чек принимается всегда,
// неоднозначные случаи уходят продавцу на ручную проверку, а не отклоняются.
//
// Важное: функция НИКОГДА не отвечает статусом 4xx/5xx на «плохой» чек.
// Раньше из-за этого покупатель видел «Чек не прошёл проверку» с уже оплаченными деньгами.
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

/** Сумма перевода: «сумма 250 с.», «250 сомони», «итого: 1 490». */
export function parseAmount(text: string): number | null {
  const candidates: number[] = []
  for (const re of [SUM_RE, TJS_RE]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const n = toNumber(m[1] || '')
      if (n) candidates.push(n)
    }
  }
  if (!candidates.length) return null
  // Берём наибольшее: в чеке бывают комиссии и остатки, сумма перевода — самая крупная.
  return candidates.sort((a, b) => b - a)[0]
}

/** Счёт получателя из чека: «992206800600», «206800600», «**** 4567». */
export function parseRecipient(text: string): string {
  const m = text.match(/(?:сч[её]т\s*получател[яь]|получател[ьи]|на\s*сч[её]т|карта|номер\s*карты)[^\d]{0,24}([\d*\s]{6,30})/i)
  if (!m) return ''
  return (m[1] || '').replace(/\D/g, '')
}

/** Похоже ли на успешный перевод. Неуверенность трактуем как «успешно» — решает продавец. */
export function looksSuccessful(text: string): boolean {
  if (!text) return false
  if (SUCCESS_RE.test(text)) return true
  return !FAIL_RE.test(text)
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
    // Отпечаток фото из браузера: один чек = одна оплата.
    const receiptHash = String(body.receipt_hash || '').trim()
    const clientAmount = Number(body.amount_declared) > 0 ? Number(body.amount_declared) : null
    let ocrText = String(body.receipt_text || body.ocr_text || '').trim()

    if (!orderId) return new Response(JSON.stringify({ ok: false, error: 'order_not_found' }), { status: 200, headers: corsHeaders })

    // 1) Распознаём фото, если есть ключ OCR и само фото.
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

    const parsedAmount = parseAmount(ocrText)
    // Сумма не распозналась → доверяем покупателю: он платил сумму заказа.
    const amount = parsedAmount ?? clientAmount ?? null
    const confirmed = looksSuccessful(ocrText)
    const recipient = parseRecipient(ocrText)

    const payload = {
      source: ocrText ? 'receipt' : receiptUrl ? 'photo' : 'client',
      ocr_amount: parsedAmount,
      status_confirmed: confirmed,
      recipient_account: recipient,
      ocr_text: ocrText.slice(0, 4000),
    }

    // 2) Пишем чек в базу. Функция submit_payment_receipt_v2 никогда не «отклоняет» чек.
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
      // Клиент повторит запись напрямую в базу.
      return new Response(JSON.stringify({ ok: false, error: 'rpc_unavailable' }), { status: 200, headers: corsHeaders })
    }

    return new Response(
      JSON.stringify({ ...data, parsed: { amount, ocr_amount: parsedAmount, status_confirmed: confirmed, recipient, ocr: Boolean(ocrText) } }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    console.warn('internal', (err as Error)?.message)
    return new Response(JSON.stringify({ ok: false, error: 'internal_error' }), { status: 200, headers: corsHeaders })
  }
})
