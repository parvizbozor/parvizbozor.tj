/**
 * Реквизиты магазина: номер карты и кошелёк-телефон.
 *
 * Продавец пишет номер как удобно («+992 20 680 06 00», «20 680 06 00», «992206800600»),
 * а в базу и в чек банка он попадает по-разному. Здесь одна точка правды:
 *   • храним только цифры, кошелёк — ровно 9 цифр;
 *   • покупателю показываем «+992 20 680 06 00»;
 *   • копируем «992206800600» — ровно так, как в чеке DC.
 */

/** Кошелёк/телефон: только цифры, без +992. «+992 20 680 06 00» → «206800600». */
export function normalizeWallet(raw: string): string {
  let d = String(raw || '').replace(/\D/g, '')
  if (d.length > 9 && d.startsWith('992')) d = d.slice(3)
  if (d.length > 9) d = d.slice(-9)
  return d
}

/** Как показать кошелёк покупателю: «+992 20 680 06 00». */
export function prettyWallet(raw: string): string {
  const d = normalizeWallet(raw)
  if (d.length !== 9) return String(raw || '').trim()
  return `+992 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7, 9)}`
}

/** Что копировать покупателю: «992206800600» — как в чеке банка. */
export function walletForTransfer(raw: string): string {
  const d = normalizeWallet(raw)
  return d.length === 9 ? `992${d}` : d
}

/** Номер карты без пробелов — так его понимает база и сверка чеков. */
export function normalizeCard(raw: string): string {
  return String(raw || '').replace(/\D/g, '')
}

/** «5100 2240 4123 4567» для показа и копирования. */
export function prettyCardNumber(raw: string): string {
  return normalizeCard(raw).replace(/(\d{4})(?=\d)/g, '$1 ')
}

/**
 * Совпадает ли получатель из чека с реквизитами магазина.
 * Сравниваем последние 9 цифр: «992206800600» = «206800600».
 */
export function receiptRecipientMatches(
  receiptAccount: string,
  pay: { card?: string; payPhone?: string } | null,
): boolean {
  const tail = (v: string) => normalizeCard(v).slice(-9)
  const got = tail(receiptAccount)
  if (got.length < 9) return true
  if (!pay) return true
  return got === tail(pay.card || '') || got === tail(pay.payPhone || '')
}
