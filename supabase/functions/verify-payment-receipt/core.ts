// Разбор текста чека об оплате — общий для Edge Function `verify-payment-receipt`
// (index.ts, там та же функция) и панели продавца: автопроверка чека за тариф
// выполняется прямо в браузере, чтобы продавец сразу видел вердикт.
// Совпадение с index.ts проверяется тестом `scripts/test-registration.mjs`.
//
// Правила разбора взяты из открытого SmartMaktab (github.com/smartmaktabtj/smartmaktab,
// supabase/functions/verify-payment-receipt): номер операции, дата/время перевода,
// провайдер по маркерам, строгий статус «Успешный» для Душанбе Сити.

export interface ParsedReceipt {
  amount_declared: number | null
  recipient_account: string | null
  provider_code: string
  status_confirmed: boolean
  transaction_id: string | null
  receipt_paid_at: string | null
}

/** Номер операции/транзакции — главный признак того, что чек уже применяли. */
export function parseTransactionId(raw: string): string | null {
  const clean = String(raw || '').replace(/\r/g, ' ').replace(/[ \t]+/g, ' ');
  const labeled = clean.match(
    /(?:номер\s*транзакции|номер\s*операции|id\s*операции|код\s*операции|рақами\s*амалиёт|рақами\s*амал|transaction\s*(?:id|number)|operation\s*(?:id|number))[^A-Za-zА-Яа-яЁёӢӣ0-9]{0,6}([A-Za-zА-Яа-я0-9-]{3,32})/iu,
  );
  const fallback = clean.match(/(?:чек|квитанция|расид)[^A-Za-zА-Яа-яЁё0-9]{0,6}(?:№|номер|no\.?)[^A-Za-zА-Яа-яЁё0-9]{0,4}([A-Za-z0-9-]{3,32})/iu);
  const value = (labeled?.[1] || fallback?.[1] || '').trim();
  if (!value) return null;
  const normalized = value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return normalized.length >= 3 ? normalized : null;
}

/**
 * Дата и время перевода → ISO со смещением +05:00 (Душанбе).
 * Если на чеке только дата — ставим полдень, как в SmartMaktab.
 */
export function parseReceiptPaidAt(raw: string): string | null {
  const clean = String(raw || '').replace(/\r/g, ' ');
  let year = 0;
  let month = 0;
  let day = 0;

  const dmy = clean.match(/\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/);
  const isoDate = clean.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    const y = Number(dmy[3]);
    year = y < 100 ? 2000 + y : y;
  } else if (isoDate) {
    year = Number(isoDate[1]);
    month = Number(isoDate[2]);
    day = Number(isoDate[3]);
  }
  if (!year || !month || !day || month > 12 || day > 31) return null;

  const time = clean.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
  let hours = 12;
  let minutes = 0;
  let seconds = 0;
  if (time) {
    const h = Number(time[1]);
    const m = Number(time[2]);
    if (h < 24 && m < 60) {
      hours = h;
      minutes = m;
      seconds = time[3] ? Number(time[3]) : 0;
    }
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}+05:00`;
}

// Парсим текст чека банковского перевода (русский/таджикский).
export function parseReceiptText(raw: string, fallbackProvider = 'dcity'): ParsedReceipt {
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
  else if (/душанбе\s+сити|dushanbe\s+city|510022404|\bdc\s+city\b|\bdc\s+cry\b|\bdc\s+next\b/iu.test(clean)) provider = 'dcity';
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

  return {
    amount_declared: amount,
    recipient_account: recipientAccount,
    provider_code: provider,
    status_confirmed: statusConfirmed,
    transaction_id: parseTransactionId(clean),
    receipt_paid_at: parseReceiptPaidAt(clean),
  };
}
