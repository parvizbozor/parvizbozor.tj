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

async function listAllAuthUsers(fetchImpl: FetchImpl, baseUrl: string, serviceKey: string): Promise<any[]> {
  const all: any[] = []
  for (let page = 1; page <= 50; page += 1) {
    const res = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users?page=${page}&per_page=200`, {
      method: 'GET',
      headers: serviceHeaders(serviceKey),
    })
    if (!res.ok) break
    const batch = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.users) ? res.data.users : []
    for (const item of batch) {
      const user = item && typeof item === 'object' && item.user ? item.user : item
      if (user && typeof user === 'object') all.push(user)
    }
    if (batch.length < 200) break
  }
  return all
}

/** Список аккаунтов для панели: auth-пользователи + профили + названия магазинов. */
async function listAccounts(fetchImpl: FetchImpl, baseUrl: string, serviceKey: string) {
  const [authUsers, profilesRes, storesRes] = await Promise.all([
    listAllAuthUsers(fetchImpl, baseUrl, serviceKey),
    sbFetch(fetchImpl, `${baseUrl}/rest/v1/profiles?select=user_id,email,login,role,full_name,store_id,contact_email`, {
      method: 'GET',
      headers: serviceHeaders(serviceKey),
    }),
    sbFetch(fetchImpl, `${baseUrl}/rest/v1/stores?select=id,name`, {
      method: 'GET',
      headers: serviceHeaders(serviceKey),
    }),
  ])

  const profiles = Array.isArray(profilesRes.data) ? profilesRes.data : []
  const storeNames = new Map<number, string>()
  if (Array.isArray(storesRes.data)) {
    for (const store of storesRes.data) {
      if (store && Number.isFinite(Number(store.id))) storeNames.set(Number(store.id), String(store.name || ''))
    }
  }

  const byUserId = new Map<string, any>()
  const byEmail = new Map<string, any>()
  for (const profile of profiles) {
    if (!profile || typeof profile !== 'object') continue
    if (typeof profile.user_id === 'string' && profile.user_id) byUserId.set(profile.user_id, profile)
    if (typeof profile.email === 'string' && profile.email) byEmail.set(profile.email.toLowerCase(), profile)
  }

  const users = authUsers.map((user: any) => {
    const id = typeof user?.id === 'string' ? user.id : ''
    const email = typeof user?.email === 'string' ? user.email : ''
    const profile = byUserId.get(id) || byEmail.get(email.toLowerCase()) || null
    const login = (profile && typeof profile.login === 'string' && profile.login)
      || (email.endsWith(LOGIN_EMAIL_SUFFIX) ? email.slice(0, -LOGIN_EMAIL_SUFFIX.length) : email)
    const storeId = profile && Number.isFinite(Number(profile.store_id)) ? Number(profile.store_id) : null
    return {
      id,
      email,
      login,
      full_name: (profile && typeof profile.full_name === 'string' ? profile.full_name : '')
        || (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : ''),
      role: profile && typeof profile.role === 'string' ? profile.role : 'pending',
      store_id: storeId,
      store_name: storeId ? storeNames.get(storeId) || '' : '',
      contact_email: profile && typeof profile.contact_email === 'string' ? profile.contact_email : '',
      created_at: typeof user?.created_at === 'string' ? user.created_at : '',
      last_sign_in_at: typeof user?.last_sign_in_at === 'string' ? user.last_sign_in_at : null,
      email_confirmed: Boolean(user?.email_confirmed_at),
    }
  })

  users.sort((a: any, b: any) => {
    if (a.role === 'super_admin' && b.role !== 'super_admin') return -1
    if (b.role === 'super_admin' && a.role !== 'super_admin') return 1
    return String(a.login).localeCompare(String(b.login))
  })
  return users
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
      const rawUserId = typeof body.user_id === 'string' ? body.user_id.trim() : ''
      const targetEmail = /^[0-9a-f-]{36}$/i.test(rawUserId)
        ? ''
        : await resolveTargetEmail(fetchImpl, baseUrl, env.serviceKey, login, emailRaw)
      if (!targetEmail && !rawUserId) return json(400, { error: 'login_required' })

      const custom = typeof body.password === 'string' ? body.password.trim() : ''
      if (custom && custom.length < 6) return json(400, { error: 'password_too_short' })
      const password = custom || readablePassword()

      const found = /^[0-9a-f-]{36}$/i.test(rawUserId)
        ? rawUserId
        : await findUserIdByEmail(fetchImpl, baseUrl, env.serviceKey, targetEmail)
      if (!found) return json(404, { error: 'login_not_found' })

      const updated = await sbFetch(fetchImpl, `${baseUrl}/auth/v1/admin/users/${encodeURIComponent(found)}`, {
        method: 'PUT',
        headers: serviceHeaders(env.serviceKey),
        body: JSON.stringify({ password, email_confirm: true }),
      })
      if (!updated.ok) return json(400, { error: updated.errMsg || 'reset_password_failed' })

      // Выдали новый пароль — заявка «сбросьте мне пароль» больше не нужна.
      await resolveResetRequests(fetchImpl, baseUrl, env.serviceKey, found)

      return json(200, {
        ok: true,
        user_id: found,
        email: targetEmail,
        login: targetEmail.endsWith(LOGIN_EMAIL_SUFFIX) ? targetEmail.slice(0, -LOGIN_EMAIL_SUFFIX.length) : targetEmail,
        temporary_password: password,
      })
    }

    // 3. Диагностика: есть ли вообще такой аккаунт (без смены пароля).
    // Список аккаунтов — как «Пользователи» в SmartMaktab.
    if (action === 'list_users') {
      const users = await listAccounts(fetchImpl, baseUrl, env.serviceKey)
      return json(200, { ok: true, users })
    }

    if (action === 'find_user') {
      const login = typeof body.login === 'string' ? body.login.trim() : ''
      const emailRaw = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const targetEmail = await resolveTargetEmail(fetchImpl, baseUrl, env.serviceKey, login, emailRaw)
      if (!targetEmail) return json(400, { error: 'login_required' })
      const id = await findUserIdByEmail(fetchImpl, baseUrl, env.serviceKey, targetEmail)
      return json(200, { ok: true, exists: !!id, user_id: id || null, email: targetEmail })
    }

    // 4. Заявки «Забыли пароль?» из окна входа (у кого нет настоящей почты).
    if (action === 'pending_requests') {
      const res = await sbFetch(
        fetchImpl,
        `${baseUrl}/rest/v1/password_reset_requests?select=id,login,user_id,contact_email,channel,note,status,created_at&status=eq.open&order=created_at.desc&limit=50`,
        { method: 'GET', headers: serviceHeaders(env.serviceKey) },
      )
      const requests = Array.isArray(res.data) ? res.data : []
      return json(200, { ok: true, requests })
    }

    // 5. Привязать настоящую почту к аккаунту — после этого «Забыли пароль?»
    // в окне входа будет присылать ссылку, а не заявку владельцу.
    // Меняем ТОЛЬКО profiles.contact_email: email в Auth трогать нельзя,
    // к нему привязан вход по логину (<логин>@bozortj.local).
    if (action === 'set_contact_email') {
      const email = typeof body.contact_email === 'string' ? body.contact_email.trim().toLowerCase() : ''
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { error: 'invalid_email' })

      const login = typeof body.login === 'string' ? body.login.trim() : ''
      const rawUserId = typeof body.user_id === 'string' ? body.user_id.trim() : ''
      const targetEmail = /^[0-9a-f-]{36}$/i.test(rawUserId)
        ? ''
        : await resolveTargetEmail(fetchImpl, baseUrl, env.serviceKey, login, '')
      const userId = /^[0-9a-f-]{36}$/i.test(rawUserId)
        ? rawUserId
        : await findUserIdByEmail(fetchImpl, baseUrl, env.serviceKey, targetEmail)
      if (!userId) return json(404, { error: 'login_not_found' })

      const patched = await sbFetch(
        fetchImpl,
        `${baseUrl}/rest/v1/profiles?user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: 'PATCH',
          headers: serviceHeaders(env.serviceKey, { Prefer: 'return=representation' }),
          body: JSON.stringify({ contact_email: email || null }),
        },
      )
      if (!patched.ok) return json(400, { error: patched.errMsg || 'contact_email_failed' })
      return json(200, { ok: true, user_id: userId, contact_email: email })
    }

    return json(400, { error: 'unsupported_action' })
  }
}

/** Закрывает открытые заявки на сброс: пароль уже выдан. */
async function resolveResetRequests(
  fetchImpl: FetchImpl,
  baseUrl: string,
  serviceKey: string,
  userId: string,
): Promise<void> {
  if (!userId) return
  await sbFetch(
    fetchImpl,
    `${baseUrl}/rest/v1/password_reset_requests?status=eq.open&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: serviceHeaders(serviceKey, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ status: 'resolved', resolved_at: new Date().toISOString() }),
    },
  )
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
