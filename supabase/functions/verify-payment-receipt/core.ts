// Разбор текста чека об оплате — общий для Edge Function `verify-payment-receipt`
// (index.ts, там та же функция) и панели продавца: автопроверка чека за тариф
// выполняется прямо в браузере, чтобы продавец сразу видел вердикт.
// Совпадение с index.ts проверяется тестом `scripts/test-registration.mjs`.

export interface ParsedReceipt {
  amount_declared: number | null
  recipient_account: string | null
  provider_code: string
  status_confirmed: boolean
}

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
