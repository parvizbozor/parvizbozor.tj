// BozorTJ · логин ↔ email.
// В BozorTJ покупатели и продавцы входят по ЛОГИНУ (как в SmartMaktab),
// а Supabase Auth умеет работать только с email. Поэтому внутри Supabase
// для каждого логина создаётся синтетический email:
//     <логин>@bozortj.local
// Пользователь этот адрес никогда не видит и писем на него не получает.
//
// Модуль намеренно без зависимостей (ни Vite, ни supabase-js), чтобы его
// можно было проверять обычным Node: scripts/test-registration.mjs.

export const LOGIN_EMAIL_DOMAIN = 'bozortj.local'
export const LOGIN_EMAIL_SUFFIX = `@${LOGIN_EMAIL_DOMAIN}`

export type LoginError = 'empty' | 'invalid_login' | 'invalid_email'

export interface NormalizedLogin {
  valid: boolean
  error: LoginError | ''
  /** То, что хранится в profiles.login (нижний регистр, без пробелов). */
  handle: string
  /** Синтетический email для Supabase Auth. */
  email: string
  /** Как логин показывать пользователю. */
  display: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HANDLE_RE = /^[a-z0-9._-]{3,60}$/

/**
 * Приводит логин к каноническому виду.
 * - телефон `+992 90 123-45-67` → `901234567` (9 цифр, как в SmartMaktab);
 * - `Farhod.A` → `farhod.a`;
 * - реальный email (нужен только супер-админу Парвизу) остаётся как есть.
 */
export function normalizeLogin(raw: string): NormalizedLogin {
  const text = String(raw ?? '').trim()
  if (!text) return { valid: false, error: 'empty', handle: '', email: '', display: '' }

  if (text.includes('@')) {
    const email = text.toLowerCase()
    const ok = EMAIL_RE.test(email)
    return {
      valid: ok,
      error: ok ? '' : 'invalid_email',
      handle: email,
      email,
      display: email,
    }
  }

  const digits = text.replace(/[\s+()-]/g, '')
  const tjDigits = /^992(\d{9})$/.test(digits) ? digits.slice(3) : digits
  const handle = /^\d{7,15}$/.test(tjDigits) ? tjDigits : text.toLowerCase().replace(/\s+/g, '')

  if (!HANDLE_RE.test(handle)) {
    return { valid: false, error: 'invalid_login', handle, email: '', display: text }
  }
  return {
    valid: true,
    error: '',
    handle,
    email: `${handle}${LOGIN_EMAIL_SUFFIX}`,
    display: text,
  }
}

/** Логин → email, который понимает Supabase Auth. */
export function loginToEmail(login: string): string {
  const parsed = normalizeLogin(login)
  if (parsed.valid) return parsed.email
  // Даже невалидный логин превращаем в email — чтобы Auth ответил
  // «неверные данные», а не упал на пустом адресе.
  const fallback = String(login ?? '').trim().toLowerCase()
  return fallback.includes('@') ? fallback : `${fallback}${LOGIN_EMAIL_SUFFIX}`
}

/** Email → то, что видит пользователь (без `@bozortj.local`). */
export function displayLogin(emailOrLogin: string): string {
  const value = String(emailOrLogin ?? '').trim()
  if (!value) return ''
  return value.toLowerCase().endsWith(LOGIN_EMAIL_SUFFIX)
    ? value.slice(0, -LOGIN_EMAIL_SUFFIX.length)
    : value
}

/** Телефон к виду +992XXXXXXXXX (для профиля и заказов). */
export function normalizePhone(raw: string): string {
  const digits = String(raw ?? '').replace(/\D/g, '')
  if (!digits) return ''
  if (/^992\d{9}$/.test(digits)) return `+${digits}`
  if (/^\d{9}$/.test(digits)) return `+992${digits}`
  return `+${digits}`
}

// ============ Понятные тексты ошибок ============

const ERROR_TEXT: Record<string, string> = {
  empty: 'Введи логин и пароль.',
  invalid_login: 'Логин: 3–60 символов — латинские буквы, цифры, точка, дефис или подчёркивание.',
  invalid_email: 'Неверный email.',
  login_taken: 'Такой логин уже занят. Придумай другой.',
  login_already_exists: 'Такой логин уже занят. Придумай другой.',
  login_not_found: 'Аккаунта с таким логином нет.',
  password_too_short: 'Пароль слишком короткий — минимум 6 символов.',
  password_too_long: 'Пароль слишком длинный — максимум 128 символов.',
  login_required: 'Введи логин.',
  email_not_found: 'Аккаунта с таким email нет.',
  reset_password_failed: 'Не удалось сменить пароль. Попробуй ещё раз.',
  check_login_failed: 'Не удалось проверить логин. Попробуй ещё раз.',
  user_id_required: 'Сервер не передал пользователя. Попробуй ещё раз.',
  not_super_admin: 'Этот аккаунт не владелец платформы.',
  seller_not_found: 'Магазин не найден.',
  invalid_password: 'Пароль не подходит: минимум 6 символов.',
  bad_password: 'Неверный логин или пароль.',
  invalid_login_credentials: 'Неверный логин или пароль.',
  email_not_confirmed: 'Аккаунт не подтверждён. Напиши Парвизу — он подтвердит.',
  bad_role: 'Неизвестный тип аккаунта.',
  full_name_required: 'Напиши имя и фамилию.',
  store_name_required: 'Напиши название магазина.',
  user_already_registered: 'Такой логин уже занят. Придумай другой.',
  register_failed: 'Регистрация не прошла. Попробуй ещё раз.',
  create_user_failed: 'Сервер не смог создать аккаунт. Попробуй ещё раз.',
  register_account_failed: 'Аккаунт создан, но профиль не сохранился. Напиши Парвизу.',
  signin_after_register_failed: 'Аккаунт создан, но вход не удался. Попробуй войти вручную.',
  missing_supabase_env: 'Сервер не настроен: нет ключей Supabase. Напиши Парвизу.',
  unauthorized: 'Нужно войти заново.',
  forbidden: 'Нет прав: это может делать только Парвиз.',
  super_admin_required: 'Это может делать только Парвиз.',
  method_not_allowed: 'Сервер не понял запрос.',
  unsupported_action: 'Сервер не понял запрос.',
  network_error: 'Нет связи с сервером. Проверь интернет.',
  functions_not_deployed:
    'Регистрация на сервере ещё не включена (Edge Function «register-user»). Напиши Парвизу.',
  rate_limited: 'Слишком много попыток. Подожди минуту.',
  too_many_requests: 'Слишком много заявок на сброс. Подожди 10 минут и попробуй снова.',
  mail_rate_limited:
    'Почта Supabase сейчас на лимите писем (2 в час). Заявка уже у владельца — он выдаст новый пароль.',
  request_failed: 'Не удалось передать заявку. Попробуй ещё раз.',
  contact_email_failed: 'Не удалось сохранить почту. Попробуй ещё раз.',
  no_email: 'У аккаунта нет почты — новый пароль выдаст владелец.',
  email_required: 'Введи логин или почту.',
  reset_password_issued: 'Новый пароль выдан.',
  same_login: 'Это и есть твой текущий логин.',
  profile_update_failed: 'Не удалось сохранить профиль. Попробуй ещё раз.',
  profile_not_found: 'Профиль не найден. Войди заново.',
  login_change_failed: 'Не удалось сменить логин. Попробуй ещё раз.',
  admin_failed: 'Сервер не смог сменить логин. Попробуй ещё раз.',
  profile_failed: 'Логин изменён, но профиль не обновился. Напиши Парвизу.',
  not_authenticated: 'Нужно войти в аккаунт.',
  password_updated: 'Пароль изменён.',
  no_store: 'У аккаунта нет магазина — создай магазин заново.',
  store_not_found: 'Магазин не найден.',
  parent_store_required: 'Не указано, к какому магазину добавить филиал.',
  branch_failed: 'Не удалось создать филиал. Попробуй ещё раз.',
  auth_failed: 'Сервер не смог создать аккаунт филиала. Попробуй другой логин.',
  stock_failed: 'Не удалось изменить остаток. Попробуй ещё раз.',
  flags_failed: 'Не удалось сохранить настройку филиалов.',
  product_not_found: 'Товар не найден.',
}

/** Код ошибки сервера/Auth → текст для человека. */
export function authErrorMessage(code: string | undefined | null): string {
  const value = String(code ?? '').trim()
  if (!value) return 'Что-то пошло не так. Попробуй ещё раз.'
  const key = value.toLowerCase()
  if (ERROR_TEXT[key]) return ERROR_TEXT[key]
  // Тексты Supabase Auth приходят по-английски — переводим по подстроке.
  if (/invalid login credentials/i.test(value)) return ERROR_TEXT.invalid_login_credentials
  if (/user already registered|already been registered/i.test(value)) return ERROR_TEXT.login_taken
  if (/password should be at least|password.*6 characters/i.test(value)) return ERROR_TEXT.password_too_short
  if (/email not confirmed/i.test(value)) return ERROR_TEXT.email_not_confirmed
  if (/failed to fetch|networkerror|load failed/i.test(value)) return ERROR_TEXT.network_error
  if (/failed to send|non-2xx/i.test(value)) return ERROR_TEXT.functions_not_deployed
  return value
}
