// BozorTJ · Edge Function «change-login» — покупатель/продавец меняет СВОЙ логин.
//
// Почему нужна функция: логин в BozorTJ — это синтетический email
// `<логин>@bozortj.local` в Supabase Auth. Поменять его из браузера нельзя
// (нужен сервисный ключ), а прямая запись в auth.users ломает auth.identities
// и вход перестаёт работать. Поэтому меняем через официальный Admin API
// (PUT /auth/v1/admin/users/{id}) — как это делает SmartMaktab, — а логин
// в public.profiles обновляем следом.
//
// Схема запроса:
//   POST /functions/v1/change-login
//   Authorization: Bearer <access_token пользователя>
//   { "login": "новый.логин" }
// Ответ: { ok: true, login, email } | { ok: false, error }
//
// Ошибки: not_authenticated · invalid_login · same_login · login_taken ·
//         admin_failed · profile_failed
//
// Функция без импортов — разворачивается одним файлом, JWT проверяем сами.

const LOGIN_DOMAIN = 'bozortj.local'
const HANDLE_RE = /^[a-z0-9._-]{3,60}$/

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Телефон → 9 цифр, «Farhod.A» → «farhod.a», email остаётся как есть. */
function normalizeLogin(raw: unknown): { valid: boolean; handle: string; email: string } {
  const text = String(raw ?? '').trim()
  if (!text.includes('@')) {
    const digits = text.replace(/[\s+()-]/g, '')
    const tj = /^992(\d{9})$/.test(digits) ? digits.slice(3) : digits
    const handle = /^\d{7,15}$/.test(tj) ? tj : text.toLowerCase().replace(/\s+/g, '')
    if (!HANDLE_RE.test(handle)) return { valid: false, handle, email: '' }
    return { valid: true, handle, email: `${handle}@${LOGIN_DOMAIN}` }
  }
  const email = text.toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { valid: false, handle: email, email: '' }
  return { valid: true, handle: email, email }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '')
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !publicKey || !serviceKey) return json({ ok: false, error: 'server_not_configured' }, 500)

  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.toLowerCase().startsWith('bearer ')) return json({ ok: false, error: 'not_authenticated' }, 401)

  // 1. Кто это? Проверяем токен штатным /auth/v1/user.
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: publicKey, Authorization: auth },
  })
  if (!userRes.ok) return json({ ok: false, error: 'not_authenticated' }, 401)
  const user = await userRes.json().catch(() => null)
  const userId: string = user?.id ?? ''
  const currentEmail: string = user?.email ?? ''
  if (!userId) return json({ ok: false, error: 'not_authenticated' }, 401)

  // 2. Проверяем новый логин.
  let body: Record<string, unknown> = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const parsed = normalizeLogin(body.login)
  if (!parsed.valid) return json({ ok: false, error: 'invalid_login' }, 400)
  if (parsed.email === currentEmail) return json({ ok: false, error: 'same_login' }, 400)

  const adminHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  }

  // 3. Занят ли логин другим человеком?
  try {
    const checkRes = await fetch(
      `${supabaseUrl}/rest/v1/profiles?select=user_id&login=ilike.${encodeURIComponent(parsed.handle)}`,
      { headers: adminHeaders },
    )
    const rows = checkRes.ok ? await checkRes.json() : []
    if (Array.isArray(rows) && rows.some((r: { user_id?: string }) => r?.user_id && r.user_id !== userId)) {
      return json({ ok: false, error: 'login_taken' }, 409)
    }
  } catch {
    /* проверка не удалась — решает уникальный индекс в базе */
  }

  // 4. Меняем email в Auth через Admin API (GoTrue сам обновит identities).
  const updRes = await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({ email: parsed.email, email_confirm: true }),
  })
  if (!updRes.ok) {
    const text = await updRes.text().catch(() => '')
    const taken = /already|exists|duplicate/i.test(text)
    return json({ ok: false, error: taken ? 'login_taken' : 'admin_failed', detail: text.slice(0, 300) }, taken ? 409 : 500)
  }

  // 5. Профиль: логин и email.
  const patchRes = await fetch(`${supabaseUrl}/rest/v1/profiles?user_id=eq.${userId}`, {
    method: 'PATCH',
    headers: { ...adminHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ login: parsed.handle, email: parsed.email, updated_at: new Date().toISOString() }),
  })
  if (!patchRes.ok) {
    const text = await patchRes.text().catch(() => '')
    return json({ ok: false, error: 'profile_failed', detail: text.slice(0, 300) }, 500)
  }

  return json({ ok: true, login: parsed.handle, email: parsed.email })
})
