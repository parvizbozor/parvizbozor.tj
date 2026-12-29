// Автопроверка чека об оплате тарифа.
//
// Разбор текста живёт в Edge Function `verify-payment-receipt` (core.ts) —
// тот же код работает и на сервере, и здесь, поэтому продавец видит вердикт
// сразу, а Парвиз — те же цифры в очереди чеков.

import { parseReceiptText } from '../../supabase/functions/verify-payment-receipt/core.ts'

export interface ReceiptCheck {
  /** Сумма, найденная в чеке. */
  amount: number | null
  /** Сколько должно быть по тарифу. */
  expected: number
  /** Разница: отрицательная — недоплата. */
  diff: number
  verdict: 'ok' | 'overpaid' | 'underpaid' | 'unknown'
  /** Есть ли на чеке отметка «успешно / выполнено». */
  statusConfirmed: boolean
  /** Дата из чека в виде ДД.ММ.ГГГГ (если нашли). */
  date: string
  /** Последние 4 цифры карты получателя (если нашли). */
  cardLast4: string
  provider: string
  warnings: string[]
  /** Короткий вердикт для человека: «✓ Сумма совпадает». */
  summary: string
}

const PROVIDER_LABELS: Record<string, string> = {
  dcity: 'Душанбе Сити',
  amonat: 'Амонатбанк',
  alif: 'Алиф',
  eskhata: 'Эсхата',
}

/** Достаём дату операции: 29.12.2026, 29/12/26, 2026-12-29. */
export function findReceiptDate(text: string): string {
  const clean = String(text || '')
  const dmy = clean.match(/\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/)
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]
    return `${dmy[1].padStart(2, '0')}.${dmy[2].padStart(2, '0')}.${year}`
  }
  const ymd = clean.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/)
  if (ymd) return `${ymd[3]}.${ymd[2]}.${ymd[1]}`
  return ''
}

/** Последние 4 цифры карты получателя: «**** 1234», «карта 1234». */
export function findCardLast4(text: string): string {
  const clean = String(text || '')
  const masked = clean.match(/(?:\*{2,}\s*){1,3}(\d{4})\b/)
  if (masked) return masked[1]
  const full = clean.match(/\b(?:\d{4}[\s-]){3}(\d{4})\b/)
  if (full) return full[1]
  const labeled = clean.match(/(?:карт[аеуы]|card|корт[аи]?)\D{0,12}(\d{4})\b/iu)
  if (labeled) return labeled[1]
  return ''
}

/**
 * Проверяем текст чека против цены тарифа.
 * Ничего не решаем за Парвиза — только показываем, что видно в чеке.
 */
export function checkReceipt(text: string, expected: number): ReceiptCheck {
  const clean = String(text || '').trim()
  const want = Math.max(0, Number(expected) || 0)
  const parsed = parseReceiptText(clean)
  const amount = parsed.amount_declared
  const warnings: string[] = []

  let verdict: ReceiptCheck['verdict'] = 'unknown'
  let diff = 0
  if (amount != null && want > 0) {
    diff = Math.round((amount - want) * 100) / 100
    if (diff < -0.01) {
      verdict = 'underpaid'
      warnings.push(`На чеке ${amount} с. — не хватает ${Math.abs(diff)} с.`)
    } else if (diff > 0.01) {
      verdict = 'overpaid'
      warnings.push(`На чеке больше на ${diff} с. — проверьте, что это тот платёж`)
    } else {
      verdict = 'ok'
    }
  } else if (want > 0) {
    warnings.push('Сумму в чеке найти не удалось — проверьте текст или пришлите ссылку')
  }

  if (!parsed.status_confirmed) {
    warnings.push('На чеке нет отметки об успешной операции')
  }
  const date = findReceiptDate(clean)
  if (!date) warnings.push('Дата операции в чеке не найдена')

  const summary =
    verdict === 'ok'
      ? `✓ Сумма совпадает: ${amount} с.`
      : verdict === 'overpaid'
        ? `Сумма больше тарифа: ${amount} с. (тариф ${want} с.)`
        : verdict === 'underpaid'
          ? `Недоплата: на чеке ${amount} с., нужно ${want} с.`
          : 'Сумма в чеке не распознана'

  return {
    amount,
    expected: want,
    diff,
    verdict,
    statusConfirmed: Boolean(parsed.status_confirmed),
    date,
    cardLast4: findCardLast4(clean) || (parsed.recipient_account ? parsed.recipient_account.slice(-4) : ''),
    provider: parsed.provider_code,
    warnings,
    summary,
  }
}

/** Название банка/сервиса для человека. */
export function providerLabel(code: string): string {
  return PROVIDER_LABELS[code] || code || ''
}

/** payload для seller_payments.auto_check — то же, что увидит Парвиз в очереди. */
export function receiptAutoCheck(check: ReceiptCheck): Record<string, unknown> {
  return {
    amount: check.amount,
    expected: check.expected,
    diff: check.diff,
    verdict: check.verdict,
    status: check.statusConfirmed ? 'успешно' : 'не подтверждён',
    date: check.date,
    card_last4: check.cardLast4,
    provider: check.provider,
  }
}
