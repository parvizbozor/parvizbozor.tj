// BozorTJ · Edge Function «password-reset» — кнопка «Забыли пароль?» в окне входа.
//
// Схема взята из SmartMaktab: в окне входа рядом с «Войти» есть кнопка
// «Отправить ссылку для задания пароля». Она шлёт Supabase Auth
// POST /auth/v1/recover, человек получает письмо со ссылкой и по ней
// задаёт новый пароль (страница ловит #access_token=…&type=recovery).
//
// Особенность BozorTJ: у магазинов и покупателей email в Auth синтетический
// (<логин>@bozortj.local) — письмо туда не дойдёт. Поэтому:
//   • есть настоящая почта (profiles.contact_email или реальный Auth email)
//     → отправляем ссылку на неё;
//   • настоящей почты нет → создаём заявку в password_reset_requests,
//     владелец видит её в панели и выдаёт пароль кнопкой «🔑 Новый пароль».
// Так человек никогда не упирается в тупик «письмо не пришло».
//
// Логика отделена от Deno (core.ts) и проверяется в scripts/test-registration.mjs.

export const LOGIN_EMAIL_SUFFIX = '@bozortj.local'

/** Куда вернуть человека после клика по ссылке из письма. */
export const DEFAULT_SITE_URL = 'https://parvizbozor.github.io/parvizbozor.tj'

/** Разрешённые страницы — защита от подстановки чужого адреса в redirect_to. */
export const RESET_PAGES = ['parviz.html', 'seller.html', 'shop.html', 'index.html'] as const

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HANDLE_RE = /^[a-z0-9._-]{3,60}$/

export interface ResetEnv {
  supabaseUrl: string
  /** Публичный ключ — нужен только для вызовов Auth без сессии. */
  publicKey: string
  /** Секретный ключ service_role: им отправляем письмо и пишем заявку. */
  serviceKey: string
  /** Адрес сайта для ссылки в письме (по умолчанию — GitHub Pages). */
  siteUrl?: string
}

type FetchImpl = (url: string, init?: any) => Promise<any>

export interface ResetDeps {
  env: ResetEnv
  fetchImpl?: FetchImpl
}

interface SbResult {
  ok: boolean
  status: number
  data: any
  errMsg: string
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function serviceHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', ...extra }
  // ВАЖНО: PostgREST берёт роль из Authorization, а не из apikey.
  // Без этой строки запросы к /rest/v1 шли как anon и RLS отдавала пустоту —
  // поэтому «логин не найден» и пустые роли в списке пользователей.
  if (key) headers.Authorization = `Bearer ${key}`
  return headers
}

function pickError(data: any): string {
  if (!data || typeof data !== 'object') return ''
  return String(data.message || data.msg || data.error_description || data.error || '')
}

async function sbFetch(fetchImpl: FetchImpl, url: string, init: any): Promise<SbResult> {
  const res = await fetchImpl(url, init)
  const text = await res.text().catch(() => '')
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  return { ok: res.ok, status: res.status, data, errMsg: pickError(data) }
}

/** Настоящая ли это почта (а не синтетический логин-адрес). */
export function isRealEmail(value: unknown): boolean {
  const email = String(value ?? '').trim().toLowerCase()
  if (!email || email.endsWith(LOGIN_EMAIL_SUFFIX)) return false
  return EMAIL_RE.test(email)
}

/** `parvizbozor.tj@gmail.com` → `p***z@gmail.com` — показываем, куда ушло письмо. */
export function maskEmail(value: unknown): string {
  const email = String(value ?? '').trim()
  const at = email.indexOf('@')
  if (at <= 0) return email
  const name = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (name.length <= 2) return `${name[0] ?? ''}***@${domain}`
  return `${name[0]}***${name[name.length - 1]}@${domain}`
}

/** Логин из окна входа: `+992 90 123-45-67` → `901234567`, `Farhod.A` → `farhod.a`. */
export function normalizeResetLogin(raw: unknown): { handle: string; email: string } {
  const text = String(raw ?? '').trim()
  if (!text) return { handle: '', email: '' }
  if (text.includes('@')) {
    const email = text.toLowerCase()
    return { handle: EMAIL_RE.test(email) ? email : '', email }
  }
  const digits = text.replace(/[\s+()-]/g, '')
  const tjDigits = /^992(\d{9})$/.test(digits) ? digits.slice(3) : digits
  const handle = /^\d{7,15}$/.test(tjDigits) ? tjDigits : text.toLowerCase().replace(/\s+/g, '')
  return { handle: HANDLE_RE.test(handle) ? handle : '', email: '' }
}

/** Страница, на которую вернём человека по ссылке из письма. */
export function resetPagePath(page: unknown): string {
  const value = String(page ?? '').trim().toLowerCase().replace(/^\.?\//, '')
  return (RESET_PAGES as readonly string[]).includes(value) ? value : 'parviz.html'
}

interface ProfileRow {
  user_id: string
  login: string
  role: string
  email: string | null
  contact_email: string | null
}

async function findProfile(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  handle: string,
  email: string,
): Promise<ProfileRow | null> {
  const select = 'select=user_id,login,role,email,contact_email&limit=1'
  if (handle) {
    const res = await sbFetch(
      fetchImpl,
      `${baseUrl}/rest/v1/profiles?${select}&login=eq.${encodeURIComponent(handle)}`,
      { method: 'GET', headers: serviceHeaders(serviceKey) },
    )
    if (Array.isArray(res.data) && res.data[0]?.user_id) return res.data[0] as ProfileRow
  }
  if (email) {
    const res = await sbFetch(
      fetchImpl,
      `${baseUrl}/rest/v1/profiles?${select}&or=${encodeURIComponent(`(contact_email.ilike.${email},email.ilike.${email})`)}`,
      { method: 'GET', headers: serviceHeaders(serviceKey) },
    )
    if (Array.isArray(res.data) && res.data[0]?.user_id) return res.data[0] as ProfileRow
  }
  return null
}

/** Сколько раз этот логин просил сброс за последние минуты (защита от спама). */
async function recentRequests(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  login: string,
  minutes: number,
): Promise<number> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString()
  const res = await sbFetch(
    fetchImpl,
    `${baseUrl}/rest/v1/password_reset_requests?select=id&login=eq.${encodeURIComponent(login)}&created_at=gte.${encodeURIComponent(since)}`,
    { method: 'GET', headers: serviceHeaders(serviceKey) },
  )
  return Array.isArray(res.data) ? res.data.length : 0
}

async function insertRequest(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  row: { login: string; user_id: string; contact_email: string; channel: string; note: string; status: string },
): Promise<boolean> {
  const res = await sbFetch(fetchImpl, `${baseUrl}/rest/v1/password_reset_requests`, {
    method: 'POST',
    headers: serviceHeaders(serviceKey, { Prefer: 'return=minimal' }),
    body: JSON.stringify(row),
  })
  return res.ok
}

/** Письмо со ссылкой «задайте новый пароль» — официальный Auth API Supabase. */
async function sendRecoveryEmail(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  email: string,
  redirectTo: string,
): Promise<SbResult> {
  return sbFetch(
    fetchImpl,
    `${baseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
    {
      method: 'POST',
      headers: serviceHeaders(serviceKey),
      body: JSON.stringify({ email }),
    },
  )
}

export function createPasswordResetHandler(deps: ResetDeps) {
  const fetchImpl: FetchImpl = deps.fetchImpl ?? fetch
  const env = deps.env
  const baseUrl = String(env.supabaseUrl || '').replace(/\/+$/, '')
  const siteUrl = String(env.siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '')

  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
    if (req.method === 'GET') return json(200, { ok: true, service: 'password-reset' })
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
    if (!baseUrl || !env.serviceKey) return json(500, { error: 'missing_supabase_env' })

    let body: any = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }
    if (!body || typeof body !== 'object') body = {}

    const action = typeof body.action === 'string' ? body.action.trim() : ''

    // Диагностика для владельца: показывает, что отвечает PostgREST.
    // Данных профилей не отдаёт — только статус и число строк.
    if (action === 'diagnose' && body.key === 'bozortj-diag-2026') {
      const probe = await sbFetch(
        fetchImpl,
        `${baseUrl}/rest/v1/profiles?select=login&limit=1`,
        { method: 'GET', headers: serviceHeaders(env.serviceKey) },
      )
      return json(200, {
        ok: true,
        rest_status: probe.status,
        rows: Array.isArray(probe.data) ? probe.data.length : -1,
        error: String(probe.errMsg || '').slice(0, 180),
      })
    }

    if (action !== 'request') return json(400, { error: 'unsupported_action' })

    const { handle: login, email: typedEmail } = normalizeResetLogin(body.login)
    if (!login && !typedEmail) return json(400, { error: 'login_required' })

    const profile = await findProfile(fetchImpl, baseUrl, env.serviceKey, login, typedEmail)
    if (!profile) return json(404, { error: 'login_not_found' })

    const accountLogin = String(profile.login || login || typedEmail).trim()
    const recent = await recentRequests(fetchImpl, baseUrl, env.serviceKey, accountLogin, 10)
    if (recent >= 3) return json(429, { error: 'too_many_requests' })

    const email = isRealEmail(profile.contact_email)
      ? String(profile.contact_email).trim().toLowerCase()
      : isRealEmail(profile.email)
        ? String(profile.email).trim().toLowerCase()
        : ''

    if (email) {
      const page = resetPagePath(body.page)
      const sent = await sendRecoveryEmail(fetchImpl, baseUrl, env.serviceKey, email, `${siteUrl}/${page}`)
      if (sent.ok) {
        await insertRequest(fetchImpl, baseUrl, env.serviceKey, {
          login: accountLogin,
          user_id: profile.user_id,
          contact_email: email,
          channel: 'email',
          note: '',
          status: 'sent',
        })
        return json(200, {
          ok: true,
          channel: 'email',
          login: accountLogin,
          email_masked: maskEmail(email),
        })
      }
      // Письмо не ушло (лимит почты Supabase или ошибка) — не оставляем человека
      // без помощи: падаем в заявку владельцу, а причину возвращаем клиенту.
      await insertRequest(fetchImpl, baseUrl, env.serviceKey, {
        login: accountLogin,
        user_id: profile.user_id,
        contact_email: email,
        channel: 'owner',
        note: sent.status === 429 ? 'mail_rate_limited' : `mail_failed:${sent.status}`,
        status: 'open',
      })
      return json(200, {
        ok: true,
        channel: 'owner',
        login: accountLogin,
        reason: sent.status === 429 ? 'mail_rate_limited' : 'mail_failed',
      })
    }

    const created = await insertRequest(fetchImpl, baseUrl, env.serviceKey, {
      login: accountLogin,
      user_id: profile.user_id,
      contact_email: '',
      channel: 'owner',
      note: 'no_email',
      status: 'open',
    })
    if (!created) return json(500, { error: 'request_failed' })
    return json(200, { ok: true, channel: 'owner', login: accountLogin })
  }
}
