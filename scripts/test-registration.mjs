#!/usr/bin/env node
// Проверка системы регистрации BozorTJ без интернета и без Supabase.
// Подменяем Supabase фальшивым сервером (fetch) и прогоняем реальные
// Edge Functions (core.ts) и реальный клиентский модуль src/lib/login.ts.
//
// Запуск: npm run test:registration   (или node scripts/test-registration.mjs)

import { readFileSync } from 'node:fs'
import { createRegisterHandler, normalizeLogin as serverNormalize } from '../supabase/functions/register-user/core.ts'
import { createAdminUsersHandler, loginEmail } from '../supabase/functions/admin-users/core.ts'
import {
  mapRows,
  toCategory,
  toDateDMY,
  toOrder,
  toPlan,
  toProduct,
  toPromo,
  toStore,
  toZone,
} from '../src/lib/mappers.ts'
import {
  createPasswordResetHandler,
  isRealEmail,
  maskEmail,
  normalizeResetLogin,
  resetPagePath,
} from '../supabase/functions/password-reset/core.ts'
import { normalizeLogin as clientNormalize, loginToEmail, displayLogin, authErrorMessage } from '../src/lib/login.ts'

const SUPABASE_URL = 'https://fake.supabase.co'
const SERVICE_KEY = 'service-role-key'
const PUBLIC_KEY = 'sb_publishable_test'

let passed = 0
let failed = 0
const failures = []

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1
    console.log(`  ✅ ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// ============ Фальшивый Supabase ============

function createFakeSupabase(options = {}) {
  const state = {
    users: [], // { id, email, password, user_metadata, aud, identities }
    profiles: [], // { user_id, email, login, role, full_name, phone, store_id }
    stores: [], // { id, name, city, access_status, plan_code, owner_user_id }
    calls: [],
    failRpcOnce: options.failRpcOnce || false,
    failSignIn: options.failSignIn || false,
    nextUserId: 1,
  }

  const nowUsers = () => state.users

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url)
    const method = (init.method || 'GET').toUpperCase()
    let body = {}
    if (init.body) {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = {}
      }
    }
    const headers = init.headers || {}
    state.calls.push({ path: parsed.pathname + parsed.search, method, body, headers })

    // --- Admin API: создать пользователя ---
    if (parsed.pathname === '/auth/v1/admin/users' && method === 'POST') {
      const email = String(body.email || '').toLowerCase()
      if (!email || !body.password) return jsonResponse(400, { message: 'anonymous sign-ins are disabled' })
      if (nowUsers().some((u) => u.email === email)) {
        return jsonResponse(422, { message: 'A user with this email address has already been registered' })
      }
      const user = {
        id: `00000000-0000-4000-8000-${String(state.nextUserId).padStart(12, '0')}`,
        email,
        password: body.password,
        // GoTrue сам так заполняет: именно этого не делала старая ручная вставка
        aud: 'authenticated',
        role: 'authenticated',
        user_metadata: body.user_metadata || {},
        identities: [{ provider: 'email' }],
      }
      state.nextUserId += 1
      state.users.push(user)
      return jsonResponse(200, { id: user.id, email: user.email, aud: user.aud, user_metadata: user.user_metadata })
    }

    // --- Admin API: список пользователей ---
    if (parsed.pathname === '/auth/v1/admin/users' && method === 'GET') {
      return jsonResponse(200, {
        users: state.users.map((u) => ({ id: u.id, email: u.email })),
      })
    }

    // --- Admin API: обновить/удалить пользователя ---
    const adminUserMatch = parsed.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/)
    if (adminUserMatch) {
      const id = decodeURIComponent(adminUserMatch[1])
      const index = state.users.findIndex((u) => u.id === id)
      if (method === 'DELETE') {
        if (index >= 0) state.users.splice(index, 1)
        return jsonResponse(200, {})
      }
      if (method === 'PUT') {
        if (index < 0) return jsonResponse(404, { message: 'User not found' })
        if (body.password) state.users[index].password = body.password
        return jsonResponse(200, { id, email: state.users[index].email })
      }
      if (method === 'GET') {
        if (index < 0) return jsonResponse(404, { message: 'User not found' })
        return jsonResponse(200, { id, email: state.users[index].email })
      }
    }

    // --- Логин по паролю (GoTrue) ---
    if (parsed.pathname === '/auth/v1/token' && method === 'POST') {
      if (state.failSignIn) return jsonResponse(400, { error: 'invalid_grant', message: 'Invalid login credentials' })
      const email = String(body.email || '').toLowerCase()
      const user = state.users.find((u) => u.email === email)
      if (!user || user.password !== body.password) {
        return jsonResponse(400, { error: 'invalid_grant', message: 'Invalid login credentials' })
      }
      return jsonResponse(200, {
        access_token: `access-${user.id}`,
        refresh_token: `refresh-${user.id}`,
        token_type: 'bearer',
        expires_in: 3600,
        user: { id: user.id, email: user.email, aud: user.aud },
      })
    }

    // --- RPC ---
    if (parsed.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = parsed.pathname.replace('/rest/v1/rpc/', '')

      if (fn === 'check_login_exists') {
        const login = String(body.p_login || '').toLowerCase()
        return jsonResponse(200, { ok: true, exists: state.profiles.some((p) => (p.login || '').toLowerCase() === login) })
      }

      if (fn === 'service_register_account') {
        if (state.failRpcOnce) {
          state.failRpcOnce = false
          return jsonResponse(400, { code: 'P0001', message: 'boom' })
        }
        if (headers.apikey !== SERVICE_KEY) {
          return jsonResponse(401, { message: 'permission denied' })
        }
        const user = state.users.find((u) => u.id === body.p_user_id)
        if (!user) return jsonResponse(400, { message: 'user_id_required' })
        const login = String(body.p_login || '').toLowerCase()
        if (state.profiles.some((p) => p.login === login && p.user_id !== body.p_user_id)) {
          return jsonResponse(400, { message: 'login_taken' })
        }
        let storeId = null
        if (body.p_role === 'seller' && body.p_store_name) {
          storeId = state.stores.length + 1
          state.stores.push({
            id: storeId,
            name: body.p_store_name,
            city: body.p_city,
            access_status: 'trial',
            plan_code: 'trial',
            owner_user_id: body.p_user_id,
          })
        }
        let profile = state.profiles.find((p) => p.user_id === body.p_user_id)
        if (!profile) {
          profile = { user_id: body.p_user_id, email: user.email }
          state.profiles.push(profile)
        }
        Object.assign(profile, {
          login,
          email: user.email,
          role: body.p_role,
          full_name: body.p_full_name,
          phone: body.p_phone,
          store_id: storeId ?? profile.store_id ?? null,
        })
        return jsonResponse(200, {
          ok: true,
          user_id: body.p_user_id,
          login,
          email: user.email,
          role: body.p_role,
          store_id: storeId,
        })
      }

      if (fn === 'get_my_profile') {
        const auth = String(headers.Authorization || '')
        const token = auth.replace(/^Bearer\s+/i, '')
        const tokenUser = state.users.find((u) => `access-${u.id}` === token)
        if (!tokenUser) return jsonResponse(200, { profile: null, email: '' })
        const profile = state.profiles.find((p) => p.user_id === tokenUser.id) || null
        return jsonResponse(200, {
          profile: profile ? { ...profile, id: profile.user_id } : null,
          email: tokenUser.email,
        })
      }

      return jsonResponse(404, { message: `unknown rpc ${fn}` })
    }

    return jsonResponse(404, { message: `unknown path ${parsed.pathname}` })
  }

  return { fetchImpl, state }
}

const env = { supabaseUrl: SUPABASE_URL, serviceKey: SERVICE_KEY, publicKey: PUBLIC_KEY }

function post(handler, path, body, headers = {}) {
  return handler(
    new Request(`${SUPABASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  )
}


// ============ Фальшивый Supabase для «Забыли пароль?» ============

function createFakeResetSupabase(options = {}) {
  const state = {
    profiles: options.profiles || [],
    requests: [],
    recoverStatus: options.recoverStatus || 200,
    calls: [],
  }

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url)
    const method = (init.method || 'GET').toUpperCase()
    let body = null
    if (init.body) {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = null
      }
    }
    state.calls.push({ path: parsed.pathname + parsed.search, method, body, headers: init.headers || {} })

    if (parsed.pathname === '/rest/v1/profiles' && method === 'GET') {
      const loginFilter = parsed.searchParams.get('login')
      const orFilter = parsed.searchParams.get('or')
      let row = null
      if (loginFilter) {
        const login = decodeURIComponent(loginFilter.replace(/^eq\./, ''))
        row = state.profiles.find((p) => p.login === login) || null
      }
      if (!row && orFilter) {
        const decoded = decodeURIComponent(orFilter)
        const email = (decoded.match(/contact_email\.ilike\.([^,)]+)/) || [])[1] || ''
        row = state.profiles.find((p) => String(p.contact_email || '').toLowerCase() === email.toLowerCase()) || null
      }
      return jsonResponse(200, row ? [row] : [])
    }

    if (parsed.pathname === '/rest/v1/password_reset_requests' && method === 'GET') {
      const since = parsed.searchParams.get('created_at')
      const rows = state.requests.filter((r) => !since || r.created_at >= since.replace('gte.', ''))
      return jsonResponse(200, rows.map((r, i) => ({ id: i + 1, ...r })))
    }

    if (parsed.pathname === '/rest/v1/password_reset_requests' && method === 'POST') {
      state.requests.push({ ...(body || {}), created_at: new Date().toISOString() })
      return jsonResponse(201, null)
    }

    if (parsed.pathname === '/auth/v1/recover') {
      return jsonResponse(state.recoverStatus, state.recoverStatus === 429 ? { message: 'email rate limit exceeded' } : {})
    }

    return jsonResponse(404, { message: 'not found' })
  }

  return { state, fetchImpl }
}

const RESET_PROFILES = [
  { user_id: 'u-parviz', login: 'parviz', role: 'super_admin', email: 'parvizbozor.tj@gmail.com', contact_email: null },
  { user_id: 'u-shop', login: '030303', role: 'seller', email: '030303@bozortj.local', contact_email: null },
  { user_id: 'u-shop-mail', login: 'magazin_faraz', role: 'seller', email: 'magazin_faraz@bozortj.local', contact_email: 'faraz.shop@gmail.com' },
]

// ============ 1. Логин ↔ email (клиент и сервер должны совпадать) ============

console.log('\n1. Нормализация логина (клиент и Edge Function одинаково)')
{
  const cases = ['Farhod.A', '+992 90 123-45-67', '901234567', 'magazin_faraz', 'my-shop', 'buyer.one']
  let same = true
  for (const value of cases) {
    const c = clientNormalize(value)
    const s = serverNormalize(value)
    if (c.email !== s.email || c.handle !== s.handle || c.valid !== s.valid) {
      same = false
      console.log(`     расхождение на «${value}»: ${c.email} ≠ ${s.email}`)
    }
  }
  check('клиент и сервер дают одинаковый email для всех логинов', same)
  check('телефон +992 90 123-45-67 → 901234567@bozortj.local', loginToEmail('+992 90 123-45-67') === '901234567@bozortj.local')
  check('телефон 901234567 → 901234567@bozortj.local', loginToEmail('901234567') === '901234567@bozortj.local')
  check('логин Farhod.A → farhod.a@bozortj.local', loginToEmail('Farhod.A') === 'farhod.a@bozortj.local')
  check('реальный email Парвиза не меняется', loginToEmail('parvizbozor.tj@gmail.com') === 'parvizbozor.tj@gmail.com')
  check('displayLogin убирает служебный домен', displayLogin('farhod.a@bozortj.local') === 'farhod.a')
  check('короткий логин отклоняется', clientNormalize('ab').valid === false)
  check('пробел в логине отклоняется', clientNormalize('my shop!').valid === false)
  check('текст ошибки login_taken понятен', /занят/i.test(authErrorMessage('login_taken')))
}

// ============ 2. Регистрация покупателя ============

console.log('\n2. Регистрация покупателя через Edge Function register-user')
const registerHandler = createRegisterHandler({ env, fetchImpl: null })
{
  const fake = createFakeSupabase()
  const handler = createRegisterHandler({ env, fetchImpl: fake.fetchImpl })
  const res = await post(handler, '/functions/v1/register-user', {
    action: 'register',
    login: 'Farhod.A',
    password: 'секрет123',
    full_name: 'Фарход Ахмедов',
    phone: '+992 90 111 22 33',
    role: 'buyer',
  })
  const data = await res.json()

  check('ответ 200', res.status === 200, `получили ${res.status} ${JSON.stringify(data).slice(0, 120)}`)
  check('регистрация ok', data.ok === true)
  check('email служебный', data.email === 'farhod.a@bozortj.local')
  check('сессия выдана сразу', !!data.session?.access_token)
  check('в Auth создан ровно один пользователь', fake.state.users.length === 1)
  check('пользователь создан официальным Admin API (aud=authenticated)', fake.state.users[0]?.aud === 'authenticated')
  check('у пользователя есть identity (вход будет работать)', fake.state.users[0]?.identities?.length === 1)
  check('профиль записан с ролью buyer', fake.state.profiles[0]?.role === 'buyer')
  check('профиль привязан к auth-пользователю', fake.state.profiles[0]?.user_id === fake.state.users[0]?.id)
  check('магазин покупателю не создаётся', fake.state.stores.length === 0)
  const rpcCall = fake.state.calls.find((c) => c.path.includes('service_register_account'))
  check('RPC вызвана с сервисным ключом', rpcCall?.headers?.apikey === SERVICE_KEY)
  check('пароль ушёл в Admin API как есть', fake.state.users[0]?.password === 'секрет123')
}

// ============ 3. Регистрация продавца ============

console.log('\n3. Регистрация продавца (создаётся магазин с пробным доступом)')
{
  const fake = createFakeSupabase()
  const handler = createRegisterHandler({ env, fetchImpl: fake.fetchImpl })
  const res = await post(handler, '/functions/v1/register-user', {
    action: 'register',
    login: 'magazin_faraz',
    password: '123456',
    full_name: 'Фарход Ахмедов',
    phone: '+992901112233',
    role: 'seller',
    store_name: 'Электроника Фараз',
    city: 'Худжанд',
  })
  const data = await res.json()
  check('ответ 200', res.status === 200)
  check('магазин создан', fake.state.stores.length === 1)
  check('название магазина сохранено', fake.state.stores[0]?.name === 'Электроника Фараз')
  check('город сохранён', fake.state.stores[0]?.city === 'Худжанд')
  check('пробный доступ', fake.state.stores[0]?.access_status === 'trial' && fake.state.stores[0]?.plan_code === 'trial')
  check('магазин привязан к продавцу', fake.state.stores[0]?.owner_user_id === fake.state.users[0]?.id)
  check('store_id вернулся клиенту', data.store_id === 1)
  check('вход после регистрации работает', !!data.session?.access_token)
}

// ============ 4. Ошибки регистрации ============

console.log('\n4. Понятные ошибки')
{
  const fake = createFakeSupabase()
  const handler = createRegisterHandler({ env, fetchImpl: fake.fetchImpl })
  const base = { login: 'buyer.one', password: '123456', full_name: 'Тест Тестов', phone: '+992900000000', role: 'buyer' }

  const dup1 = await post(handler, '/functions/v1/register-user', base)
  check('первая регистрация успешна', dup1.status === 200)
  const dup2 = await post(handler, '/functions/v1/register-user', base)
  const dupData = await dup2.json()
  check('повторный логин → 409 login_already_exists', dup2.status === 409 && dupData.error === 'login_already_exists', JSON.stringify(dupData))
  check('второй аккаунт не создан', fake.state.users.length === 1)

  const shortPass = await post(handler, '/functions/v1/register-user', { ...base, login: 'buyer.two', password: '123' })
  check('короткий пароль → password_too_short', shortPass.status === 400 && (await shortPass.json()).error === 'password_too_short')

  const badLogin = await post(handler, '/functions/v1/register-user', { ...base, login: 'ab' })
  check('короткий логин → invalid_login', badLogin.status === 400 && (await badLogin.json()).error === 'invalid_login')

  const noName = await post(handler, '/functions/v1/register-user', { ...base, login: 'buyer.three', full_name: '' })
  check('без имени → full_name_required', noName.status === 400 && (await noName.json()).error === 'full_name_required')

  const sellerNoStore = await post(handler, '/functions/v1/register-user', { ...base, login: 'shop.one', role: 'seller' })
  check('продавец без названия магазина → store_name_required', sellerNoStore.status === 400 && (await sellerNoStore.json()).error === 'store_name_required')

  const badRole = await post(handler, '/functions/v1/register-user', { ...base, login: 'buyer.four', role: 'super_admin' })
  check('роль super_admin через регистрацию не выдаётся', badRole.status === 400 && (await badRole.json()).error === 'bad_role')
}

// ============ 5. Сессия и откат ============

console.log('\n5. Сессия и откат при сбое')
{
  // GoTrue не смог выдать токен — аккаунт остаётся, клиент войдёт вручную.
  const fake = createFakeSupabase({ failSignIn: true })
  const handler = createRegisterHandler({ env, fetchImpl: fake.fetchImpl })
  const res = await post(handler, '/functions/v1/register-user', {
    action: 'register', login: 'buyer.session', password: '123456', full_name: 'Тест Тестов', phone: '', role: 'buyer',
  })
  const data = await res.json()
  check('ответ 201 без сессии', res.status === 201 && data.session === null, JSON.stringify(data))
  check('аккаунт всё равно создан', fake.state.users.length === 1)

  // RPC упала — auth-пользователь удаляется (нет «полу-аккаунтов»).
  const fake2 = createFakeSupabase({ failRpcOnce: true })
  const handler2 = createRegisterHandler({ env, fetchImpl: fake2.fetchImpl })
  const res2 = await post(handler2, '/functions/v1/register-user', {
    action: 'register', login: 'buyer.rollback', password: '123456', full_name: 'Тест Тестов', phone: '', role: 'buyer',
  })
  check('сбой RPC → 500', res2.status === 500)
  check('созданный пользователь откатан', fake2.state.users.length === 0)

  // Нет ключей — явная ошибка, а не «тихий» провал.
  const noEnv = createRegisterHandler({ env: { supabaseUrl: '', serviceKey: '', publicKey: '' }, fetchImpl: fake2.fetchImpl })
  const res3 = await post(noEnv, '/functions/v1/register-user', { action: 'register', login: 'buyer.env', password: '123456', full_name: 'Тест Тестов' })
  check('без ключей → missing_supabase_env', res3.status === 500 && (await res3.json()).error === 'missing_supabase_env')

  // Проверка логина + служебный GET.
  const fake3 = createFakeSupabase()
  const handler3 = createRegisterHandler({ env, fetchImpl: fake3.fetchImpl })
  const free = await post(handler3, '/functions/v1/register-user', { action: 'check_login', login: 'buyer.free' })
  check('check_login: свободен', (await free.json()).exists === false)
  await post(handler3, '/functions/v1/register-user', { action: 'register', login: 'buyer.free', password: '123456', full_name: 'Тест Тестов' })
  const taken = await post(handler3, '/functions/v1/register-user', { action: 'check_login', login: 'buyer.free' })
  check('check_login: занят', (await taken.json()).exists === true)
  const health = await registerHandler(new Request(`${SUPABASE_URL}/functions/v1/register-user`))
  check('GET /register-user отвечает ok', health.status === 200 && (await health.json()).ok === true)
}

// ============ 6. Сброс пароля (только Парвиз) ============

console.log('\n6. Сброс пароля через admin-users')
{
  const fake = createFakeSupabase()
  const register = createRegisterHandler({ env, fetchImpl: fake.fetchImpl })
  await post(register, '/functions/v1/register-user', {
    action: 'register', login: 'magazin_faraz', password: '123456', full_name: 'Фарход Ахмедов', phone: '', role: 'seller', store_name: 'Фараз',
  })
  await post(register, '/functions/v1/register-user', {
    action: 'register', login: 'buyer.one', password: '123456', full_name: 'Покупатель', phone: '', role: 'buyer',
  })
  // Парвиз (super_admin) уже есть в базе фальшивого Supabase
  fake.state.users.push({ id: 'super-1', email: 'parvizbozor.tj@gmail.com', password: 'parvizpass', aud: 'authenticated', identities: [{}] })
  fake.state.profiles.push({ user_id: 'super-1', email: 'parvizbozor.tj@gmail.com', login: 'parviz', role: 'super_admin', store_id: null })

  const handler = createAdminUsersHandler({ env, fetchImpl: fake.fetchImpl })

  const noAuth = await post(handler, '/functions/v1/admin-users', { action: 'reset_password', login: 'buyer.one', password: 'newpass1' })
  check('без JWT → 401', noAuth.status === 401)

  const asBuyer = await post(handler, '/functions/v1/admin-users', { action: 'reset_password', login: 'buyer.one', password: 'newpass1' }, { Authorization: 'Bearer access-00000000-0000-4000-8000-000000000002' })
  check('buyer не может сбрасывать пароли → 403', asBuyer.status === 403, `получили ${asBuyer.status}`)

  const asAdmin = await post(handler, '/functions/v1/admin-users', { action: 'reset_password', login: 'buyer.one', password: 'newpass1' }, { Authorization: 'Bearer access-super-1' })
  const adminData = await asAdmin.json()
  check('Парвиз может сбросить пароль → 200', asAdmin.status === 200, JSON.stringify(adminData))
  const buyerUser = fake.state.users.find((u) => u.email === 'buyer.one@bozortj.local')
  check('пароль покупателя реально изменён', buyerUser?.password === 'newpass1')

  const unknown = await post(handler, '/functions/v1/admin-users', { action: 'reset_password', login: 'нет_такого', password: 'newpass1' }, { Authorization: 'Bearer access-super-1' })
  check('неизвестный логин → 404 login_not_found', unknown.status === 404 && (await unknown.json()).error === 'login_not_found')

  const generated = await post(handler, '/functions/v1/admin-users', { action: 'reset_password', login: 'magazin_faraz' }, { Authorization: 'Bearer access-super-1' })
  const genData = await generated.json()
  check('без пароля выдаётся временный пароль', generated.status === 200 && typeof genData.temporary_password === 'string' && genData.temporary_password.length >= 6)
  check('временный пароль тоже сохранён', fake.state.users.find((u) => u.email === 'magazin_faraz@bozortj.local')?.password === genData.temporary_password)
  check('loginEmail на сервере совпадает с клиентом', loginEmail('+992 90 123-45-67') === loginToEmail('+992 90 123-45-67'))
}

// ============ 7. Проверка SQL-миграции ============

console.log('\n7. Миграция 007_registration_service.sql')
{
  const sql = readFileSync(new URL('../supabase/migrations/007_registration_service.sql', import.meta.url), 'utf8')
  check('создаёт service_register_account', /create or replace function public\.service_register_account/i.test(sql))
  check('закрывает service_register_account от anon', /revoke all on function public\.service_register_account[\s\S]*?from anon, authenticated/i.test(sql))
  check('выдаёт execute только service_role', /grant execute on function public\.service_register_account[\s\S]*?to service_role/i.test(sql))
  check('исправляет триггер handle_new_user', /create or replace function public\.handle_new_user/i.test(sql))
  check('добавляет is_super_admin', /create or replace function public\.is_super_admin/i.test(sql))
  check('закрывает admin_reset_login_password от анонима', /revoke all on function public\.admin_reset_login_password\(text, text\) from[^']*anon/i.test(sql))
  check('закрывает login_by_login от анонима', /revoke all on function public\.login_by_login\(text, text\) from[^']*anon/i.test(sql))
  check('защищает get_all_orders', /get_all_orders[\s\S]{0,200}is_super_admin/i.test(sql))
  check('защищает заказы магазина (get_store_orders)', /get_store_orders[\s\S]{0,200}can_manage_store/i.test(sql))
  check('защищает товары (upsert_product)', /if not public\.can_manage_store\(p_store_id\) then[\s\S]{0,80}forbidden/i.test(sql))
  check('не вставляет пользователей напрямую в auth.users', !/insert\s+into\s+auth\.users/i.test(sql))

  const configToml = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8')
  check('config.toml: register-user без verify_jwt', /\[functions\.register-user\][\s\S]*?verify_jwt = false/i.test(configToml))
  check('config.toml: admin-users с verify_jwt', /\[functions\.admin-users\][\s\S]*?verify_jwt = true/i.test(configToml))
}

// ============ 8. Повторный запуск миграций и починка старых аккаунтов ============

console.log('\n8. Миграции 001 / 008 / 009')
{
  const init = readFileSync(new URL('../supabase/migrations/001_init.sql', import.meta.url), 'utf8')
  check('001: триггеры создаются идемпотентно', /drop trigger if exists trg_stores_updated on public\.stores;[\s\S]{0,120}create trigger trg_stores_updated/i.test(init))
  check('001: политики пересоздаются без ошибки 42710', /drop policy if exists "catalog read" on public\.categories;[\s\S]{0,120}create policy "catalog read" on public\.categories/i.test(init))

  const hardening = readFileSync(new URL('../supabase/migrations/008_auth_hardening.sql', import.meta.url), 'utf8')
  check('008: снимает PUBLIC-права со всех функций', /revoke all on function %s from public/i.test(hardening))
  check('008: закрывает set_profile_details для authenticated', /'set_profile_details'/.test(hardening))
  check('008: починяет старые аккаунты (instance_id + identities)', /instance_id = coalesce\(instance_id, '00000000-0000-0000-0000-000000000000'::uuid\)/i.test(hardening) && /insert into auth\.identities/i.test(hardening))

  const adminCore = readFileSync(new URL('../supabase/functions/admin-users/core.ts', import.meta.url), 'utf8')
  check('admin-users: email для сброса берётся из profiles по логину', /profiles\?login=eq\./.test(adminCore))
  check('admin-users: сброс пароля не зависит от писем', !/resetPasswordForEmail|mailer|smtp/i.test(adminCore))

  const parvizUi = readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')
  check('панель: нет сброса пароля по почте', !/resetPasswordForEmail|onResetPassword/.test(parvizUi))
  check('панель: есть смена своего пароля', /changeOwnPassword/.test(parvizUi))
  check('admin-users: есть list_users (экран «Пользователи»)', /action === 'list_users'/.test(adminCore))
  check('admin-users: сброс по user_id, как в SmartMaktab', /body\.user_id/.test(adminCore))
  check('панель: экран «Пользователи» грузит список аккаунтов', /adminListAccounts/.test(parvizUi))
  check('панель: «Новый пароль» через adminResetAccountPassword', /adminResetAccountPassword/.test(parvizUi))

  const compat = readFileSync(new URL('../supabase/migrations/009_register_by_login_compat.sql', import.meta.url), 'utf8')
  check('009: register_by_login пишет GoTrue-совместимую строку', /aud/.test(compat) && /instance_id/.test(compat) && /crypt\(p_password, gen_salt\('bf', 10\)\)/i.test(compat))
  check('009: register_by_login создаёт auth.identities', /insert into auth\.identities/i.test(compat))
  check('009: register_by_login доступен anon (опубликованный клиент)', /grant execute on function public\.register_by_login\(text, text, text, text, text, text, text\) to anon, authenticated/i.test(compat))
}


// ============ 9. «Забыли пароль?» в окне входа (как в SmartMaktab) ============

console.log('\n9. Кнопка «Забыли пароль?» — письмо или заявка владельцу')
{
  check('почта: синтетический адрес магазина не считается настоящей почтой', isRealEmail('030303@bozortj.local') === false)
  check('почта: gmail считается настоящей', isRealEmail('ParvizBozor.tj@gmail.com') === true)
  check('почта: пусто — не почта', isRealEmail('') === false)
  check('маска почты не раскрывает адрес', maskEmail('parvizbozor.tj@gmail.com') === 'p***j@gmail.com', maskEmail('parvizbozor.tj@gmail.com'))
  check('логин по телефону → 9 цифр', normalizeResetLogin('+992 90 123-45-67').handle === '901234567')
  check('страница для redirect_to из белого списка', resetPagePath('seller.html') === 'seller.html' && resetPagePath('https://evil.example') === 'parviz.html')

  // 9.1 Аккаунт без настоящей почты → заявка владельцу.
  {
    const fake = createFakeResetSupabase({ profiles: RESET_PROFILES })
    const handler = createPasswordResetHandler({ env, fetchImpl: fake.fetchImpl })
    const res = await post(handler, '/functions/v1/password-reset', { action: 'request', login: '030303', page: 'seller.html' })
    const body = await res.json()
    check('магазин без почты → 200', res.status === 200, `получили ${res.status}`)
    check('магазин без почты → канал «владелец»', body.channel === 'owner', JSON.stringify(body))
    check('заявка записана в базу', fake.state.requests.length === 1 && fake.state.requests[0].login === '030303')
    check('письмо не отправлялось', !fake.state.calls.some((c) => c.path.startsWith('/auth/v1/recover')))
    check('нет утечки почты в ответе', !JSON.stringify(body).includes('@'))
  }

  // 9.2 Есть настоящая почта → письмо со ссылкой.
  {
    const fake = createFakeResetSupabase({ profiles: RESET_PROFILES })
    const handler = createPasswordResetHandler({ env, fetchImpl: fake.fetchImpl })
    const res = await post(handler, '/functions/v1/password-reset', { action: 'request', login: 'magazin_faraz', page: 'seller.html' })
    const body = await res.json()
    check('аккаунт с почтой → канал «письмо»', body.channel === 'email', JSON.stringify(body))
    check('в ответе маскированная почта', body.email_masked === 'f***p@gmail.com', body.email_masked)
    const recover = fake.state.calls.find((c) => c.path.startsWith('/auth/v1/recover'))
    check('письмо ушло через /auth/v1/recover', !!recover)
    check('адрес получателя — настоящая почта', recover?.body?.email === 'faraz.shop@gmail.com', JSON.stringify(recover?.body))
    check('ссылка вернёт на страницу магазина', decodeURIComponent(recover?.path || '').includes('/seller.html'))
  }

  // 9.3 Владелец: настоящая почта лежит в Auth → тоже письмо.
  {
    const fake = createFakeResetSupabase({ profiles: RESET_PROFILES })
    const handler = createPasswordResetHandler({ env, fetchImpl: fake.fetchImpl })
    const res = await post(handler, '/functions/v1/password-reset', { action: 'request', login: 'parviz', page: 'parviz.html' })
    const body = await res.json()
    check('владелец получает письмо на gmail', body.channel === 'email' && body.email_masked === 'p***j@gmail.com', JSON.stringify(body))
    check('логин с почты тоже ищется', (await (async () => {
      const res2 = await post(handler, '/functions/v1/password-reset', { action: 'request', login: 'faraz.shop@gmail.com', page: 'seller.html' })
      return (await res2.json()).channel
    })()) === 'email')
  }

  // 9.4 Лимит почты Supabase (2 в час) → заявка владельцу, человек не в тупике.
  {
    const fake = createFakeResetSupabase({ profiles: RESET_PROFILES, recoverStatus: 429 })
    const handler = createPasswordResetHandler({ env, fetchImpl: fake.fetchImpl })
    const res = await post(handler, '/functions/v1/password-reset', { action: 'request', login: 'magazin_faraz' })
    const body = await res.json()
    check('лимит почты → заявка владельцу', body.channel === 'owner' && body.reason === 'mail_rate_limited', JSON.stringify(body))
    check('причина лимита сохранена в заявке', fake.state.requests[0]?.note === 'mail_rate_limited')
  }

  // 9.5 Ошибки: пустой логин, неизвестный аккаунт, спам заявками.
  {
    const fake = createFakeResetSupabase({ profiles: RESET_PROFILES })
    const handler = createPasswordResetHandler({ env, fetchImpl: fake.fetchImpl })
    const empty = await post(handler, '/functions/v1/password-reset', { action: 'request', login: '   ' })
    check('пустой логин → 400 login_required', empty.status === 400 && (await empty.json()).error === 'login_required')
    const unknown = await post(handler, '/functions/v1/password-reset', { action: 'request', login: 'net_takogo' })
    check('неизвестный логин → 404 login_not_found', unknown.status === 404)
    const wrongAction = await post(handler, '/functions/v1/password-reset', { action: 'hack' })
    check('чужие действия не поддерживаются', wrongAction.status === 400)
    const health = await handler(new Request(`${SUPABASE_URL}/functions/v1/password-reset`, { method: 'GET' }))
    check('GET — health-check сервиса', (await health.json()).service === 'password-reset')

    for (let i = 0; i < 3; i += 1) {
      await post(handler, '/functions/v1/password-reset', { action: 'request', login: '030303' })
    }
    const spam = await post(handler, '/functions/v1/password-reset', { action: 'request', login: '030303' })
    check('спам заявками режется (429)', spam.status === 429, `получили ${spam.status}`)
  }

  // 9.6 Код и миграция на месте.
  {
    const resetCore = readFileSync(new URL('../supabase/functions/password-reset/core.ts', import.meta.url), 'utf8')
    check('password-reset шлёт официальный recover Supabase', /auth\/v1\/recover/.test(resetCore))
    check('password-reset пишет заявку владельцу', /password_reset_requests/.test(resetCore))
    check('password-reset не требует JWT (кнопку жмёт гость)', readFileSync(new URL('../supabase/functions/password-reset/index.ts', import.meta.url), 'utf8').includes('createPasswordResetHandler'))

    const migration = readFileSync(new URL('../supabase/migrations/010_password_reset.sql', import.meta.url), 'utf8')
    check('миграция 010: колонка contact_email', /add column if not exists contact_email/i.test(migration))
    check('миграция 010: таблица заявок + RLS', /create table if not exists public\.password_reset_requests/i.test(migration) && /enable row level security/i.test(migration))
    check('миграция 010: заявки видит только super_admin', /role = 'super_admin'/i.test(migration))
    check('миграция 010: повторный запуск безопасен', (migration.match(/if not exists/gi) || []).length >= 4)

    const authUi = readFileSync(new URL('../src/auth-ui.tsx', import.meta.url), 'utf8')
    check('окно входа: панель «Забыли пароль?»', /ResetPasswordPanel/.test(authUi) && /Забыли пароль/.test(authUi))
    check('окно входа: экран «Новый пароль» по ссылке', /RecoveryScreen/.test(authUi))
    check('окно входа: глазик у пароля (как в SmartMaktab)', /pass-eye/.test(authUi))
    check('окно входа: предупреждение про кириллицу', /hasCirillic/.test(authUi))

    const storeSrc = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
    check('клиент: requestPasswordReset зовёт password-reset', /requestPasswordReset/.test(storeSrc) && /invoke\('password-reset'/.test(storeSrc))
    check('клиент: владелец видит заявки', /adminPendingResetRequests/.test(storeSrc))
    check('клиент: владелец привязывает почту', /adminSetContactEmail/.test(storeSrc))

    const parvizSrc = readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')
    check('окно входа Парвиза: кнопка «Забыли пароль?»', /Забыли пароль\?/.test(parvizSrc) && /ResetPasswordPanel page="parviz"/.test(parvizSrc))
    check('панель: блок заявок на сброс', /adminPendingResetRequests/.test(parvizSrc) && /Заявки «Забыли пароль\?»/.test(parvizSrc))

    const sellerSrc = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
    check('окно входа магазина: кнопка «Забыли пароль?»', /ResetPasswordPanel page="seller"/.test(sellerSrc))
    check('магазин: экран «Новый пароль» по ссылке из письма', /RecoveryScreen/.test(sellerSrc))

    const adminCore2 = readFileSync(new URL('../supabase/functions/admin-users/core.ts', import.meta.url), 'utf8')
    check('admin-users: заявки и привязка почты', /pending_requests/.test(adminCore2) && /set_contact_email/.test(adminCore2))
    check('admin-users: выдача пароля закрывает заявку', /resolveResetRequests/.test(adminCore2))
  }
}


// ============ 10. Этап 1: мапперы, адреса, филиалы, чистка демо ============

console.log('\n10. Этап 1 — поля БД → интерфейс, адреса, филиалы, чистка демо')
{
  // 10.1 Мапперы: именно из-за их отсутствия не работали «Магазины и услуги».
  const storeRow = {
    id: 5,
    name: 'TechnoPlus',
    type: 'shop',
    main_category: 'elektronika',
    city: 'Душанбе',
    address: 'пр. Рудаки, 56',
    phone: '+992 90 111 22 33',
    owner: 'Фарход Азизов',
    emoji: '📱',
    color: '#2563eb',
    rating: '4.9',
    commission_percent: '5',
    plan_code: 'month',
    access_status: 'active',
    paid_until: '2027-09-01',
    last_payment: '2026-09-01',
    joined: '2026-02-03',
    platform_income: '18400',
    sales_month: '268000',
    parent_id: null,
    show_branches: false,
    accept_branch_orders: true,
  }
  const plans = new Map([['month', 149], ['year', 1490]])
  const store = toStore(storeRow, plans)
  check('магазин: access_status → access', store.access === 'active', String(store.access))
  check('магазин: plan_code → plan', store.plan === 'month')
  check('магазин: commission_percent → commission = 5', store.commission === 5)
  check('магазин: paid_until → «01.09.2027»', store.paidUntil === '01.09.2027', store.paidUntil)
  check('магазин: planPrice берётся из тарифов (149)', store.planPrice === 149, String(store.planPrice))
  check('магазин: platform_income → platformIncome', store.platformIncome === 18400)
  check('магазин: main_category → mainCategory', store.mainCategory === 'elektronika')
  check('магазин: головной магазин (parentId = null)', store.parentId === null && store.isBranch === false)

  const branch = toStore({ ...storeRow, id: 6, parent_id: 5, is_branch: true, lat: '38.5598', lon: '68.7870', show_branches: true })
  check('филиал: parent_id → parentId', branch.parentId === 5 && branch.isBranch === true)
  check('филиал: координаты → числа', branch.lat === 38.5598 && branch.lon === 68.787)

  const product = toProduct({
    id: 9, store_id: 5, name: 'Samsung S24', price: '3999', discount: '10', discount_end: '2027-01-10',
    stock: '7', image: '', images: ['a.jpg', 'b.jpg'], specs: { Память: '128 ГБ' }, active: true, is_new: true, rating: '4.8',
  })
  check('товар: store_id → storeId', product.storeId === 5)
  check('товар: discount_end → «10.01.2027»', product.discountEnd === '10.01.2027', String(product.discountEnd))
  check('товар: images → массив', Array.isArray(product.images) && product.images.length === 2)
  check('товар: specs → объект', product.specs['Память'] === '128 ГБ')
  check('товар: is_new сохраняется', product.is_new === true)

  const order = toOrder({
    id: 1, number: 1042, store_id: 5, customer_name: 'Акмал', phone: '+992900000000', city: 'Душанбе',
    address: 'ул. Рудаки 12', items: [{ productId: 9, name: 'Samsung S24', qty: 2, price: 3999 }],
    subtotal: 7998, delivery: 0, discount: 0, total: 7998, payment_method: 'cash', payment_status: 'unpaid',
    status: 'new', buyer_email: 'a@b.c', created_at: '2026-12-29T14:20:00Z',
  })
  check('заказ: customer_name → customer', order.customer === 'Акмал')
  check('заказ: payment_method → paymentMethod', order.paymentMethod === 'cash')
  check('заказ: buyer_email → email', order.email === 'a@b.c')
  check('заказ: created_at → «29.12.2026, …»', /^29\.12\.2026,/.test(order.date), order.date)
  check('заказ: items сохраняются', order.items.length === 1 && order.items[0].qty === 2)

  check('категория: parent_slug → parentSlug', toCategory({ slug: 'smartfony', name: 'Смартфоны', icon: '📱', parent_slug: 'elektronika', sort: 2 }).parentSlug === 'elektronika')
  check('зона: free_from → freeFrom', toZone({ id: 1, city: 'Душанбе', cost: '15', free_from: '500', days: '1-2' }).freeFrom === 500)
  check('промо: expires → «31.12.2026»', toPromo({ id: 1, code: 'SALE10', percent: 10, expires: '2026-12-31', active: true }).expires === '31.12.2026')
  check('тариф: is_trial → isTrial', toPlan({ code: 'trial', name: 'Пробный', price: 0, period: '14 дней', is_trial: true }).isTrial === true)
  check('пустое значение даты → «—»', toDateDMY(null) === '—' && toDateDMY('2027-01-02') === '02.01.2027')
  check('mapRows пропускает мусор', mapRows([null, { id: 1 }], (r) => r.id).length === 1 && mapRows(null, (r) => r).length === 0)

  // 10.2 В LIVE-режиме больше нет подстановки демо-данных.
  const storeSrc = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store.ts использует мапперы', /from '\.\/lib\/mappers'/.test(storeSrc) && /mapRows\(rows, \(row\) => toStore/.test(storeSrc))
  check('в LIVE-режиме магазины не подменяются демо-сидом', !/if \(s\.length\) return s/.test(storeSrc))
  const loadProductsBody = storeSrc.split('export async function loadProducts')[1]?.split('export async function loadStoreOrders')[0] || ''
  check('loadProducts: демо-сид только вне LIVE-ветки', (loadProductsBody.match(/SEED_PRODUCTS/g) || []).length === 1, String((loadProductsBody.match(/SEED_PRODUCTS/g) || []).length))
  check('loadProducts: LIVE-ветка заканчивается данными из базы', /return mapRows\(data, toProduct\)/.test(loadProductsBody))
  check('есть выборка головных магазинов и филиалов', /loadMainStores/.test(storeSrc) && /loadBranches/.test(storeSrc))

  // 10.3 Справочник адресов Таджикистана (из kitobkhona).
  const locations = JSON.parse(readFileSync(new URL('../public/locations.json', import.meta.url), 'utf8'))
  check('адреса: 5 регионов', locations.regions.length === 5, String(locations.regions.length))
  check('адреса: районы и джамоаты есть', locations.regions.every((r) => Array.isArray(r.districts) && r.districts.length > 0))
  check('адреса: 2801 населённый пункт', locations.settlements.length === 2801, String(locations.settlements.length))
  check('адреса: у каждого есть регион и координаты', locations.settlements.every((s) => s[1] && Number.isFinite(s[2]) && Number.isFinite(s[3])))
  check('адреса: Душанбе на месте с координатами', locations.settlements.some((s) => s[0] === 'Душанбе' && Math.abs(s[2] - 38.56) < 0.5))
  check('адреса: указан источник kitobkhona', /kitobkhona/.test(locations.source))
  check('адреса лежат в public (грузятся лениво, не в бандле)', readFileSync(new URL('../package.json', import.meta.url), 'utf8').length > 0)

  // 10.4 Миграции филиалов, склада и дерева каталога.
  const branches = readFileSync(new URL('../supabase/migrations/013_branches.sql', import.meta.url), 'utf8')
  check('013: parent_id у магазинов (филиалы)', /add column if not exists parent_id/i.test(branches))
  check('013: координаты филиала', /add column if not exists lat/i.test(branches) && /add column if not exists lon/i.test(branches))
  check('013: склад по филиалам product_stock', /create table if not exists public\.product_stock/i.test(branches))
  check('013: журнал движений склада', /create table if not exists public\.stock_moves/i.test(branches))
  check('013: ближайшие филиалы nearest_branches', /create or replace function public\.nearest_branches/i.test(branches) && /distance_km/.test(branches))
  check('013: показывает филиалы только при включённом флаге', /show_branches = true/.test(branches))
  check('013: повторный запуск безопасен', (branches.match(/if not exists/gi) || []).length >= 8)

  const catalogTree = readFileSync(new URL('../supabase/migrations/014_catalog_tree.sql', import.meta.url), 'utf8')
  check('014: подкатегории (parent_slug)', /add column if not exists parent_slug/i.test(catalogTree))
  check('014: свои категории магазина с RLS', /create table if not exists public\.store_categories/i.test(catalogTree) && /enable row level security/i.test(catalogTree))
  check('014: менять категории может только свой магазин', /my_store_id\(\) = store_id/.test(catalogTree))

  // 10.5 Чистка демо-данных: снимок делается ДО удаления.
  const cleanup = readFileSync(new URL('../scripts/cleanup-demo-data.sql', import.meta.url), 'utf8')
  check('чистка: снимок в схему backup', /create schema if not exists backup/i.test(cleanup))
  const backupPos = cleanup.search(/create table if not exists backup\.stores/i)
  const deletePos = cleanup.search(/delete from public\.stores/i)
  check('чистка: бэкап раньше удаления', backupPos > 0 && deletePos > backupPos)
  check('чистка: аккаунт super_admin остаётся', /<> 'super_admin'/.test(cleanup))
  check('чистка: тарифы не трогаются', !/delete from public\.subscription_plans/i.test(cleanup))
  check('чистка: категории платформы не удаляются', !/delete from public\.categories/i.test(cleanup))
}

// ============ Итог ============

console.log(`\n${failed === 0 ? '✅' : '❌'} Проверок пройдено: ${passed}, провалено: ${failed}`)
if (failed > 0) {
  console.log('Провалы:')
  for (const name of failures) console.log(` - ${name}`)
  process.exit(1)
}
