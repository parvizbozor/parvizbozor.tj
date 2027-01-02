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
  const isoDate = clean.match(/\b(20\d{2})-(\d{2})-(\d{2})(?!\d)/);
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

  const time = clean.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/);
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

// Парсим текст чека банковского перевода (русский/таджикский).
export function parseReceiptText(raw: string, fallbackProvider = 'dcity'): ParsedReceipt {
  const clean = String(raw || '').replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();
  // 1) Сначала пробуем шаблон банка: у каждого банка свой вид чека, и там
  //    поля читаются точнее, чем по общим ключевым словам.
  const bank = parseBankReceipt(clean);

  const labeledAmt = clean.match(
    /(?:сумма\s+операции|сумма\s+списания|сумма\s+перевода|сумма\s+оплаты|сумма\s+платежа|сумма|мабла[ғг][а-яёӣӯқҳҷғ]*)\s*:+?\s*(\d{1,6}(?:[.,]\d{1,2})?)/iu,
  );
  const currencyMatches = [...clean.matchAll(/(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:сомон[иӣ]?|TJS|смн|с\.)/giu)];
  const amounts = currencyMatches.map((m) => Number(m[1].replace(',', '.'))).filter((n) => Number.isFinite(n) && n > 0);
  const amount = bank.amount ?? (labeledAmt ? Number(labeledAmt[1].replace(',', '.')) : amounts.length ? Math.max(...amounts) : null);

  const recipient =
    clean.match(/(?:сч[её]т\s+получателя|кошел[её]к\s+получателя|телефон\s+получателя|получатель|абонент|ҳисоби\s+гиранда|ба\s+ҳисоби|қабулкунанда)\s*[:=-]+?\s*\+?([\d\s()-]{9,20})/iu)
    || clean.match(/(?:на\s+номер|реквизит[а-яё]*)\s*[:=-]+?\s*\+?([\d\s()-]{9,20})/iu);
  let recipientAccount: string | null = bank.recipient || null;
  if (!recipientAccount && recipient) {
    const digits = recipient[1].replace(/\D/g, '');
    recipientAccount = digits.length === 9 ? '992' + digits : digits.length >= 10 && digits.length <= 15 ? digits : null;
  }

  let provider = bank.bank || fallbackProvider;
  if (!bank.bank && /амонатбонк|амонат|\bamo\*+/iu.test(clean)) provider = 'amonat';
  else if (!bank.bank && /душанбе\s+сити|dushanbe\s+city|510022404|\bdc\s+city\b|\bdc\s+cry\b|\bdc\s+next\b/iu.test(clean)) provider = 'dcity';
  else if (!bank.bank && /алиф|alif/iu.test(clean)) provider = 'alif';
  else if (!bank.bank && /эсхата|eskhata/iu.test(clean)) provider = 'eskhata';

  const reject = /(?:в\s+ожидани[ия]|ожидани[ея]|в\s+обработк[еи]|отказ|ошибка|отклонен[оа]?|отменен[оа]?|не\s+выполнен|не\s+исполнен|неуспешн|рад\s+шуд|хатогӣ|дар\s+интизор|pending|failed|rejected|declined)/iu;
  let statusConfirmed = false;
  if (bank.bank) {
    statusConfirmed = bank.statusConfirmed;
  } else if (reject.test(clean)) {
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
    transaction_id: bank.operation || parseTransactionId(clean),
    receipt_paid_at: bank.dateISO || parseReceiptPaidAt(clean),
  };
}
