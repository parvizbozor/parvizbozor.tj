// BozorTJ · Edge Function «register-user» — регистрация по логину.
//
// Схема взята из рабочего проекта SmartMaktab (smartmaktabtj/smartmaktab,
// supabase/functions/register-user) и адаптирована под BozorTJ:
//
//   1. Edge Function с ключом service_role создаёт аккаунт через официальный
//      Supabase Auth Admin API (POST /auth/v1/admin/users, email_confirm: true).
//      Так GoTrue сам делает bcrypt-хеш и все служебные строки (auth.identities
//      и т.д.) — вход потом работает штатно.
//   2. RPC public.service_register_account(...) (SECURITY DEFINER, доступна
//      только service_role) записывает профиль, а продавцу создаёт магазин
//      с пробным доступом.
//   3. Функция сразу логинит пользователя (POST /auth/v1/token?grant_type=password)
//      и возвращает готовую сессию, чтобы клиенту не пришлось входить дважды.
//
// Почему НЕ через `insert into auth.users` (как было в 004_login_auth.sql):
// прямая вставка в auth.users не создаёт auth.identities, не заполняет
// instance_id/aud/role/raw_app_meta_data и ломает signInWithPassword —
// именно поэтому регистрация в BozorTJ «не работала».
//
// Файл специально разделён на core.ts (вся логика, без Deno API — проверяется
// обычным Node в scripts/test-registration.mjs) и index.ts (тонкая обёртка
// Deno.serve). Логика не импортирует ничего из src/ — Edge Function
// разворачивается одним файлом.

export const LOGIN_EMAIL_DOMAIN = 'bozortj.local'
export const LOGIN_EMAIL_SUFFIX = `@${LOGIN_EMAIL_DOMAIN}`

export interface RegisterEnv {
  supabaseUrl: string
  /** Публичный ключ (sb_publishable_... / anon). Для логина после регистрации. */
  publicKey: string
  /** Секретный ключ service_role. Только на сервере, в Edge Function Secrets. */
  serviceKey: string
}

type FetchImpl = (url: string, init?: any) => Promise<any>

export interface RegisterDeps {
  env: RegisterEnv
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
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const VALID_ROLES = new Set(['buyer', 'seller'])

export function normalizeLogin(raw: unknown): { valid: boolean; error: string; handle: string; email: string; display: string } {
  const text = String(raw ?? '').trim()
  if (!text) return { valid: false, error: 'empty', handle: '', email: '', display: '' }

  if (text.includes('@')) {
    const email = text.toLowerCase()
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    return { valid: ok, error: ok ? '' : 'invalid_email', handle: email, email, display: email }
  }

  const digits = text.replace(/[\s+()-]/g, '')
  const tjDigits = /^992(\d{9})$/.test(digits) ? digits.slice(3) : digits
  const handle = /^\d{7,15}$/.test(tjDigits) ? tjDigits : text.toLowerCase().replace(/\s+/g, '')
  if (!/^[a-z0-9._-]{3,60}$/.test(handle)) {
    return { valid: false, error: 'invalid_login', handle, email: '', display: text }
  }
  return { valid: true, error: '', handle, email: `${handle}${LOGIN_EMAIL_SUFFIX}`, display: text }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function serviceHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', ...extra }
  // Новые ключи Supabase (sb_secret_/sb_publishable_) нельзя ставить в Bearer.
  if (key && !key.startsWith('sb_secret_') && !key.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${key}`
  }
  return headers
}

function pickError(data: any): string {
  if (!data || typeof data !== 'object') return ''
  return String(data.message || data.msg || data.error_description || data.error || data.error_code || '')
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

export function createRegisterHandler(deps: RegisterDeps) {
  const fetchImpl: FetchImpl = deps.fetchImpl ?? fetch
  const env = deps.env
  const baseUrl = String(env.supabaseUrl || '').replace(/\/+$/, '')

  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })

    if (!baseUrl || !env.serviceKey) {
      return json(500, { error: 'missing_supabase_env' })
    }

    // GET — проверка, что функция развёрнута и жива.
    if (req.method === 'GET') {
      return json(200, { ok: true, service: 'register-user', domain: LOGIN_EMAIL_DOMAIN })
    }
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })

    let body: any = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }
    if (!body || typeof body !== 'object') body = {}

    const action = typeof body.action === 'string' ? body.action.trim() : 'register'

    // ---------- Проверка «логин свободен?» ----------
    if (action === 'check_login') {
      const parsed = normalizeLogin(body.login)
      if (!parsed.valid) return json(400, { error: parsed.error })
      const rpc = await sbFetch(fetchImpl, `${baseUrl}/rest/v1/rpc/check_login_exists`, {
        method: 'POST',
        headers: serviceHeaders(env.serviceKey),
        body: JSON.stringify({ p_login: parsed.handle }),
      })
      if (!rpc.ok) return json(400, { error: rpc.errMsg || 'check_login_failed' })
      return json(200, { ok: true, exists: !!rpc.data?.exists, login: parsed.handle })
    }

    if (action !== 'register') return json(400, { error: 'unsupported_action' })

    // ---------- Регистрация ----------
    const parsed = normalizeLogin(body.login)
    if (!parsed.valid) return json(400, { error: parsed.error || 'invalid_login' })

    const password = typeof body.password === 'string' ? body.password : ''
    if (password.length < 6) return json(400, { error: 'password_too_short' })
    if (password.length > 128) return json(400, { error: 'password_too_long' })

    const role = typeof body.role === 'string' ? body.role.trim().toLowerCase() : 'buyer'
    if (!VALID_ROLES.has(role)) return json(400, { error: 'bad_role' })

    const fullName = typeof body.full_name === 'string' ? body.full_name.trim().slice(0, 120) : ''
    if (fullName.length < 2) return json(400, { error: 'full_name_required' })

    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 32) : ''
    const storeName = typeof body.store_name === 'string' ? body.store_name.trim().slice(0, 120) : ''
    const city = typeof body.city === 'string' && body.city.trim() ? body.city.trim().slice(0, 60) : 'Душанбе'
    if (role === 'seller' && storeName.length < 2) return json(400, { error: 'store_name_required' })

    // 1. Аккаунт в Supabase Auth — официальным Admin API (как в SmartMaktab).
    const created = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers: serviceHeaders(env.serviceKey),
      body: JSON.stringify({
        email: parsed.email,
        password,
        email_confirm: true,
        user_metadata: {
          login_name: parsed.display,
          login: parsed.handle,
          full_name: fullName,
          phone,
          role,
        },
      }),
    })

    const createdUser = created.data && typeof created.data === 'object' && created.data.user ? created.data.user : created.data
    const userId = createdUser && typeof createdUser.id === 'string' ? createdUser.id : ''

    if (!created.ok || !userId) {
      const message = created.errMsg || ''
      const duplicate = created.status === 422 || created.status === 409 || /already|exists|registered/i.test(message)
      return json(duplicate ? 409 : 400, {
        error: duplicate ? 'login_already_exists' : message || 'create_user_failed',
      })
    }

    // 2. Профиль (+ магазин для продавца) — одна SECURITY DEFINER RPC под service_role.
    const registered = await sbFetch(fetchImpl, `${baseUrl}/rest/v1/rpc/service_register_account`, {
      method: 'POST',
      headers: serviceHeaders(env.serviceKey),
      body: JSON.stringify({
        p_user_id: userId,
        p_login: parsed.handle,
        p_role: role,
        p_full_name: fullName,
        p_phone: phone,
        p_store_name: role === 'seller' ? storeName : '',
        p_city: city,
      }),
    })

    if (!registered.ok || !registered.data || registered.data.ok === false) {
      // Откат: не оставляем «полу-аккаунт» без профиля.
      await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(env.serviceKey),
      }).catch(() => null)
      const reason = registered.errMsg || (registered.data && registered.data.error) || 'register_account_failed'
      return json(500, { error: String(reason) })
    }

    const profile = registered.data as any
    const payload = {
      ok: true,
      user_id: userId,
      login: parsed.handle,
      login_display: parsed.display,
      email: parsed.email,
      role,
      store_id: profile.store_id ?? null,
      store_name: profile.store_name ?? null,
    }

    // 3. Сразу выдаём сессию (как SmartMaktab). Если не удалось — клиент
    //    войдёт обычным signInWithPassword, аккаунт уже рабочий.
    const signKey = env.publicKey || env.serviceKey
    const signed = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: serviceHeaders(signKey),
      body: JSON.stringify({ email: parsed.email, password }),
    })

    if (!signed.ok || !signed.data || !signed.data.access_token) {
      return json(201, { ...payload, session: null })
    }

    return json(200, { ...payload, session: signed.data, user: signed.data.user ?? null })
  }
}
