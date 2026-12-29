const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Распарсиваем текст чека банковского перевода (русский/таджикский).
export function parseReceiptText(raw: string, fallbackProvider = 'dcity') {
  const clean = String(raw || '').replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();

  const labeledAmt = clean.match(
    /(?:сумма\s+операции|сумма\s+списания|сумма\s+перевода|сумма\s+оплаты|сумма\s+платежа|сумма|мабла[ғг][а-яёӣӯқҳҷғ]*)\s*:+?\s*(\d{1,6}(?:[.,]\d{1,2})?)/iu,
  );
  const currencyMatches = [...clean.matchAll(/(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:сомон[иӣ]?|TJS|смн|с\.)/giu)];
  const amounts = currencyMatches.map((m) => Number(m[1].replace(',', '.'))).filter((n) => Number.isFinite(n) && n > 0);
  const amount = labeledAmt ? Number(labeledAmt[1].replace(',', '.')) : amounts.length ? Math.max(...amounts) : null;

  const recipient =
    clean.match(/(?:сч[её]т\s+получателя|кошел[её]к\s+получателя|телефон\s+получателя|получатель|абонент|ҳисоби\s+гиранда|ба\s+ҳисоби|қабулкунанда)\s*[:=-]+?\s*\+?([\d\s()-]{9,20})/iu)
    || clean.match(/(?:на\s+номер|реквизит[а-яё]*)\s*[:=-]+?\s*\+?([\d\s()-]{9,20})/iu);
  let recipientAccount: string | null = null;
  if (recipient) {
    const digits = recipient[1].replace(/\D/g, '');
    recipientAccount = digits.length === 9 ? '992' + digits : digits.length >= 10 && digits.length <= 15 ? digits : null;
  }

  let provider = fallbackProvider;
  if (/амонатбонк|амонат|\bamo\*+/iu.test(clean)) provider = 'amonat';
  else if (/душанбе\s+сити|dushanbe\s+city|510022404|\bdc\s+city\b|\bdc\s+cry\b/iu.test(clean)) provider = 'dcity';
  else if (/алиф|alif/iu.test(clean)) provider = 'alif';
  else if (/эсхата|eskhata/iu.test(clean)) provider = 'eskhata';

  const reject = /(?:в\s+ожидани[ия]|ожидани[ея]|в\s+обработк[еи]|отказ|ошибка|отклонен[оа]?|отменен[оа]?|не\s+выполнен|не\s+исполнен|неуспешн|рад\s+шуд|хатогӣ|дар\s+интизор|pending|failed|rejected|declined)/iu;
  let statusConfirmed = false;
  if (reject.test(clean)) {
    statusConfirmed = false;
  } else if (provider === 'dcity') {
    const st = clean.match(/статус\s*:?\s*([а-яёa-z0-9_-]+(?:\s+[а-яёa-z0-9_-]+)?)/iu);
    statusConfirmed = Boolean(st?.[1] && /^успешн(?:ый|о)(?![а-яёa-z0-9_])/iu.test(st[1].trim()));
  } else {
    statusConfirmed = /(?:успешн[а-яё]*|операция\s+выполнена|исполнен[ао]?|выполнен[а-яё]*|проведен[а-яё]*|оплачен[а-яё]*|принят[а-яё]*|муваффақ[а-яёӣӯқҳҷғ]*|пардохт\s+шуд|иҷро\s+шуд|completed|paid|success)/iu.test(clean);
  }

  return { amount_declared: amount, recipient_account: recipientAccount, provider_code: provider, status_confirmed: statusConfirmed };
}

async function callOcrSpace(ocrKey: string, imageBase64: string) {
  const form = new FormData();
  form.set('base64Image', imageBase64);
  form.set('language', 'rus');
  form.set('isOverlayRequired', 'false');
  form.set('scale', 'true');
  form.set('OCREngine', '2');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch('https://api.ocr.space/parse/image', { method: 'POST', headers: { apikey: ocrKey }, body: form, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && !data?.IsErroredOnProcessing, data };
  } catch {
    return { ok: false, data: {} };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST')
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: corsHeaders });

  try {
    const authHeader = (req.headers.get('Authorization') || '').trim();
    // Гостевой покупатель может не иметь сессии: оплата пропускается,
    // так как submit_payment_receipt — security definer (проверка прав внутри).
    if (authHeader && !authHeader.startsWith('Bearer '))
      return new Response(JSON.stringify({ error: 'invalid_bearer_token' }), { status: 401, headers: corsHeaders });

    const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
    const key = Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const ocrKey = Deno.env.get('OCR_SPACE_API_KEY') || '';

    const body = await req.json();
    const orderId = Number(body.order_id || body.orderId || 0);
    const receiptText = String(body.receipt_text || body.ocr_text || body.client_text || '').trim();
    const imageBase64 = String(body.image_base64 || '').trim();
    const clientAmount = Number(body.amount_declared) > 0 ? Number(body.amount_declared) : null;
    const clientProvider = String(body.provider_code || 'dcity').trim().toLowerCase();

    if (!orderId) return new Response(JSON.stringify({ ok: false, error: 'invalid_order_id' }), { status: 400, headers: corsHeaders });

    let ocrText = receiptText;
    if (ocrKey && imageBase64.length > 32) {
      const attempt = await callOcrSpace(ocrKey, imageBase64);
      if (attempt.ok) {
        const results = Array.isArray(attempt.data?.ParsedResults) ? attempt.data.ParsedResults : [];
        const extracted = results.map((r: { ParsedText?: string }) => r?.ParsedText || '').join('\n').trim();
        if (extracted) ocrText = extracted;
      }
    }

    const parsed = parseReceiptText(ocrText, clientProvider);
    const amount = parsed.amount_declared ?? clientAmount;

    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(orderId + '|' + (imageBase64 || ocrText) + '|' + Date.now()));
    const receiptHash = Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');

    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/submit_payment_receipt`, {
      method: 'POST',
      headers: { apikey: key, Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_order_id: orderId,
        p_receipt_hash: receiptHash,
        p_provider: parsed.provider_code,
        p_amount: amount,
        p_ocr_text: ocrText.slice(0, 12000),
        p_ocr_payload: { source: ocrText ? 'receipt_text' : 'client_fallback', amount, recipient_account: parsed.recipient_account, status_confirmed: parsed.status_confirmed },
        p_recipient: parsed.recipient_account,
        p_status_confirmed: parsed.status_confirmed,
      }),
    });
    const rpcData = await rpcRes.json().catch(() => null);
    if (!rpcRes.ok)
      return new Response(JSON.stringify({ ok: false, error: rpcData?.message || 'rpc_submit_failed', details: rpcData }), { status: rpcRes.status, headers: corsHeaders });

    return new Response(JSON.stringify({ ...rpcData, parsed: { amount, recipient_account: parsed.recipient_account, provider_code: parsed.provider_code, status_confirmed: parsed.status_confirmed } }), { status: 200, headers: corsHeaders });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: (err as Error)?.message || 'internal_error' }), { status: 500, headers: corsHeaders });
  }
});
