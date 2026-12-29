// BozorTJ · Edge Function «branch-user» — продавец создаёт филиал.
//
// Филиал — это отдельный магазин (stores.parent_id = головной) со своим
// логином и паролем. Создать аккаунт может только сервер (сервисный ключ),
// поэтому:
//   1. проверяем токен вызывающего (/auth/v1/user);
//   2. смотрим его профиль: он должен быть продавцом своего магазина
//      (или Парвизом-суперадмином);
//   3. создаём аккаунт филиала через официальный Admin API
//      (POST /auth/v1/admin/users) — GoTrue сам сделает bcrypt и identities;
//   4. RPC service_create_branch() создаёт магазин-филиал и профиль.
//      Если RPC упал — созданный аккаунт удаляем, чтобы не осталось «сироты».
//
// Запрос:
//   POST /functions/v1/branch-user
//   Authorization: Bearer <access_token продавца>
//   { name, login, password, phone?, city?, address?, region?, district?,
//     settlement?, lat?, lon?, parent_store_id? }
// Ответ: { ok: true, store_id, head_store_id, login, email }
// Ошибки: not_authenticated · no_store · forbidden · invalid_login ·
//         login_taken · password_too_short · store_name_required · auth_failed ·
//         branch_failed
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

const asText = (value: unknown) => String(value ?? '').trim()
const asNum = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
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

  // 1. Кто вызывает?
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: publicKey, Authorization: auth },
  })
  if (!userRes.ok) return json({ ok: false, error: 'not_authenticated' }, 401)
  const user = await userRes.json().catch(() => null)
  const userId: string = user?.id ?? ''
  if (!userId) return json({ ok: false, error: 'not_authenticated' }, 401)

  const adminHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  }

  // 2. Его профиль и магазин.
  let profile: { role?: string; store_id?: number | null } | null = null
  try {
    const res = await fetch(
      `${supabaseUrl}/rest/v1/profiles?user_id=eq.${userId}&select=role,store_id`,
      { headers: adminHeaders },
    )
    const rows = res.ok ? await res.json() : []
    profile = Array.isArray(rows) ? rows[0] ?? null : null
  } catch {
    profile = null
  }
  if (!profile) return json({ ok: false, error: 'not_authenticated' }, 401)

  let body: Record<string, unknown> = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }

  // 3. К какому головному магазину цепляем филиал.
  const isSuper = profile.role === 'super_admin'
  let headId = isSuper ? asNum(body.parent_store_id) : asNum(profile.store_id)
  if (!headId) return json({ ok: false, error: isSuper ? 'parent_store_required' : 'no_store' }, 400)

  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/stores?id=eq.${headId}&select=id,parent_id,owner_user_id`, {
      headers: adminHeaders,
    })
    const rows = res.ok ? await res.json() : []
    const store = Array.isArray(rows) ? rows[0] : null
    if (!store) return json({ ok: false, error: 'store_not_found' }, 404)
    // Если это филиал — работаем с его головным магазином.
    headId = Number(store.parent_id ?? store.id)
    if (!isSuper && Number(store.owner_user_id ?? 0) !== 0 && store.owner_user_id !== userId) {
      // владелец не совпал — но профиль уже привязан к этому магазину,
      // поэтому пускаем только если это его собственный магазин/филиал
      if (Number(profile.store_id) !== Number(store.id) && Number(profile.store_id) !== Number(store.parent_id ?? store.id)) {
        return json({ ok: false, error: 'forbidden' }, 403)
      }
    }
  } catch {
    return json({ ok: false, error: 'store_not_found' }, 404)
  }

  // 4. Проверяем данные филиала.
  const name = asText(body.name)
  const password = String(body.password ?? '')
  const parsed = normalizeLogin(body.login)
  if (name.length < 2) return json({ ok: false, error: 'store_name_required' }, 400)
  if (!parsed.valid) return json({ ok: false, error: 'invalid_login' }, 400)
  if (password.length < 6) return json({ ok: false, error: 'password_too_short' }, 400)

  const phone = asText(body.phone)
  const city = asText(body.city)
  const address = asText(body.address)
  const region = asText(body.region)
  const district = asText(body.district)
  const settlement = asText(body.settlement)

  // 5. Аккаунт филиала в Auth.
  const createdRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      email: parsed.email,
      password,
      email_confirm: true,
      user_metadata: { login: parsed.handle, full_name: name, role: 'seller', branch: true },
    }),
  })
  if (!createdRes.ok) {
    const text = await createdRes.text().catch(() => '')
    const taken = /already|exists|duplicate/i.test(text)
    return json({ ok: false, error: taken ? 'login_taken' : 'auth_failed', detail: text.slice(0, 300) }, taken ? 409 : 500)
  }
  const created = await createdRes.json().catch(() => null)
  const newUserId: string = created?.id ?? created?.user?.id ?? ''
  if (!newUserId) return json({ ok: false, error: 'auth_failed' }, 500)

  // 6. Магазин-филиал + профиль.
  const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/service_create_branch`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      p_user_id: newUserId,
      p_head_store_id: headId,
      p_login: parsed.handle,
      p_name: name,
      p_phone: phone,
      p_city: city,
      p_address: address,
      p_region: region,
      p_district: district,
      p_settlement: settlement,
      p_lat: asNum(body.lat),
      p_lon: asNum(body.lon),
    }),
  })
  const branch = rpcRes.ok ? await rpcRes.json().catch(() => null) : null
  if (!branch || branch.ok !== true) {
    // откат: удаляем аккаунт, чтобы не остался продавец без магазина
    await fetch(`${supabaseUrl}/auth/v1/admin/users/${newUserId}`, { method: 'DELETE', headers: adminHeaders }).catch(() => null)
    const detail = rpcRes.ok ? JSON.stringify(branch).slice(0, 300) : (await rpcRes.text().catch(() => '')).slice(0, 300)
    return json({ ok: false, error: 'branch_failed', detail }, 500)
  }

  return json({
    ok: true,
    store_id: branch.store_id,
    head_store_id: branch.head_store_id,
    login: parsed.handle,
    email: parsed.email,
  })
})
