// BozorTJ · Edge Function «admin-users» — управление аккаунтами от имени Парвиза.
// Схема как в SmartMaktab (supabase/functions/admin-users): функция принимает
// JWT вошедшего пользователя, проверяет через RPC get_my_profile, что это
// super_admin, и только тогда работает с Admin API сервисным ключом.
//
// Зачем: старый SQL-RPC admin_reset_login_password был доступен АНОНИМУ —
// любой человек в интернете мог сменить пароль любому логину. Теперь сброс
// пароля идёт только через эту функцию и только для Парвиза.
//
// Файл разделён: core.ts — логика (тестируется в Node), index.ts — Deno.serve.

export interface AdminEnv {
  supabaseUrl: string
  publicKey: string
  serviceKey: string
}

type FetchImpl = (url: string, init?: any) => Promise<any>

export interface AdminDeps {
  env: AdminEnv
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

const LOGIN_EMAIL_SUFFIX = '@bozortj.local'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function serviceHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', ...extra }
  if (key && !key.startsWith('sb_secret_') && !key.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${key}`
  }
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

/** Логин → синтетический email (та же логика, что в src/lib/login.ts). */
export function loginEmail(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (text.includes('@')) return text.toLowerCase()
  const digits = text.replace(/[\s+()-]/g, '')
  const tjDigits = /^992(\d{9})$/.test(digits) ? digits.slice(3) : digits
  const handle = /^\d{7,15}$/.test(tjDigits) ? tjDigits : text.toLowerCase().replace(/\s+/g, '')
  return `${handle}${LOGIN_EMAIL_SUFFIX}`
}

function readablePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length])
  return `BZ-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`
}

/**
 * Email для сброса пароля. Логин ищем сначала в profiles (там лежит настоящий
 * email: у магазинов `<логин>@bozortj.local`, у Парвиза — реальная почта),
 * и только потом пробуем шаблон — как `reset_password` в SmartMaktab,
 * который принимает user_id или email.
 */
async function resolveTargetEmail(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  login: string,
  emailRaw: string,
): Promise<string> {
  if (emailRaw) return emailRaw
  const handle = login.toLowerCase().trim()
  if (!handle) return ''
  const res = await sbFetch(
    fetchImpl,
    `${baseUrl}/rest/v1/profiles?login=eq.${encodeURIComponent(handle)}&select=email&limit=1`,
    { method: 'GET', headers: serviceHeaders(serviceKey) },
  )
  const fromProfile = Array.isArray(res.data) && res.data[0] && typeof res.data[0].email === 'string'
    ? String(res.data[0].email).toLowerCase()
    : ''
  if (fromProfile) return fromProfile
  return loginEmail(login)
}

export function createAdminUsersHandler(deps: AdminDeps) {
  const fetchImpl: FetchImpl = deps.fetchImpl ?? fetch
  const env = deps.env
  const baseUrl = String(env.supabaseUrl || '').replace(/\/+$/, '')

  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
    if (req.method === 'GET') return json(200, { ok: true, service: 'admin-users' })
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
    if (!baseUrl || !env.serviceKey) return json(500, { error: 'missing_supabase_env' })

    // 1. Кто вызывает? Только владелец с действующим JWT и ролью super_admin.
    const authHeader = (req.headers.get('Authorization') || '').trim()
    if (!/^Bearer\s+\S+/i.test(authHeader)) return json(401, { error: 'unauthorized' })

    const me = await sbFetch(fetchImpl, `${baseUrl}/rest/v1/rpc/get_my_profile`, {
      method: 'POST',
      headers: {
        apikey: env.publicKey || env.serviceKey,
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: '{}',
    })
    const role = me.ok && me.data && me.data.profile ? String(me.data.profile.role || '') : ''
    if (!role) return json(401, { error: 'unauthorized' })
    if (role !== 'super_admin') return json(403, { error: 'super_admin_required' })

    let body: any = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }
    if (!body || typeof body !== 'object') body = {}
    const action = typeof body.action === 'string' ? body.action.trim() : ''

    // 2. Сброс пароля по логину (или email).
    if (action === 'reset_password') {
      const login = typeof body.login === 'string' ? body.login.trim() : ''
      const emailRaw = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const targetEmail = await resolveTargetEmail(fetchImpl, baseUrl, env.serviceKey, login, emailRaw)
      if (!targetEmail) return json(400, { error: 'login_required' })

      const custom = typeof body.password === 'string' ? body.password.trim() : ''
      if (custom && custom.length < 6) return json(400, { error: 'password_too_short' })
      const password = custom || readablePassword()

      const found = await findUserIdByEmail(fetchImpl, baseUrl, env.serviceKey, targetEmail)
      if (!found) return json(404, { error: 'login_not_found' })

      const updated = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users/${encodeURIComponent(found)}`, {
        method: 'PUT',
        headers: serviceHeaders(env.serviceKey),
        body: JSON.stringify({ password, email_confirm: true }),
      })
      if (!updated.ok) return json(400, { error: updated.errMsg || 'reset_password_failed' })

      return json(200, {
        ok: true,
        user_id: found,
        email: targetEmail,
        login: targetEmail.endsWith(LOGIN_EMAIL_SUFFIX) ? targetEmail.slice(0, -LOGIN_EMAIL_SUFFIX.length) : targetEmail,
        temporary_password: password,
      })
    }

    // 3. Диагностика: есть ли вообще такой аккаунт (без смены пароля).
    if (action === 'find_user') {
      const login = typeof body.login === 'string' ? body.login.trim() : ''
      const emailRaw = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const targetEmail = await resolveTargetEmail(fetchImpl, baseUrl, env.serviceKey, login, emailRaw)
      if (!targetEmail) return json(400, { error: 'login_required' })
      const id = await findUserIdByEmail(fetchImpl, baseUrl, env.serviceKey, targetEmail)
      return json(200, { ok: true, exists: !!id, user_id: id || null, email: targetEmail })
    }

    return json(400, { error: 'unsupported_action' })
  }
}

/** Ищет auth-пользователя по email через Admin API (постранично, как в SmartMaktab). */
async function findUserIdByEmail(fetchImpl: FetchImpl, baseUrl: string, serviceKey: string, email: string): Promise<string> {
  const target = email.toLowerCase()
  for (let page = 1; page <= 20; page += 1) {
    const res = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users?page=${page}&per_page=200`, {
      method: 'GET',
      headers: serviceHeaders(serviceKey),
    })
    if (!res.ok) return ''
    const batch = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.users) ? res.data.users : []
    for (const item of batch) {
      const user = item && typeof item === 'object' && item.user ? item.user : item
      if (user && typeof user.email === 'string' && user.email.toLowerCase() === target && typeof user.id === 'string') {
        return user.id
      }
    }
    if (batch.length < 200) break
  }
  return ''
}
