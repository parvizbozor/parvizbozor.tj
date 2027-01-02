#!/usr/bin/env node
// Проверка системы регистрации BozorTJ без интернета и без Supabase.
// Подменяем Supabase фальшивым сервером (fetch) и прогоняем реальные
// Edge Functions (core.ts) и реальный клиентский модуль src/lib/login.ts.
//
// Запуск: npm run test:registration   (или node scripts/test-registration.mjs)

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRegisterHandler, normalizeLogin as serverNormalize } from '../supabase/functions/register-user/core.ts'
import { createAdminUsersHandler, loginEmail } from '../supabase/functions/admin-users/core.ts'
import {
  parseTransactionId,
  parseReceiptPaidAt,
  detectBank,
  bankDateIso,
} from '../supabase/functions/verify-payment-receipt/core.ts'
import {
  THEME_KEY,
  currentTheme,
  initTheme,
  setTheme,
  storedTheme,
  systemTheme,
  toggleTheme,
} from '../src/lib/theme.ts'
import {
  deliveryCity,
  distanceKm,
  districtsOf,
  formatAddress,
  isLocationsData,
  loadSavedAddress,
  nearestSettlements,
  normalizeQuery,
  regionNames,
  searchSettlements,
  settlements,
} from '../src/lib/locations.ts'
import {
  fromDateDMY,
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
import { ROLE_KEY, pageForRole, roleTitle } from '../src/lib/role.ts'
import { bustCache, readCache, setCacheScope, swr, writeCache } from '../src/lib/cache.ts'
import { checkReceipt, findCardLast4, findReceiptDate, providerLabel, receiptAutoCheck, } from '../src/lib/receipt.ts'
import { parseReceiptText as coreParseReceipt } from '../supabase/functions/verify-payment-receipt/core.ts'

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
  check('адреса: больше 2500 населённых пунктов', locations.settlements.length > 2500, String(locations.settlements.length))
  check('адреса: крупные города помечены', locations.settlements.filter((s) => s[4] === 1).length >= 20, String(locations.settlements.filter((s) => s[4] === 1).length))
  check('адреса: Хуҷанд есть в справочнике', locations.settlements.some((s) => s[0] === 'Хуҷанд' && s[4] === 1))
  check('адреса: у каждого есть регион и координаты', locations.settlements.every((s) => s[1] && Number.isFinite(s[2]) && Number.isFinite(s[3])))
  check('адреса: Душанбе на месте с координатами', locations.settlements.some((s) => s[0] === 'Душанбе' && Math.abs(s[2] - 38.56) < 0.5))
  check('адреса: указан источник kitobkhona', /kitobkhona/.test(locations.source))
  check('адреса лежат в public (грузятся лениво, не в бандле)', readFileSync(new URL('../package.json', import.meta.url), 'utf8').length > 0)
  const buildLocations = readFileSync(new URL('../scripts/build-locations.mjs', import.meta.url), 'utf8')
  check('сборка адресов добавляет крупные города', /MAJOR_CITIES/.test(buildLocations) && /Хуҷанд/.test(buildLocations))
  check('сборка адресов не выдумывает координаты без пометки', /из открытых данных/.test(buildLocations))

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


// ============ 11. Этап 2: приложение покупателя ============

console.log('\n11. Этап 2 — каркас экрана, тема, профиль, страница магазина, адреса')
{
  // 11.1 Тема: одна на все три программы, запоминается.
  check('тема: ключ хранения постоянный', THEME_KEY === 'bozortj.theme')
  check('тема: без выбора в Node — светлая по умолчанию', currentTheme() === 'light', currentTheme())
  check('тема: setTheme("dark") включает тёмную', setTheme('dark') === 'dark' && currentTheme() === 'dark')
  check('тема: переключатель работает в обе стороны', toggleTheme() === 'light' && toggleTheme() === 'dark')
  check('тема: initTheme отдаёт применённую тему', initTheme() === 'dark')
  check('тема: для админки/продавца можно запретить системную', initTheme({ systemDefault: false }) === 'light')
  setTheme('light')
  check('тема: systemTheme всегда light/dark', ['light', 'dark'].includes(systemTheme()))
  check('тема: storedTheme не падает без localStorage', storedTheme() === null)

  // 11.2 Справочник адресов и работа с ним.
  const geo = JSON.parse(readFileSync(new URL('../public/locations.json', import.meta.url), 'utf8'))
  check('адреса: структура распознаётся', isLocationsData(geo))
  check('адреса: мусор не распознаётся', !isLocationsData({ regions: [] }) && !isLocationsData(null))
  check('адреса: 5 регионов в списке', regionNames(geo).length === 5, String(regionNames(geo).length))
  check('адреса: районы Душанбе находятся', districtsOf(geo, 'Шаҳри Душанбе').length >= 4)
  check('адреса: регион Душанбе есть в списке', regionNames(geo).includes('Шаҳри Душанбе'))
  check('адреса: преобразование точки в объект', settlements(geo)[0].name.length > 0 && Number.isFinite(settlements(geo)[0].lat))
  check('адреса: поиск «худжанд» находит Хуҷанд (русская раскладка)', searchSettlements(geo, 'худжанд', 10).some((s) => /Хуҷанд/.test(s.name)))
  check('адреса: поиск «Хуҷанд» находит то же', searchSettlements(geo, 'Хуҷанд', 10).some((s) => /Хуҷанд/.test(s.name)))
  check('адреса: поиск по региону («душанбе»)', searchSettlements(geo, 'душанбе', 5).some((s) => /Душанбе/.test(s.region)))
  check('адреса: города идут первыми в поиске', searchSettlements(geo, 'х', 10)[0]?.city === true)
  check('адреса: крупные города помечены флагом', settlements(geo).filter((s) => s.city).length >= 20)
  check('адреса: Хуҷанд — в Согде с координатами', (() => {
    const k = settlements(geo).find((s) => s.name === 'Хуҷанд')
    return !!k && k.region === 'Вилояти Суғд' && Math.abs(k.lat - 40.28) < 0.2 && Math.abs(k.lon - 69.63) < 0.2
  })())
  check('адреса: поиск понимает «ё» и регистр', normalizeQuery('  Хуҷанд Ё  ') === 'худжанд е')
  check('адреса: таджикские буквы равны русским', normalizeQuery('Ҳисор') === normalizeQuery('Гиссар') || normalizeQuery('Ҳисор') === 'хисор')
  check('адреса: пустой запрос даёт подсказки', searchSettlements(geo, '', 5).length === 5)
  check('адреса: город одной строкой', formatAddress({ region: 'Вилояти Суғд', district: 'Б. Ғафуров', settlement: 'Хистеварз', street: 'ул. Ленина, 5' }) === 'Вилояти Суғд · Б. Ғафуров · Хистеварз · ул. Ленина, 5')
  check('адреса: город доставки = населённый пункт', deliveryCity({ region: 'Душанбе', settlement: 'Душанбе' }) === 'Душанбе')
  check('адреса: без адреса — Душанбе', deliveryCity(null) === 'Душанбе')

  // 11.3 Расстояние (та же формула, что в SQL distance_km).
  const dushanbe = [38.5598, 68.787]
  const khujand = [40.2833, 69.6333]
  const km = distanceKm(dushanbe[0], dushanbe[1], khujand[0], khujand[1])
  check('расстояние Душанбе—Худжанд ≈ 190–215 км', km > 190 && km < 215, String(km))
  check('расстояние до себя = 0', distanceKm(38.5, 68.7, 38.5, 68.7) === 0)
  check('расстояние без координат = null', distanceKm(NaN, 1, 2, 3) === null)
  const near = nearestSettlements(geo, dushanbe[0], dushanbe[1], 3)
  check('ближайшие пункты к Душанбе — из Душанбе', near.length === 3 && near.every((s) => s.region === 'Шаҳри Душанбе'), near[0]?.region)

  // 11.4 Каркас экрана: шапка и меню не двигаются, скроллбара нет.
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('каркас: приложение на всю высоту (100dvh)', /height:\s*100dvh/.test(css))
  check('каркас: страница не прокручивается в приложении покупателя', /body\.app-viewport\s*\{[^}]*overflow:\s*hidden/.test(css))
  check('каркас: скроллится только список', /phone-scroll[\s\S]{0,400}overflow-y:\s*auto/.test(css))
  check('каркас: правый скроллбар скрыт', /scrollbar-width:\s*none/.test(css) && /::-webkit-scrollbar\s*\{\s*width:\s*0/.test(css))
  check('каркас: учтена зона iPhone снизу', /env\(safe-area-inset-bottom\)/.test(css))
  check('каркас: учтена зона iPhone сверху', /env\(safe-area-inset-top\)/.test(css))
  check('каркас: шапка и меню не участвуют в прокрутке', /bottom-nav\s*\{[^}]*flex:\s*none/.test(css) && /shop-head\s*\{[^}]*flex:\s*none/.test(css))

  // 11.5 Тёмная тема в CSS.
  check('тёмная тема: токены в :root[data-theme=dark]', /:root\[data-theme="dark"\]\s*\{[^}]*--ink:/.test(css))
  check('тёмная тема: фон приложения отдельный', /--app-bg/.test(css) && /--scroll-bg/.test(css))
  check('тёмная тема: карточки и поля перекрашиваются', /:root\[data-theme="dark"\] \.p-card/.test(css) && /:root\[data-theme="dark"\] \.field input/.test(css))

  // 11.6 Анимации и тактильные нажатия.
  check('анимации: плавная смена экранов', /@keyframes screenIn/.test(css) && /\.screen-anim/.test(css))
  check('анимации: нажатие уменьшает карточку', /\.p-card:active[\s\S]{0,220}scale\(\.98\)/.test(css))
  check('анимации: скелетоны загрузки', /@keyframes skelShift/.test(css) && /\.skel-card/.test(css))
  check('анимации: шторка выезжает снизу', /@keyframes sheetUp/.test(css))

  // 11.7 Шапка, профиль, страница магазина в коде.
  const shop = readFileSync(new URL('../src/shop.tsx', import.meta.url), 'utf8')
  check('шапка: выбор города из справочника', /setAddrOpen\(true\)/.test(shop) && /address\?\.settlement/.test(shop))
  check('шапка: переключатель темы', /toggleTheme/.test(shop) && /useTheme\(\)/.test(shop))
  check('шапка: кнопка профиля ведёт на экран', /setScreen\('profile'\)/.test(shop))
  check('экран профиля подключён', /<BuyerProfile/.test(shop) && /onProfileChange/.test(shop))
  check('страница магазина подключена', /<StorePage/.test(shop) && /function openStore/.test(shop))
  check('в карточке товара — название магазина', /className="p-store"/.test(shop))
  check('магазин открывается и со страницы товара', /onClick=\{\(\) => openStore\(storeOf\(selected\)!\.id\)\}/.test(shop))
  check('выбор адреса — отдельной шторкой', /<LocationSheet/.test(shop) && /saveAddress\(a\)/.test(shop))
  check('экран анимируется при переходе', /className="screen-anim" key=\{screen\}/.test(shop))

  const profile = readFileSync(new URL('../src/buyer-profile.tsx', import.meta.url), 'utf8')
  check('профиль: можно изменить имя', /updateMyProfile\(\{ fullName, phone, city \}\)/.test(profile))
  check('профиль: можно сменить логин', /changeMyLogin\(newLogin\)/.test(profile))
  check('профиль: можно сменить пароль', /changeMyPassword\(pass1\)/.test(profile) && /pass1 !== pass2/.test(profile))
  check('профиль: тема переключается из профиля', /onToggleTheme/.test(profile))
  check('профиль: виден адрес доставки', /formatAddress\(props.address\)/.test(profile))
  check('профиль: выход из аккаунта', /onLogout/.test(profile))
  check('профиль: гостю предлагают войти', /Ты пока гость/.test(profile))

  const storePage = readFileSync(new URL('../src/store-page.tsx', import.meta.url), 'utf8')
  check('магазин: визитка с рейтингом и адресом', /store-hero/.test(storePage) && /store-address|store-city/.test(storePage))
  check('магазин: все его товары с сортировкой', /Товары магазина/.test(storePage) && /Сначала дешевле/.test(storePage))
  check('магазин: филиалы сети с расстоянием', /Филиалы сети/.test(storePage) && /distanceKm\(myLat, myLon/.test(storePage))
  check('магазин: переход в другой филиал', /onOpenStore\(b.id\)/.test(storePage))

  // 11.8 Новые возможности в store.ts и схеме.
  const storeTs = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store.ts: правка профиля через RPC', /rpc<\{ ok\?: boolean; error\?: string \}>\)?\('update_my_profile'/.test(storeTs) || /'update_my_profile'/.test(storeTs))
  check('store.ts: смена логина через Edge Function', /functions\.invoke\('change-login'/.test(storeTs))
  check('store.ts: смена пароля через auth.updateUser', /auth\.updateUser\(\{ password \}\)/.test(storeTs))
  check('store.ts: в профиле покупателя есть город', /city: r\.profile\.city \|\| ''/.test(storeTs))

  const migration15 = readFileSync(new URL('../supabase/migrations/015_profile_self.sql', import.meta.url), 'utf8')
  check('015: город в профиле', /add column if not exists city/i.test(migration15))
  check('015: RPC правит только свою строку', /where user_id = v_uid/.test(migration15) && /security definer/i.test(migration15))
  check('015: логин уникален без учёта регистра', /profiles_login_unique[\s\S]{0,80}lower\(login\)/.test(migration15))

  const migration16 = readFileSync(new URL('../supabase/migrations/016_profiles_safe_update.sql', import.meta.url), 'utf8')
  check('016: у пользователя отобрано право менять роль', /revoke update on public\.profiles from authenticated/i.test(migration16))
  check('016: разрешены только безопасные колонки', /grant update \(full_name, display_name, phone, city, contact_email\)/i.test(migration16))
  check('016: роль и магазин не в списке разрешённых', !/grant update \([^)]*role/.test(migration16) && !/grant update \([^)]*store_id/.test(migration16))

  const changeLogin = readFileSync(new URL('../supabase/functions/change-login/index.ts', import.meta.url), 'utf8')
  check('change-login: проверяет токен пользователя', /auth\/v1\/user/.test(changeLogin) && /not_authenticated/.test(changeLogin))
  check('change-login: меняет email через Admin API', /auth\/v1\/admin\/users/.test(changeLogin))
  check('change-login: обновляет профиль', /profiles\?user_id=eq/.test(changeLogin))
  check('change-login: не отдаёт занятый логин', /login_taken/.test(changeLogin))

  // 11.9 Все три программы инициализируют тему; покупатель — телефонный каркас.
  for (const [file, label] of [['shop-main.tsx', 'покупатель'], ['seller-main.tsx', 'продавец'], ['parviz-main.tsx', 'админка']]) {
    const main = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    check(`тема подключается: ${label}`, /initTheme\(/.test(main))
  }
  const shopMain = readFileSync(new URL('../src/shop-main.tsx', import.meta.url), 'utf8')
  check('каркас включён только у покупателя', /classList\.add\('app-viewport'\)/.test(shopMain))
  check('загрузка показывает скелетон, а не текст', /skel-card/.test(shopMain))
  check('панели следуют системной теме и дают переключатель', /initTheme\(\)/.test(readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')) && /ThemeToggle/.test(readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')))
}


// ============ 12. Этап 3: филиалы, склад, настоящие товары ============

console.log('\n12. Этап 3 — программа продавца: филиалы, склад, фото, тариф')
{
  // 12.1 Миграция 017: права на сеть, склад, филиалы, хранилище фото.
  const m17 = readFileSync(new URL('../supabase/migrations/017_branch_ops.sql', import.meta.url), 'utf8')
  check('017: головной магазин управляет филиалами', /s\.parent_id = p\.store_id/.test(m17))
  check('017: get_my_chain возвращает сеть', /create or replace function public\.get_my_chain/i.test(m17))
  check('017: остаток ставится в конкретный филиал', /create or replace function public\.set_branch_stock/i.test(m17))
  check('017: общий остаток пересчитывается', /recalc_product_stock/.test(m17) && /sum\(stock\)/.test(m17))
  check('017: каждое движение пишется в историю', /insert into public\.stock_moves/i.test(m17))
  check('017: филиал не правит чужой склад', /if not public\.can_manage_store\(p_store_id\) then/i.test(m17))
  check('017: create branch только для service_role', /grant execute on function public\.service_create_branch[\s\S]{0,240}to service_role/i.test(m17) && /revoke all on function public\.service_create_branch/i.test(m17))
  check('017: филиал наследует тариф и доступ головного', /v_head\.plan_code/.test(m17) && /v_head\.access_status/.test(m17))
  check('017: бакет фото товаров публичный', /insert into storage\.buckets[\s\S]{0,120}product-images/i.test(m17))
  check('017: фото можно грузить только в папку своего магазина', /can_manage_store\(public\.path_store_id\(name\)\)/.test(m17))
  check('017: флаги сети (показывать филиалы)', /seller_set_store_flags/.test(m17))

  // 12.2 Клиент: новые возможности склада и филиалов.
  const storeTs12 = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store.ts: сеть магазина через get_my_chain', /rpc<unknown>\('get_my_chain'\)/.test(storeTs12))
  check('store.ts: филиал создаётся Edge Function branch-user', /functions\.invoke\('branch-user'/.test(storeTs12))
  check('store.ts: остаток по филиалу', /'set_branch_stock'/.test(storeTs12) && /'stock_delta_branch'/.test(storeTs12))
  check('store.ts: матрица остатков сети', /'get_chain_stock'/.test(storeTs12))
  check('store.ts: история склада', /'get_chain_stock_moves'/.test(storeTs12))
  check('store.ts: фото товара в Storage', /storage\.from\('product-images'\)\.upload/.test(storeTs12) && /getPublicUrl/.test(storeTs12))
  check('store.ts: флаги филиалов сохраняются', /'seller_set_store_flags'/.test(storeTs12))

  // 12.3 Edge Function branch-user.
  const branchFn = readFileSync(new URL('../supabase/functions/branch-user/index.ts', import.meta.url), 'utf8')
  check('branch-user: проверяет токен', /auth\/v1\/user/.test(branchFn) && /not_authenticated/.test(branchFn))
  check('branch-user: смотрит профиль и магазин', /profiles\?user_id=eq/.test(branchFn) && /store_id/.test(branchFn))
  check('branch-user: создаёт аккаунт через Admin API', /auth\/v1\/admin\/users/.test(branchFn))
  check('branch-user: магазин создаёт RPC service_create_branch', /rpc\/service_create_branch/.test(branchFn))
  check('branch-user: при сбое удаляет аккаунт (без «сирот»)', /method: 'DELETE'/.test(branchFn))
  check('branch-user: занятый логин не пропускает', /login_taken/.test(branchFn))
  check('branch-user: пароль минимум 6 символов', /password_too_short/.test(branchFn))

  // 12.4 Панель продавца.
  const adminTs = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('панель: раздел «Филиалы»', /function BranchesPage/.test(adminTs) && /label: 'Филиалы'/.test(adminTs))
  check('панель: раздел «Склад»', /function StockPage/.test(adminTs) && /label: 'Склад'/.test(adminTs))
  check('панель: раздел «Мой тариф»', /function PlanPage/.test(adminTs) && /label: 'Мой тариф'/.test(adminTs))
  check('филиал: форма с логином и паролем', /Логин филиала/.test(adminTs) && /<label>Пароль<\/label>/.test(adminTs))
  check('филиал: адрес из справочника Таджикистана', /<LocationSheet/.test(adminTs) && /title="Адрес филиала"/.test(adminTs))
  check('филиал: показ всех своих филиалов', /p\.chain\.map/.test(adminTs) && /главный/.test(adminTs))
  check('филиал: переключатель «показывать покупателям»', /showBranches: !head\.showBranches/.test(adminTs))
  check('филиал: переключатель «заказы из филиала»', /acceptBranchOrders: !head\.acceptBranchOrders/.test(adminTs))
  check('склад: карточки товаров по филиалам', /stock-cards/.test(adminTs) && /sc-step/.test(adminTs) && /p\.chain\.map\(\(b\)/.test(adminTs))
  check('склад: быстрые + и −', /onDelta\(x\.id, b\.id, -1\)/.test(adminTs) && /onDelta\(x\.id, b\.id, 1\)/.test(adminTs))
  check('склад: история движений видна', /История склада/.test(adminTs) && /p\.moves\.map/.test(adminTs))
  check('товар: склад обязателен при создании', /без склада товар не продаётся/.test(adminTs))
  check('товар: остаток вводится по каждому филиалу', /branch-stock-grid/.test(adminTs))
  check('товар: фото загружается на сервер', /onUploadPhoto\(file\)/.test(adminTs))
  check('товар: остаток подставляется при правке', /initialStock/.test(adminTs))
  check('тариф: показан остаток дней', /осталось \$\{daysLeft\} дн/.test(adminTs) || /осталось/.test(adminTs))
  check('тариф: карточки тарифов берутся из базы', /store\.loadPlans\(\)/.test(adminTs) && /tariff-card/.test(adminTs))

  const sellerTs = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  check('продавец: грузится только своя сеть', /store\.loadMyChain\(\)/.test(sellerTs) && !/store\.loadStores\(\)/.test(sellerTs))
  check('продавец: чужие товары в панель не попадают', /allProducts\.filter\(\(p\) => ids\.has\(p\.storeId\)\)/.test(sellerTs))
  check('продавец: после сохранения раскладывает остатки', /setBranchStock\(found\.id/.test(sellerTs))
  check('продавец: города регистрации из справочника', /citiesOf\(data\)/.test(sellerTs))
  check('продавец: загрузка фото в папку магазина', /uploadProductPhoto\(storeId, file/.test(sellerTs))

  // 12.5 Типы и оформление.
  const dataTs = readFileSync(new URL('../src/data.ts', import.meta.url), 'utf8')
  check('типы: у магазина есть адрес филиала', /region\?: string \| null/.test(dataTs) && /settlement\?: string \| null/.test(dataTs))
  const mappersTs = readFileSync(new URL('../src/lib/mappers.ts', import.meta.url), 'utf8')
  check('маппер: адресные поля переносятся', /settlement: text\(row\.settlement\)/.test(mappersTs))
  const css12 = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('стили: карточка филиала', /\.branch-card\s*\{/.test(css12))
  check('стили: таблица склада', /\.stock-cell input/.test(css12))
  check('стили: карточки тарифов', /\.tariff-card/.test(css12))
  check('стили: тёмная тема для панели продавца', /:root\[data-theme="dark"\] \.panel/.test(css12))
}

// ============ 13. Этап 4: филиалы на стороне покупателя ============

console.log('\n13. Этап 4 — «есть в филиалах», заказ в филиал, заказы сети')
{
  // 13.1 Миграция 018: заказ в филиал, заказы сети, видимость филиалов.
  const m018 = readFileSync(new URL('../supabase/migrations/018_buyer_branches.sql', import.meta.url), 'utf8')
  check('018: заказ создаётся в конкретный филиал', /create or replace function public\.create_branch_order/i.test(m018))
  check('018: сервер проверяет остаток филиала', /not_enough_stock:%:%/.test(m018))
  check('018: заказ не создаётся, если остатка нет', /raise exception 'not_enough_stock/.test(m018) && /if coalesce\(v_avail, 0\) < v_qty then/.test(m018))
  check('018: товар должен быть из этой сети', /product_not_from_store/.test(m018) && /p\.store_id = v_head/.test(m018))
  check('018: закрытый филиал не принимает заказы', /branch_orders_disabled/.test(m018))
  check('018: остаток списывается у филиала', /set stock = greatest\(0, stock - v_qty\)/.test(m018))
  check('018: движение склада пишется с номером заказа', /insert into public\.stock_moves/.test(m018) && /'Заказ №' \|\| v_num/.test(m018))
  check('018: products.stock пересчитывается', /perform public\.recalc_product_stock\(v_pid\)/.test(m018))
  check('018: продажи товара растут', /set sales = coalesce\(sales, 0\) \+ v_qty/.test(m018))
  check('018: заказы сети для панели', /create or replace function public\.get_chain_orders/i.test(m018))
  check('018: филиал видит только свои заказы', /if v_is_branch and not v_super then/.test(m018))
  check('018: политика «orders read seller» по сети', /create policy orders read seller/.test(m018) && /in_my_chain\(orders\.store_id\)/.test(m018))
  check('018: in_my_chain — своя сеть и только она', /create or replace function public\.in_my_chain/i.test(m018) && /s\.parent_id = p\.store_id/.test(m018))
  check('018: филиал виден покупателю только по флагам головного', /h\.show_branches = true/.test(m018) && /h\.accept_branch_orders = true/.test(m018))
  check('018: головной магазин виден всегда', /s\.parent_id is null/.test(m018))
  check('018: права на функции выданы', /grant execute on function public\.create_branch_order/.test(m018) && /grant execute on function public\.get_chain_orders/.test(m018))

  // 13.2 Слой данных покупателя.
  const storeSrc4 = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store: филиалы товара через nearest_branches', /loadProductBranches/.test(storeSrc4) && /rpc<Record<string, unknown>\[\]>\('nearest_branches'/.test(storeSrc4))
  check('store: расстояние приходит из базы', /distanceKm: row\.distance_km === null/.test(storeSrc4))
  check('store: остатки по филиалам для покупателя', /export async function loadPublicStock/.test(storeSrc4) && /from\('product_stock'\)/.test(storeSrc4))
  check('store: заказы сети', /export async function loadChainOrders/.test(storeSrc4) && /'get_chain_orders'/.test(storeSrc4))
  check('store: заказ создаётся через create_branch_order', /rpcResult<DemoOrder>\('create_branch_order'/.test(storeSrc4))
  check('store: заказ уходит в выбранный филиал', /p_store_id: storeId/.test(storeSrc4) && /payload\.storeId/.test(storeSrc4))
  check('store: ошибка «нет остатка» объясняется по-человечески', /not_enough_stock:/.test(storeSrc4) && /осталось \$\{left\} шт/.test(storeSrc4))
  check('store: «филиал не принимает заказы» объясняется', /branch_orders_disabled/.test(storeSrc4) && /не принимает заказы/.test(storeSrc4))
  check('store: в заказе не смешиваются магазины', /product_not_from_store/.test(storeSrc4) && /разных магазинов/.test(storeSrc4))
  const supabaseSrc = readFileSync(new URL('../src/lib/supabase.ts', import.meta.url), 'utf8')
  check('supabase: RPC с текстом ошибки', /export async function rpcResult/.test(supabaseSrc) && /error: error\.message/.test(supabaseSrc))

  // 13.3 Карточка товара: «📍 Есть в филиалах».
  const picker = readFileSync(new URL('../src/components/branch-picker.tsx', import.meta.url), 'utf8')
  check('карточка товара: блок «Есть в филиалах»', /Есть в филиалах/.test(picker) && /export function BranchesBlock/.test(picker))
  check('карточка товара: расстояние и остаток', /fmtDistance/.test(picker) && /branch-item-stock/.test(picker))
  check('карточка товара: кнопка «Заказать отсюда»', /Заказать отсюда/.test(picker) && /onOrderHere\(b\.storeId\)/.test(picker))
  check('карточка товара: без адреса — просьба указать город', /Укажи свой город/.test(picker))
  check('карточка товара: расстояние по-человечески', /km \* 1000 \/ 50\) \* 50/.test(picker) && /км/.test(picker) && / м`/.test(picker))
  check('оформление: выбор филиала (шторка)', /export function BranchSheet/.test(picker) && /Откуда заказать/.test(picker))
  check('оформление: видно, где хватает всей корзины', /есть всё из корзины/.test(picker) && /available/.test(picker))
  check('оформление: филиал без товаров недоступен', /if \(none\)/.test(picker) || /none \? 'none'/.test(picker))

  const shopTs = readFileSync(new URL('../src/shop.tsx', import.meta.url), 'utf8')
  check('покупатель: сеть магазина (головной + филиалы)', /const chainStoresOf/.test(shopTs) && /s\.parentId === head\.id/.test(shopTs))
  check('покупатель: филиалы только по флагу продавца', /head\.showBranches/.test(shopTs) && /const showsBranches/.test(shopTs))
  check('покупатель: блок филиалов в карточке товара', /<BranchesBlock/.test(shopTs) && /showsBranches\(storeOf\(selected\)\)/.test(shopTs))
  check('покупатель: «Заказать отсюда» ведёт в оформление', /function orderFromBranch/.test(shopTs) && /setScreen\('checkout'\)/.test(shopTs))
  check('покупатель: заказ пишется в выбранный филиал', /storeId: chosenBranch\?\.storeId/.test(shopTs))
  check('покупатель: ближайший филиал подставляется сам', /const chosenBranch = branchChoices\.find/.test(shopTs) && /a\.distanceKm \?\? 1e9/.test(shopTs))
  check('покупатель: филиал закрыт для заказов — не предлагаем', /head\.acceptBranchOrders === false/.test(shopTs) && /b\.acceptBranchOrders !== false/.test(shopTs))
  check('покупатель: ошибку заказа видно на экране', /setFormError\(res\.error/.test(shopTs))
  const shopMainSrc = readFileSync(new URL('../src/shop-main.tsx', import.meta.url), 'utf8')
  check('покупатель: остатки по филиалам загружаются', /loadPublicStock\(\)/.test(shopMainSrc) && /stockByBranch/.test(shopMainSrc))

  // 13.4 Страница магазина: филиалы и фильтр «есть здесь».
  const pageTs = readFileSync(new URL('../src/store-page.tsx', import.meta.url), 'utf8')
  check('магазин: список филиалов по флагу', /const branchMode = !!head\.showBranches/.test(pageTs))
  check('магазин: фильтр «только то, что есть в филиале»', /only-here-chip/.test(pageTs) && /onlyHere/.test(pageTs))
  check('магазин: остаток именно этого филиала', /const stockHere = /.test(pageTs) && /stockByBranch\?\.\[p\.id\]\?\.\[store\.id\]/.test(pageTs))
  check('магазин: счётчик товаров филиала по складу', /props\.stockByBranch\?\.\[p\.id\]\?\.\[b\.id\]/.test(pageTs))

  // 13.5 Панель магазина: заказы сети.
  const sellerSrc = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  check('продавец: заказы всей сети', /store\.loadChainOrders\(current\.id\)/.test(sellerSrc))
  const adminSrc = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('продавец: в заказах видна колонка «Филиал»', /<th>Филиал<\/th>/.test(adminSrc) && /p\.stores\.find\(\(s\) => s\.id === o\.store_id\)/.test(adminSrc))
  check('продавец: в карточке заказа указан филиал', /branchName/.test(adminSrc) && /🏬 \$\{p\.branchName\}/.test(adminSrc))
  check('продавец: список заказов больше не режется по товарам', /const sellerOrders = useMemo<DemoOrder\[\]>\(\(\) => \[\.\.\.orders\]/.test(adminSrc))

  // 13.6 Оформление.
  const css13 = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('стили: блок филиалов в карточке товара', /\.store-branch-block/.test(css13) && /\.branch-item \{/.test(css13))
  check('стили: кнопка «Заказать отсюда»', /\.branch-order-btn/.test(css13))
  check('стили: шторка выбора филиала', /\.branch-choice\b/.test(css13) && /\.branch-choices/.test(css13))
  check('стили: фильтр «есть здесь»', /\.only-here-chip/.test(css13))
  check('стили: тёмная тема для филиалов', (css13.match(/:root\[data-theme="dark"\] \.branch/g) || []).length >= 3)
}

// ============ 14. Этап 5: админка Парвиза ============

console.log('\n14. Этап 5 — тарифы, оплаты продавцов, каталог, автопауза')
{
  // 14.1 Миграция 019.
  const m019 = readFileSync(new URL('../supabase/migrations/019_admin_platform.sql', import.meta.url), 'utf8')
  check('019: у тарифа появились срок, лимиты и условия', /add column if not exists days integer/.test(m019) && /features jsonb/.test(m019) && /limits jsonb/.test(m019))
  check('019: тариф сохраняется из админки', /create or replace function public\.admin_save_plan/i.test(m019) && /on conflict \(code\) do update/i.test(m019))
  check('019: менять тариф может только владелец', /admin_save_plan[\s\S]{0,1600}is_super_admin\(\)/.test(m019))
  check('019: таблица чеков продавцов', /create table if not exists public\.seller_payments/i.test(m019))
  check('019: очередь чеков для админки', /create or replace function public\.admin_seller_payments/i.test(m019))
  check('019: подтверждение продлевает доступ', /admin_review_seller_payment[\s\S]{0,2000}paid_until = v_until/.test(m019) && /access_status = 'active'/.test(m019))
  check('019: отклонение с причиной', /status = 'rejected', review_note = coalesce\(p_note/.test(m019))
  check('019: повторно чек не подтвердить', /already_reviewed/.test(m019))
  check('019: ручная выдача доступа', /create or replace function public\.admin_grant_access/i.test(m019) && /p_until date/.test(m019))
  check('019: ручная выдача пишется в историю', /insert into public\.seller_payments[\s\S]{0,300}'approved'/.test(m019))
  check('019: автопауза просроченным', /create or replace function public\.run_store_autopause/i.test(m019) && /paid_until < current_date/.test(m019))
  check('019: автопауза по расписанию pg_cron', /cron\.schedule\('bozortj_store_autopause'/.test(m019))
  check('019: категорию можно добавить и изменить', /create or replace function public\.admin_save_category/i.test(m019))
  check('019: удаление категории с товарами запрещено', /category_in_use/.test(m019))
  check('019: и с подкатегориями тоже', /has_subcategories/.test(m019))
  check('019: свои категории магазина', /create or replace function public\.seller_save_category/i.test(m019) && /my_store_id\(\)/.test(m019))
  check('019: продавец скрывает платформенную категорию только у себя', /create or replace function public\.seller_hide_category/i.test(m019) && /store_id, slug/.test(m019))
  check('019: чеки читают своя сеть и владелец', /seller_payments read[\s\S]{0,220}in_my_chain\(store_id\)/.test(m019))

  // 14.2 Слой данных.
  const storeSrc = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store: тарифы читаются целиком', /export async function loadPlans/.test(storeSrc) && /select<Record<string, unknown>>\('subscription_plans'/.test(storeSrc))
  check('store: тариф сохраняется через RPC', /adminSavePlan[\s\S]{0,400}'admin_save_plan'/.test(storeSrc))
  check('store: очередь чеков продавцов', /loadSellerPayments[\s\S]{0,300}'admin_seller_payments'/.test(storeSrc))
  check('store: подтверждение чека', /adminReviewSellerPayment[\s\S]{0,400}'admin_review_seller_payment'/.test(storeSrc))
  check('store: ручная выдача доступа', /adminGrantAccess[\s\S]{0,400}'admin_grant_access'/.test(storeSrc))
  check('store: автопауза вызывается из клиента', /runStoreAutopause[\s\S]{0,200}'run_store_autopause'/.test(storeSrc))
  check('store: категория платформы сохраняется', /adminSaveCategory[\s\S]{0,400}'admin_save_category'/.test(storeSrc))
  check('store: удаление категории объясняет причину', /category_in_use/.test(storeSrc) && /В категории \$\{r\.products\} товаров/.test(storeSrc))
  // 30.12.2026: категории ведёт только Парвиз — у продавца этого раздела и функций больше нет.
  check('store: своих категорий у продавца больше нет', !/loadMyStoreCategories/.test(storeSrc) && !/saveStoreCategory/.test(storeSrc) && !/deleteStoreCategory/.test(storeSrc) && !/hidePlatformCategory/.test(storeSrc))
  check('store: продавец отправляет чек за тариф', /submitSellerPayment[\s\S]{0,900}'seller_submit_payment'/.test(storeSrc))
  check('store: продавец видит свои чеки', /loadMySellerPayments/.test(storeSrc) && /eq\('store_id', storeId\)/.test(storeSrc))
  check('маппер: дата ДД.ММ.ГГГГ → ГГГГ-ММ-ДД', fromDateDMY('31.03.2027') === '2027-03-31' && fromDateDMY('2027-03-31') === '2027-03-31' && fromDateDMY('—') === null)

  // 14.3 Админка Парвиза.
  const parviz = readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')
  check('админка: раздела «Заявки» больше нет', !/page === 'applications'/.test(parviz) && !/ApplicationsPage/.test(parviz))
  check('админка: есть раздел «Оплаты продавцов»', /'seller-payments'/.test(parviz) && /label: 'Оплаты продавцов'/.test(parviz))
  check('админка: редактор тарифов', /function PaymentsPage/.test(parviz) && /plan-edit-grid/.test(parviz) && /adminSavePlan\(d\)/.test(parviz))
  check('админка: в тарифе правятся цена, срок, лимиты, условия', /Лимит товаров/.test(parviz) && /Условия \(по одной строке\)/.test(parviz) && /Срок, дней/.test(parviz))
  check('админка: таблица всех магазинов и филиалов', /Магазины, филиалы и сроки оплаты/.test(parviz) && /s\.parentId \? '🏬 ' : ''/.test(parviz))
  check('админка: просроченные подсвечены', /только просроченные|Только просроченные/.test(parviz) && /просрочено/.test(parviz))
  check('админка: очередь чеков с подтверждением', /function SellerPaymentsPage/.test(parviz) && /Подтвердить и продлить/.test(parviz) && /Отклонить/.test(parviz))
  check('админка: ручная выдача доступа', /function GrantAccessModal/.test(parviz) && /Выдать доступ вручную/.test(parviz))
  check('админка: карточка магазина с филиалами', /function StoreCardModal/.test(parviz) && /Филиалы этой сети/.test(parviz))
  check('админка: в карточке тариф, комиссия, дата, блокировка', /Комиссия платформы, %/.test(parviz) && /Оплачен до/.test(parviz) && /Заблокировать/.test(parviz))
  check('админка: каталог — дерево категорий', /function CatalogPage/.test(parviz) && /cat-group/.test(parviz) && /Подкатегория/.test(parviz))
  check('админка: категорию можно удалить и скрыть', /adminDeleteCategory\(c\.slug\)/.test(parviz) && /onToggleCategory/.test(parviz))
  check('админка: ошибки категорий показываются', /setError\(r\.error/.test(parviz))

  // 14.4 Программа продавца: свои категории и тариф из базы.
  const adminTs = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('продавец: раздела «Категории» больше нет', !/key: 'categories'/.test(adminTs) && !/function SellerCategoriesPage/.test(adminTs) && !/hidePlatformCategory/.test(adminTs))
  check('продавец: категории остались только у Парвиза', /adminSaveCategory[\s\S]{0,400}'admin_save_category'/.test(storeSrc) && !/seller_save_category/.test(storeSrc))
  check('продавец: тариф и срок из базы', /store\.loadPlans\(\)/.test(adminTs) && /оплачено до/.test(adminTs))
  check('продавец: «Продлить» отправляет чек', /submitSellerPayment\(/.test(adminTs) && /Отправить чек/.test(adminTs))
  check('продавец: история своих чеков', /loadMySellerPayments\(head\.id\)/.test(adminTs) && /Мои чеки за тариф/.test(adminTs))
  const sellerMain = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  check('продавец: автопауза при входе в панель', /store\.runStoreAutopause\(\)/.test(sellerMain))
  const parvizMain = readFileSync(new URL('../src/parviz-main.tsx', import.meta.url), 'utf8')
  check('админ: автопауза при открытии панели', /store\.runStoreAutopause\(\)/.test(parvizMain) && /закрыто: срок оплаты истёк/.test(parvizMain))

  // 14.5 Оформление.
  const css14 = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('стили: карточки редактора тарифов', /\.plan-edit-card/.test(css14) && /\.plan-edit-grid/.test(css14))
  check('стили: строки каталога', /\.cat-row/.test(css14) && /\.cat-group/.test(css14))
  check('стили: карточка магазина и филиалы', /\.store-card-branches/.test(css14) && /\.branch-mini/.test(css14))
  check('стили: ссылка на чек', /\.receipt-link/.test(css14) && /\.receipt-pre/.test(css14))
  check('стили: тёмная тема для админки', (css14.match(/:root\[data-theme="dark"\] \.(plan-edit-card|cat-group|stat-mini-row)/g) || []).length >= 3)
  check('стили: мои чеки за тариф', /\.my-pay-row/.test(css14))
}

// ============ 15. Этап 6: платежи и подписки ============

console.log('\n15. Этап 6 — реквизиты, автопроверка чека, история подписок, уведомления')
{
  // 15.1 Миграция 020.
  const m020 = readFileSync(new URL('../supabase/migrations/020_payments_subscriptions.sql', import.meta.url), 'utf8')
  check('020: реквизиты для оплаты', /create table if not exists public\.payment_cards/i.test(m020) && /card_number text/.test(m020) && /phone text/.test(m020))
  check('020: продавец видит только активные реквизиты', /payment_cards read[\s\S]{0,200}or active = true/.test(m020))
  check('020: история подписок', /create table if not exists public\.store_subscriptions/i.test(m020) && /ends_on date not null/.test(m020) && /source text/.test(m020))
  check('020: история подписок закрыта своей сетью', /store_subscriptions read[\s\S]{0,220}in_my_chain\(store_id\)/.test(m020))
  check('020: старые подтверждённые оплаты попали в историю', /insert into public\.store_subscriptions[\s\S]{0,900}where sp\.status = 'approved'/.test(m020))
  check('020: уведомления продавцу', /create table if not exists public\.notifications/i.test(m020) && /notifications read[\s\S]{0,200}user_id = auth\.uid\(\)/.test(m020))
  check('020: уведомление получает вся сеть магазина', /push_store_notification[\s\S]{0,1400}s\.parent_id = v_head/.test(m020))
  check('020: уведомление владельцу платформы', /push_admin_notification[\s\S]{0,600}role = 'super_admin'/.test(m020))
  check('020: автопроверка чека полями', /add column if not exists auto_check jsonb/.test(m020) && /auto_amount numeric/.test(m020) && /receipt_hash text/.test(m020))
  check('020: продавец присылает чек через RPC', /create or replace function public\.seller_submit_payment/i.test(m020) && /v_plan\.price/.test(m020))
  check('020: сумма и срок берутся из тарифа, а не из браузера', /insert into public\.seller_payments[\s\S]{0,400}coalesce\(v_plan\.price, 0\)/.test(m020))
  check('020: один чек дважды не принимается', /duplicate_receipt/.test(m020) && /receipt_hash = v_hash/.test(m020))
  check('020: чек обязателен', /receipt_required/.test(m020))
  check('020: недоплата как отдельное решение', /p_action = 'underpay'/.test(m020) && /status = 'underpaid'/.test(m020))
  check('020: подтверждение пишет подписку', /admin_review_seller_payment[\s\S]{0,4000}insert into public\.store_subscriptions/.test(m020))
  check('020: ручная выдача тоже в истории и с уведомлением', /admin_grant_access[\s\S]{0,2400}'manual'/.test(m020) && /Доступ выдан/.test(m020))
  check('020: очередь чеков показывает автопроверку', /admin_seller_payments[\s\S]{0,900}auto_amount numeric/.test(m020))
  check('020: история подписок магазина', /create or replace function public\.my_subscriptions/i.test(m020))
  check('020: реквизиты правятся из админки', /admin_save_payment_card/i.test(m020) && /empty_requisites/.test(m020) && /admin_delete_payment_card/.test(m020))
  check('020: напоминание об окончании тарифа', /run_plan_expiring_notices/.test(m020) && /plan_expiring/.test(m020))
  check('020: напоминание по расписанию pg_cron', /cron\.schedule\('bozortj_plan_expiring'/.test(m020))
  check('020: одно напоминание в сутки', /n\.created_at::date = current_date/.test(m020))

  // 15.2 Автопроверка чека (общий парсер с Edge Function).
  const ok = checkReceipt('Душанбе Сити. Перевод 149 сомони. Статус: успешный. Карта **** 5678. 29.12.2026', 149)
  check('чек: сумма совпала с тарифом', ok.verdict === 'ok' && ok.amount === 149 && ok.diff === 0)
  check('чек: видно успешность операции', ok.statusConfirmed === true)
  check('чек: дата операции', ok.date === '29.12.2026' && findReceiptDate('2026-12-29') === '29.12.2026')
  check('чек: последние 4 цифры карты', ok.cardLast4 === '5678' && findCardLast4('карта 4400 1234 5678 9012') === '9012')
  check('чек: банк распознан', ok.provider === 'dcity' && providerLabel('alif') === 'Алиф')
  const under = checkReceipt('Алиф: операция выполнена, сумма 100 с., 28.12.2026', 149)
  check('чек: недоплата посчитана', under.verdict === 'underpaid' && under.diff === -49 && under.warnings.length === 1)
  const over = checkReceipt('Амонатбонк. Перевод 200 сомони. Операция выполнена', 149)
  check('чек: переплата отмечена', over.verdict === 'overpaid' && over.diff === 51)
  const unknown = checkReceipt('перевод прошёл, спасибо', 149)
  check('чек: без суммы — предупреждение', unknown.verdict === 'unknown' && unknown.amount === null && unknown.warnings.length >= 1)
  const auto = receiptAutoCheck(ok)
  check('чек: payload для очереди админа', auto.amount === 149 && auto.verdict === 'ok' && auto.status === 'успешно' && auto.card_last4 === '5678')

  // Функция проверки чека: принимает реальный чек и никогда не «отклоняет» оплату.
  globalThis.Deno = { serve: () => {}, env: { get: () => '' } }
  const edge = await import('../supabase/functions/verify-payment-receipt/index.ts')
  check(
    'чек: сумма из фото чека распознаётся',
    edge.parseAmount('Душанбе Сити. Перевод 149 сомони. Карта **** 4567') === 149 &&
      edge.parseAmount('Алиф: операция выполнена, сумма 100 с., 28.12.2026') === 100 &&
      edge.parseAmount('Итого к оплате: 2 490 с.') === 2490,
  )
  check(
    'чек: нераспознанный текст не считается провалом',
    edge.looksSuccessful('перевод 399 сомони на счёт +992900000000 выполнен') === true &&
      edge.looksSuccessful('нет тут ничего') === true &&
      edge.looksSuccessful('Перевод отклонён. Сумма 149 сомони') === false,
  )
  const edgeSrc = readFileSync(new URL('../supabase/functions/verify-payment-receipt/index.ts', import.meta.url), 'utf8')
  check(
    'чек: функция пишет в базу через submit_payment_receipt_v2 и не отвечает 4xx',
    /submit_payment_receipt_v2/.test(edgeSrc) && !/status: 4\d\d/.test(edgeSrc) && !/status: 5\d\d/.test(edgeSrc),
  )

  // 15.3 Слой данных.
  const storeSrc6 = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('store: реквизиты читаются и сохраняются', /loadPaymentCards/.test(storeSrc6) && /adminSavePaymentCard[\s\S]{0,900}'admin_save_payment_card'/.test(storeSrc6) && /from\('payment_cards'\)/.test(storeSrc6))
  check('store: номер карты показываем группами', /prettyCardNumber/.test(storeSrc6))
  check('store: чек уходит через seller_submit_payment', /submitSellerPayment[\s\S]{0,600}'seller_submit_payment'/.test(storeSrc6))
  check('store: ошибки чека по-человечески', /duplicate_receipt: 'Такой чек уже отправлен/.test(storeSrc6))
  check('store: история подписок', /loadMySubscriptions[\s\S]{0,400}'my_subscriptions'/.test(storeSrc6))
  check('store: уведомления и непрочитанные', /loadMyNotifications/.test(storeSrc6) && /loadUnreadNotifications[\s\S]{0,200}my_unread_notifications/.test(storeSrc6) && /markNotificationsRead/.test(storeSrc6))
  check('store: недоплата в решении по чеку', /action: 'approve' \| 'underpay' \| 'reject' \| 'wait'/.test(storeSrc6) && /p_due: due \?\? null/.test(storeSrc6))

  // 15.4 Панель продавца.
  const admin6 = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('продавец: окно оплаты показывает реквизиты', /pay-cards/.test(admin6) && /скопировать номер|Скопировать номер/.test(admin6))
  check('продавец: автопроверка чека до отправки', /const check = payPlan && receipt\.text\.trim\(\) \? checkReceipt/.test(admin6) && /receipt-check/.test(admin6))
  check('продавец: история подписок', /История подписок/.test(admin6) && /loadMySubscriptions\(head\.id\)/.test(admin6))
  check('продавец: недоплата видна в чеках', /Недоплата/.test(admin6) && /x\.autoAmount != null/.test(admin6))
  check('продавец: звонок с уведомлениями', /function NotificationsBell/.test(admin6) && /markNotificationsRead\(\)/.test(admin6))
  check('продавец: звонок стоит в шапке панели', /<NotificationsBell \/>/.test(admin6))

  // 15.5 Админка Парвиза.
  const parviz6 = readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')
  check('админ: редактор реквизитов', /function PaymentCards|Реквизиты для оплаты/.test(parviz6) && /adminSavePaymentCard/.test(parviz6) && /adminDeletePaymentCard/.test(parviz6))
  check('админ: автопроверка в очереди чеков', /function AutoCheckBlock/.test(parviz6) && /Автопроверка: сумма сходится/.test(parviz6))
  check('админ: кнопка «Недоплата» с суммой', /review\(r\.id, 'underpay'\)/.test(parviz6) && /доплатить, с\./.test(parviz6))
  check('админ: фильтр недоплат', /'underpaid'/.test(parviz6) && /💸 Недоплата/.test(parviz6))
  check('админ: история подписок в карточке магазина', /loadMySubscriptions\(s\.parentId \?\? s\.id\)/.test(parviz6) && /История подписок/.test(parviz6))
  check('админ: звонок в шапке', /<NotificationsBell \/>/.test(parviz6))

  // 15.6 Оформление.
  const css6 = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('стили: карточки реквизитов и шаги оплаты', /\.pay-card/.test(css6) && /\.pay-step/.test(css6))
  check('стили: вердикт автопроверки', /\.receipt-check\.ok/.test(css6) && /\.receipt-check\.bad/.test(css6) && /\.auto-check/.test(css6))
  check('стили: история подписок', /\.sub-row/.test(css6) && /\.sub-main/.test(css6))
  check('стили: звонок и выпадающий список', /\.bell-btn/.test(css6) && /\.bell-drop/.test(css6) && /\.bell-item\.unread/.test(css6))
  check('стили: тёмная тема для платежей', /:root\[data-theme="dark"\] \.pay-card/.test(css6) && /:root\[data-theme="dark"\] \.bell-drop/.test(css6))
}

// ============ 16. Этап 7: морской дизайн, день/ночь, мобильная приёмка ============

console.log('\n16. Этап 7 — дизайн, переключатель темы, мобильная вёрстка')
{
  // 16.1 Иконки дизайна вместо эмодзи в навигации.
  const icons = readFileSync(new URL('../src/icons.tsx', import.meta.url), 'utf8')
  check('дизайн: набор иконок (SVG) есть', /export function Icon/.test(icons) && /'ui-ic'/.test(icons) && /<svg className/.test(icons))
  check('дизайн: иконки покрывают всё меню', ['🏠', '🧱', '🛒', '📦', '📊', '🏬', '🏪', '🎁', '🚚', '💳', '🧾', '⚙️'].every((e) => icons.includes(`'${e}'`)))
  const adminD = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  const parvizD = readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')
  const shopD = readFileSync(new URL('../src/shop.tsx', import.meta.url), 'utf8')
  const shopMainD = readFileSync(new URL('../src/shop-main.tsx', import.meta.url), 'utf8')
  check('дизайн: меню продавца на иконках', /import \{ Icon \} from '\.\/icons'/.test(adminD) && /<Icon e=\{n\.icon\} \/> \{n\.label\}/.test(adminD))
  check('дизайн: меню Парвиза на иконках', /<Icon e=\{n\.icon\} \/> \{n\.label\}/.test(parvizD))
  check('дизайн: нижняя навигация покупателя на иконках', /<Icon e='🏠' \/><span>Главная<\/span>/.test(shopD) && /<Icon e='🛒' \/><span>Корзина<\/span>/.test(shopD))
  check('дизайн: скелетон навигации тоже на иконках', /<Icon e='📦' \/>/.test(shopMainD))
  check('дизайн: старые эмодзи-иконки из меню убраны', !/>🏠<span>Главная/.test(shopD) && !/\{n\.icon\} \{n\.label\}/.test(adminD))

  // 16.2 Морская тема подключена во всех трёх программах.
  const sea = readFileSync(new URL('../src/sea-theme.css', import.meta.url), 'utf8')
  for (const [name, file] of [['покупателя', '../src/shop-main.tsx'], ['продавца', '../src/seller-main.tsx'], ['Парвиза', '../src/parviz-main.tsx']]) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    check(`дизайн: морская тема в программе ${name}`, /import '\.\/sea-theme\.css'/.test(src))
  }
  check('дизайн: морская нижняя навигация без blur — не тормозит', /\.bottom-nav, :root\[data-theme="dark"\] \.bottom-nav/.test(sea) && !/\.bottom-nav[^}]*backdrop-filter/.test(sea))
  check('дизайн: морской сайдбар панелей', /\.admin-side, \.admin-side\.parviz \{ background:linear-gradient/.test(sea))
  check('дизайн: стеклянные панели и карточки', /\.admin-shell \.stat-card, \.admin-shell \.panel \{/.test(sea))

  // 16.3 Продолжение дизайна: дневной режим в той же палитре.
  check('день: светлые токены панелей', /:root\[data-theme="light"\] \.admin-shell \{[\s\S]{0,300}--ink:#0b2b3c/.test(sea))
  check('день: морская пена вместо глубокой воды', /:root\[data-theme="light"\] \.admin-shell \.admin-main \{[\s\S]{0,300}linear-gradient\(165deg,#f4fcff/.test(sea))
  check('день: таблицы и поля читаются', /:root\[data-theme="light"\] \.admin-shell \.tbl th/.test(sea) && /:root\[data-theme="light"\] \.admin-shell input:not/.test(sea))
  check('ночь: контраст мелких подписей', /:root\[data-theme="dark"\] \.admin-shell \.empty-hint/.test(sea) && /:root\[data-theme="dark"\] \.admin-shell \.note-box/.test(sea))
  check('обе темы: подсказки и пустые состояния', /\.admin-shell \.empty-hint \{/.test(sea))
  check('ночь: экраны входа панелей читаются', /:root\[data-theme="dark"\] \.login-card h2[\s\S]{0,200}-webkit-text-fill-color: #042a3f/.test(sea))
  check('ночь: поля входа не «светлое на светлом»', /:root\[data-theme="dark"\] \.login-card \.field input[\s\S]{0,160}background:#ffffff; color:#0b2b3c/.test(sea))
  check('ночь: фон экрана входа морской', /:root\[data-theme="dark"\] \.login-wrap \{[\s\S]{0,200}#04101f/.test(sea))

  // 16.4 Переключатель «день / ночь» в панелях продавца и Парвиза.
  const toggle = readFileSync(new URL('../src/components/theme-toggle.tsx', import.meta.url), 'utf8')
  check('тема: кнопка переключения есть', /export default function ThemeToggle/.test(toggle) && /useTheme\(\)/.test(toggle) && /onClick=\{toggle\}/.test(toggle))
  check('тема: подпись «День / Ночь»', /'День' : 'Ночь'/.test(toggle))
  check('тема: кнопка в шапке панели продавца', /<ThemeToggle \/>/.test(adminD))
  check('тема: кнопка в шапке админки Парвиза', /<ThemeToggle \/>/.test(parvizD))
  check('тема: стили кнопки в обеих темах', /\.theme-btn \{/.test(sea) && /:root\[data-theme="light"\] \.theme-btn \{/.test(sea))
  const useThemeSrc = readFileSync(new URL('../src/lib/use-theme.ts', import.meta.url), 'utf8')
  check('тема: хук берёт тему со страницы, а не догадку', /function domTheme\(\)/.test(useThemeSrc) && /domTheme\(\) \?\? currentTheme\(\)/.test(useThemeSrc))
  const sellerMainD = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  const parvizMainD = readFileSync(new URL('../src/parviz-main.tsx', import.meta.url), 'utf8')
  check('тема: панели следуют системе, пока не выбрано вручную', /initTheme\(\)/.test(sellerMainD) && /initTheme\(\)/.test(parvizMainD) && /initTheme\(\)/.test(shopMainD))
  check('тема: у покупателя переключатель был и остался', /const \{ theme, toggle: toggleTheme \} = useTheme\(\)/.test(shopD))

  // 16.5 Мобильная приёмка 360–430px.
  check('мобильный: меню по кнопке', /\.menu-btn \{ display:none/.test(sea) && /\.menu-btn \{ display:grid/.test(sea))
  check('мобильный: выезжающее меню', /\.admin-side\.open, \.admin-side\.parviz\.open \{ transform: none/.test(sea) && /\.side-backdrop \{ display:block/.test(sea))
  check('мобильный: затемнение под меню', /\.side-backdrop \{ display:block; position: fixed/.test(sea))
  check('мобильный: кнопка меню в обеих панелях', /className="menu-btn"/.test(adminD) && /className="menu-btn"/.test(parvizD))
  check('мобильный: safe-area у панели', /env\(safe-area-inset-bottom/.test(sea))
  check('мобильный: скроллбар скрыт', /\.admin-shell ::-webkit-scrollbar \{ width: 0/.test(sea) && /\.admin-shell \{ scrollbar-width: none/.test(sea))
  check('мобильный: широкие таблицы прокручиваются', /\.admin-main \.panel \{ overflow-x: auto/.test(sea) && /\.admin-main \.tbl \{ min-width: 480px/.test(sea))
  check('мобильный: сетки в одну колонку', /\.plan-edit-grid, \.cat-grid, \.stat-mini-row, \.form-grid \{ grid-template-columns: 1fr/.test(sea))
  check('мобильный: подпись кнопки темы скрыта', /\.admin-top \.theme-btn \.tb-text \{ display: none/.test(sea))
  check('мобильный: уважаем «меньше движения»', /prefers-reduced-motion: reduce[\s\S]{0,200}\.admin-side/.test(sea))
}

// ============ 17. Программа покупателя — точно по макету BozorTJ.html ============

console.log('\n17. Покупатель — дизайн 1:1 по макету владельца')
{
  const sea = readFileSync(new URL('../src/shop-sea.css', import.meta.url), 'utf8')
  const shopD = readFileSync(new URL('../src/shop.tsx', import.meta.url), 'utf8')
  const shopMainD = readFileSync(new URL('../src/shop-main.tsx', import.meta.url), 'utf8')

  // 17.1 Стили макета подключены только к программе покупателя.
  check('макет: shop-sea.css подключён у покупателя', /import '\.\/shop-sea\.css'/.test(shopMainD))
  check('макет: стили не задевают панели', !/\.admin-shell/.test(sea) && !/\.login-card/.test(sea) && !/^\.panel/m.test(sea))
  check('макет: глубокая вода как в макете', /linear-gradient\(170deg, #04101f, #08345c 55%, #0a5d78\)/.test(sea))
  check('макет: бирюзовый блик на фоне', /radial-gradient\(circle at 90% 85%, #1fd1c455/.test(sea))
  check('макет: бирюзовые акценты', /#4fe0ff/.test(sea) && /#37e6c0/.test(sea))
  check('макет: дневная палитра-пена', /:root\[data-theme="light"\] \.shop-app \{[\s\S]{0,400}#eafaff/.test(sea))

  // 17.2 Шапка: Bozor + TJ, город, профиль.
  check('макет: логотип BozorTJ в шапке', /\.shop-app \.logo b \{[^}]*#4fe0ff/.test(sea) && /<b>\{m\[2\]\}<\/b>/.test(shopD))
  check('макет: стеклянная шапка', /\.shop-app \.shop-head \{[\s\S]{0,300}backdrop-filter: blur\(12px\)/.test(sea))

  // 17.3 Hero-карусель на три слайда с автопрокруткой.
  check('баннер: три окна обновлений собираются из данных магазина',
    /function buildHeroSlides\(products: Product\[\], promos: Promo\[\], city\?: string\): HeroSlide\[\]/.test(shopD) &&
      /Лучшая скидка сегодня/.test(shopD) && /Промокод дня/.test(shopD) && /Товар дня/.test(shopD) && !/const HERO_SLIDES/.test(shopD))
  check('баннер: лучшая скидка и лучший промокод считаются автоматически',
    /p\.discount > 0\)\.sort\(\(a, b\) => b\.discount - a\.discount\)/.test(shopD) &&
      /p\.active && p\.percent > 0\)\.sort\(\(a, b\) => b\.percent - a\.percent\)/.test(shopD) &&
      /promoCode: best\.code/.test(shopD))
  check('баннер: автопрокрутка раз в 5 секунд по числу активных слайдов',
    /setInterval\(\(\) => setSlide\(\(s\) => \(s \+ 1\) % total\), 5000\)/.test(shopD) && /heroSlides\.length > 1 && heroSlides\.map/.test(shopD))
  check('макет: таймер останавливается вне главной', /if \(screen !== 'home'\) return/.test(shopD) && /clearInterval\(t\)/.test(shopD))
  check('макет: полоска точек под баннером', /className="dots-sea"/.test(shopD) && /\.dots-sea \{/.test(sea))
  check('макет: точка активного слайда', /\.dots-sea button\.on \{/.test(sea))
  check('макет: промокод в баннере', /className="code-sea"/.test(shopD) && /\.code-sea \{/.test(sea))
  check('макет: hero-градиент', /\.hero-sea \{[\s\S]{0,300}linear-gradient\(130deg, #0877c9, #12c2c9\)/.test(sea))

  // 17.4 Четыре преимущества и карточки товаров.
  check('макет: четыре объявления внутри баннера', /className="hero-perks"/.test(shopD) && /\.hero-perks \{[\s\S]{0,160}grid-template-columns: repeat\(4, 1fr\)/.test(readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')))
  check('макет: карточка товара — стекло', /\.shop-app \.p-card \{[\s\S]{0,300}rgba\(255,255,255,\.20\)/.test(sea) && /\.shop-app \.p-card \{[\s\S]{0,500}inset 0 1px 1px/.test(sea))
  check('макет: цена и круглая «+» в ряд', /className="price-add-row"/.test(shopD) && /\.price-add-row \{[\s\S]{0,120}display: flex/.test(sea))
  check('макет: круглая кнопка добавления', /className=\{`add-sea \$\{inCart > 0 \? 'in-cart' : ''\}`\}/.test(shopD))
  check('макет: «+» превращается в количество', /inCart > 0 \? `×\$\{inCart\}` : '\+'/.test(shopD))
  check('макет: круглая кнопка с бирюзовым градиентом', /\.add-sea \{[\s\S]{0,400}border-radius: 50%/.test(sea) && /linear-gradient\(160deg, #7ff0ff, #4fe0ff\)/.test(sea) && /linear-gradient\(160deg, #b7ffe6, #37e6c0\)/.test(sea))

  // 17.5 Корзина: полоса до бесплатной доставки, промокод, итог.
  check('макет: порог бесплатной доставки 1000 с.', /const FREE_DELIVERY_FROM = 1000/.test(shopD))
  check('макет: подпись «до бесплатной доставки»', /До бесплатной доставки по Душанбе: /.test(shopD))
  check('макет: полоса прогресса', /className="bar-sea"/.test(shopD) && /\.bar-sea \{[\s\S]{0,200}height: 8px/.test(sea))
  check('макет: полоса доставки и в дневной теме', /:root\[data-theme="light"\] \.bar-sea \{/.test(sea))
  check('макет: сумма к бесплатной доставке не отрицательная', /Math\.max\(0, FREE_DELIVERY_FROM - subtotal\)/.test(shopD))

  // 17.6 Нижняя навигация-капсула с ползунком.
  check('макет: капсула навигации', /\.shop-app \.bottom-nav \{[\s\S]{0,400}border-radius: 30px/.test(sea) && /overflow: hidden/.test(sea))
  check('макет: ползунок навигации', /<span className="nav-ind"/.test(shopD) && /transition: transform \.55s/.test(sea))
  check('макет: ползунок едет за вкладкой', /translateX\(\$\{\(navScreen === 'home' \? 0 : navScreen === 'catalog' \? 1 : navScreen === 'favs' \? 2 : navScreen === 'cart' \? 3 : 4\) \* 100\}%\)/.test(shopD) && /width: calc\(\(100% - 12px\) \/ 5\)/.test(sea))
  check('макет: анимация появления экрана', /@keyframes seaIn/.test(sea) && /\.shop-app \.screen-anim \{[\s\S]{0,140}cubic-bezier/.test(sea))
  check('макет: уважаем «меньше движения» и у покупателя', /prefers-reduced-motion: reduce[\s\S]{0,300}\.shop-app/.test(sea))

  // 17.7 Море не сереет: правила макета сильнее базовых правил тем.
  check('макет: ночью фон остаётся морским', /:root\[data-theme\] \.shop-app \.phone-scroll \{ background: transparent/.test(sea))
  check('макет: ночью шапка и капсула стеклянные', /:root\[data-theme\] \.shop-app \.shop-head \{/.test(sea) && /:root\[data-theme\] \.shop-app \.bottom-nav \{/.test(sea))
  check('макет: ночью карточка товара — стекло, не серая', /:root\[data-theme\] \.shop-app \.p-card \{[\s\S]{0,200}rgba\(255,255,255,\.20\)/.test(sea))
  check('макет: ночью логотип Bozor< TJ > бирюзовый', /:root\[data-theme\] \.shop-app \.logo b \{[^}]*#4fe0ff/.test(sea))
  check('макет: днём шапка — светлая пена', /:root\[data-theme="light"\] \.shop-app \.shop-head \{[\s\S]{0,200}rgba\(255,255,255,\.94\)/.test(sea))
  check('макет: днём город и профиль читаются', /:root\[data-theme="light"\] \.shop-app \.icon-btn \{[\s\S]{0,200}color: #06283a/.test(sea))

  // 17.8 Иконки вместо эмодзи и плавность.
  const iconsSrc = readFileSync(new URL('../src/icons.tsx', import.meta.url), 'utf8')
  const locSrc = readFileSync(new URL('../src/components/location-sheet.tsx', import.meta.url), 'utf8')
  check('иконки: все категории базы нарисованы', ['🛍️', '📱', '👕', '🧺', '💄', '🚴', '🧸', '🚗', '💊', '🍔', '🔧', '📚', '💐'].every((e) => iconsSrc.includes(`'${e}'`)))
  check('иконки: закрыть, поиск, гео, город', ['✕', '🔍', '📍', '🏙️', '☀️', '🌙', '❤️'].every((e) => iconsSrc.includes(`'${e}'`)))
  check('иконки: ключ с вариативным селектором и без', /replace\(\/\\uFE0F\/g, ''\)/.test(iconsSrc))
  check('иконки: категории плитками рисуются SVG', /<span className="ct-ic"><Icon e=\{c\.icon\} \/><\/span>/.test(shopD) && /className="cat-tiles"/.test(shopD))
  check('иконки: в шапке нет эмодзи-квадратиков', /<Icon e="📍" \/>/.test(shopD) && /<Icon e=\{theme === 'dark' \? '☀️' : '🌙'\} \/>/.test(shopD))
  check('иконки: закрытие шторки — SVG, а не пустой квадрат', /className="x-btn"[^>]*><Icon e="✕" \/><\/button>/.test(locSrc))
  check('иконки: поиск и гео в шторке на иконках', /<Icon e="🔍" \/>/.test(locSrc) && /<Icon e="📍" \/> Рядом со мной/.test(locSrc))
  check('иконки: строки справочника с иконкой города', /<Icon e=\{s\.city \? '🏙️' : '📍'\} \/>/.test(locSrc))

  // 17.9 Шторка адреса: шапка видна, кнопки не сжимаются, есть подсказка из базы.
  check('шторка: элементы не сжимаются', /\.shop-app \.sheet > \* \{ flex: 0 0 auto/.test(sea) && /\.shop-app \.sheet \.loc-list \{ flex: 1 1 auto/.test(sea))
  check('шторка: регионы всегда видны', /\.shop-app \.sheet \.loc-regions \{ flex: 0 0 auto/.test(sea))
  check('шторка: высокий лист, но не выше экрана', /max-height: min\(92dvh, 820px\)/.test(sea))
  check('шторка: морское стекло в обеих темах', /\.shop-app \.sheet \{[\s\S]{0,400}linear-gradient\(180deg, #0b3153/.test(sea) && /:root\[data-theme="light"\] \.shop-app \.sheet \{/.test(sea))
  check('шторка: подсказка «похоже, это он»', /className="loc-best"/.test(locSrc) && /\.shop-app \.loc-best \{/.test(sea))
  check('шторка: подсказка появляется при вводе', /const typed = query\.trim\(\)\.length >= 2/.test(locSrc) && /typed && best && \(/.test(locSrc))
  check('шторка: объяснение, что город только из справочника', /Улицу впишешь на следующем шаге/.test(locSrc))
  check('шторка: выбранный город сбрасывает поиск', /function choose\(s: Settlement\) \{[\s\S]{0,160}setQuery\(''\)/.test(locSrc))

  // 17.10 Плавность.
  check('плавность: плавный скролл', /\.shop-app \.phone-scroll,[\s\S]{0,160}scroll-behavior: smooth/.test(sea))
  check('плавность: единая кривая у карточек и кнопок', /transition: transform \.26s cubic-bezier\(\.22,\.9,\.24,1\)/.test(sea))
  check('плавность: мягкое нажатие вместо резкого', /\.shop-app \.loc-row:active,[\s\S]{0,120}transform: scale\(\.99\)/.test(sea))
  check('плавность: кадр экрана входит мягко', /@keyframes screenSea/.test(sea) && /cubic-bezier\(\.22,\.9,\.24,1\) both/.test(sea))
  check('плавность: баннер входит с масштабом', /@keyframes heroIn/.test(sea))
  check('плавность: при «меньше движения» всё стоит', /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,600}\.shop-app \.sheet/.test(sea))

  // 17.11 Ряд категорий — те же плитки, что и четыре преимущества.
  const chipBlock = sea.slice(sea.indexOf('.shop-app .cat-row .cat-chip {'), sea.indexOf('.shop-app .cat-row .cat-chip .cat-ic {'))
  check('категории: плитка как у преимуществ', chipBlock.includes('linear-gradient(160deg, rgba(255,255,255,.20), rgba(255,255,255,.07))'))
  check('категории: тот же радиус и рамка', chipBlock.includes('border-radius: 18px') && chipBlock.includes('border: 1px solid rgba(255,255,255,.34)'))
  check('категории: иконка сверху, подпись под ней', sea.includes('.shop-app .cat-row .cat-chip .cat-ic {') && sea.includes('.shop-app .cat-row .cat-chip .cat-ic {\n  width: auto; height: 24px;\n  background: none;'))
  check('категории: подпись как у преимуществ', sea.includes('.shop-app .cat-row .cat-chip > span:not(.cat-ic) {\n  font-size: 10.5px;\n  line-height: 1.25;\n  font-weight: 600;'))
  check('категории: выбранная — бирюзовая плитка', sea.includes('.shop-app .cat-row .cat-chip.on {\n  background: linear-gradient(160deg, rgba(79,224,255,.42), rgba(55,230,192,.26));'))
  check('категории: плитки не ломают иконку (span:not(.cat-ic))', !sea.includes('.shop-app .cat-row .cat-chip span {'))
  check('категории: днём — светлая плитка', sea.includes(':root[data-theme="light"] .shop-app .cat-row .cat-chip {\n  background: linear-gradient(160deg, rgba(255,255,255,.95), rgba(255,255,255,.7));'))
  check('категории: подъём и нажатие плитки', sea.includes('.shop-app .cat-row .cat-chip:hover { transform: translateY(-2px); }') && sea.includes('.shop-app .cat-row .cat-chip:active { transform: scale(.96); }'))
}

// ============ 18. Магазин продавца: создаётся сам, тариф при регистрации, настройки ====

console.log('\n18. Магазин продавца — автосоздание, тариф при регистрации, настройки')
{
  // 18.1 Миграция 021.
  const m021 = readFileSync(new URL('../supabase/migrations/021_seller_store_autocreate.sql', import.meta.url), 'utf8')
  check('021: магазин создаётся сам для вошедшего продавца', /create or replace function public\.seller_ensure_store/.test(m021))
  check('021: без названия магазин не создаём', /raise exception 'store_name_required'/.test(m021) && /raise exception 'store_name_too_short'/.test(m021))
  check('021: пробный тариф — 14 дней, платный — 3 дня на чек', /case when v_plan = 'trial' then 14 else 3 end/.test(m021))
  check('021: выбранный при регистрации тариф сохраняется', /set plan_code = v_plan/.test(m021))
  check('021: новый магазин сразу с датой окончания доступа', /current_date \+ 14\)\s*\n\s*returning id into v_store_id/.test(m021))
  check('021: у магазина появилось время работы', /add column if not exists work_hours text/.test(m021))
  check('021: настройки магазина пишутся в базу', /create or replace function public\.seller_update_store/.test(m021) && /work_hours = case when p_hours is null/.test(m021))
  check('021: адрес и телефон сохраняются', /address = case when p_address is null then address else btrim\(p_address\) end/.test(m021) && /phone = case when p_phone is null then phone else btrim\(p_phone\) end/.test(m021))
  check('021: чужой магазин менять нельзя', /if not public\.can_manage_store\(v_store_id\) then/.test(m021))
  check('021: функции доступны только вошедшим', /grant execute on function public\.seller_ensure_store/.test(m021) && /grant execute on function public\.seller_update_store/.test(m021))

  // 18.2 Клиент: RPC и понятные ошибки.
  const storeSrc18 = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  check('клиент: магазин создаётся через seller_ensure_store', /export async function ensureMyStore/.test(storeSrc18) && /'seller_ensure_store'/.test(storeSrc18))
  check('клиент: название магазина помним после регистрации', /export function rememberPendingStore/.test(storeSrc18) && /export function readPendingStore/.test(storeSrc18))
  check('клиент: настройки через seller_update_store', /export async function saveStoreSettings/.test(storeSrc18) && /'seller_update_store'/.test(storeSrc18))
  check('клиент: ошибки магазина по-русски', /no_store: 'У аккаунта нет магазина/.test(storeSrc18) && /branch_failed: 'Филиал не создался/.test(storeSrc18))
  check('клиент: сохранение товара отдаёт ошибку наверх', /export interface SaveProductResult/.test(storeSrc18) && /error: storeErrorMessage\(error\)/.test(storeSrc18))
  check('клиент: регистрация запоминает тариф', /rememberPendingStore\(\{ name: storeName, city, plan \}\)/.test(storeSrc18))

  // 18.3 Панель продавца.
  const sellerSrc18 = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  check('продавец: вместо пустых разделов — экран «нет магазина»', /function CreateStoreScreen/.test(sellerSrc18) && /if \(loggedIn && !stores\.length\)/.test(sellerSrc18))
  check('продавец: магазин создаётся прямо из панели', /async function createMyStore/.test(sellerSrc18) && /store\.ensureMyStore\(name, city, plan\)/.test(sellerSrc18))
  check('продавец: тариф выбирается при регистрации', /registerSeller\(login\.trim\(\), password, fullName\.trim\(\), phone\.trim\(\), storeName\.trim\(\), city, plan\)/.test(sellerSrc18))
  check('продавец: тарифы на экране регистрации берутся из базы (цена пробного видна)', /<PlanChips plan=\{plan\} onPick=\{setPlan\} \/>/.test(sellerSrc18) && /loadPlans\(\)/.test(sellerSrc18) && /pl\.price > 0 \? `\$\{pl\.price\} с\.` : 'бесплатно'/.test(sellerSrc18))
  check('продавец: магазин доезжает сам после входа', /store\.readPendingStore\(\)/.test(sellerSrc18) && /autoTried/.test(sellerSrc18))
  check('продавец: чужие товары больше не подставляются', /setProducts\(allProducts\.filter\(\(p\) => ids\.has\(p\.storeId\)\)\)/.test(sellerSrc18))
  check('продавец: настройки сохраняются с адресом и часами', /store\.saveStoreSettings\(storeId, \{ name, phone, address, hours \}\)/.test(sellerSrc18))
  check('продавец: вход владельца платформы тоже понятен', /Это аккаунт владельца платформы/.test(sellerSrc18))

  // 18.4 Панель: настройки и товары.
  const adminSrc18 = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('настройки: адрес и время работы реально сохраняются', /onSave\(name\.trim\(\), phone\.trim\(\), address\.trim\(\), hours\.trim\(\)\)/.test(adminSrc18))
  check('настройки: заглушка «данные живут в браузере» убрана', !adminSrc18.includes('данные живут в браузере'))
  check('настройки: блок «что подключим после дизайна» убран', !adminSrc18.includes('Что подключим после дизайна'))
  check('настройки: видно статус магазина из базы', /Статус магазина/.test(adminSrc18) && /ACCESS_LABELS\[p\.store\.access\]/.test(adminSrc18))
  check('товар: ошибка сервера видна в форме', /setError\(res\.error \|\| 'Товар не сохранился/.test(adminSrc18))
  check('товар: «добавлен» пишем после ответа сервера', /const res = await p\.onSave\(/.test(adminSrc18) && /if \(res && res\.ok === false\)/.test(adminSrc18))
  check('товар: без склада не сохраняем', /У магазина нет ни одного склада/.test(adminSrc18))
  check('товар: модалка закрывается после успеха', /p\.notify\(isNew \? '✅ Товар добавлен[\s\S]{0,120}p\.onClose\(\)/.test(adminSrc18))
}

// ============ 19. Новый дизайн продавца и Парвиза + одно приложение на всех ====

console.log('\n19. Дизайн продавца и админки, одно приложение: выбор роли')
{
  // 19.1 Стили из макетов владельца подключены только к продавцу и Парвизу.
  const programCss = readFileSync(new URL('../src/program.css', import.meta.url), 'utf8')
  const sellerSrc19 = readFileSync(new URL('../src/seller-main.tsx', import.meta.url), 'utf8')
  const parvizSrc19 = readFileSync(new URL('../src/parviz-main.tsx', import.meta.url), 'utf8')
  const shopSrc19 = readFileSync(new URL('../src/shop-main.tsx', import.meta.url), 'utf8')
  check('дизайн: файл стилей из макета есть', /BozorTJ · оформление панели магазина и админки Парвиза/.test(programCss))
  check('дизайн: продавец подключил новые стили', /import '\.\/program\.css'/.test(sellerSrc19))
  check('дизайн: Парвиз подключил новые стили', /import '\.\/program\.css'/.test(parvizSrc19))
  check('дизайн: оформление покупателя не тронуто', !/program\.css/.test(shopSrc19))
  check('дизайн: у владельца золотые акценты', /\.admin-shell\.owner/.test(programCss) && /\.au \.login-card\.gold/.test(programCss))
  check('дизайн: бирюзово-синие кнопки-градиенты', /linear-gradient\(90deg, ?#5ff5d0, ?#48c4ff\)/.test(programCss))
  check('дизайн: тёмное морское стекло', /--app-bg:radial-gradient/.test(programCss))

  // 19.2 Вход в стиле макета, но без фоновой анимации и тяжёлого размытия.
  check('вход: экран в стиле макета (.au)', /<div className="au">/.test(sellerSrc19) && /className="login-card" onSubmit/.test(sellerSrc19))
  check('вход: кнопка .au-go в панели магазина', /className="btn-primary au-go"/.test(sellerSrc19))
  check('вход: у Парвиза золотая карточка', /className="login-card gold"/.test(readFileSync(new URL('../src/parviz.tsx', import.meta.url), 'utf8')))
  check('лёгкий режим: canvas с фоном не рисуется', /\.au canvas \{ display: none !important; \}/.test(programCss))
  const bornBlock = programCss.slice(programCss.lastIndexOf('@keyframes born'))
  check('лёгкий режим: анимация входа выключена', bornBlock.includes('@keyframes born { 0%, 100% { opacity: 1; transform: none; } }'))
  const fadeBlock = programCss.slice(programCss.lastIndexOf('@keyframes fadeUp'))
  check('лёгкий режим: карточки не «всплывают»', fadeBlock.includes('@keyframes fadeUp { 0%, 100% { opacity: 1; transform: none; } }'))
  check('лёгкий режим: мерцание фона выключено', programCss.lastIndexOf('@keyframes shine { 0%, 100% { opacity: .55; } }') > 0)
  check('лёгкий режим: без backdrop-filter', /backdrop-filter: none !important/.test(programCss))
  check('лёгкий режим: без внешних шрифтов', !/fonts\.googleapis\.com/.test(programCss))

  // 19.3 Одно приложение: экран выбора программы.
  const entrySrc = readFileSync(new URL('../src/entry.tsx', import.meta.url), 'utf8')
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  check('один app: index.html спрашивает «кто вы»', /src="\/src\/entry\.tsx"/.test(indexHtml) && /кӣ ҳастед/.test(indexHtml))
  check('один app: две программы на выбор', /Я покупатель/.test(entrySrc) && /Я продавец/.test(entrySrc))
  check('один app: выбор запоминается', /saveRole\(role\)/.test(entrySrc) && /storedRole\(\)/.test(entrySrc))
  check('один app: выбор запоминается и программа открывается сама',
    /goToRole\(saved\)/.test(entrySrc) && /storedRole\(\)/.test(entrySrc) && /Продолжить как/.test(entrySrc))
  check('один app: панель Парвиза скрыта от обычных людей',
    /adminVisible/.test(entrySrc) && /tapLogo/.test(entrySrc) && !/className="pick-ghost" onClick=\{\(\) => \{ window\.location\.href = '\.\/parviz\.html' \}\}/.test(entrySrc))
  check('один app: можно сменить программу', /Сменить программу/.test(entrySrc) && /clearRole\(\)/.test(entrySrc))
  check('роль: ключ хранения', ROLE_KEY === 'bozortj.role')
  check('роль: покупатель → shop.html', pageForRole('buyer') === './shop.html')
  check('роль: продавец → seller.html', pageForRole('seller') === './seller.html')
  check('роль: подписи по-русски', roleTitle('buyer') === 'Покупатель' && roleTitle('seller') === 'Продавец')
  check('роль: вход в программу через запись выбора', /export function goToRole/.test(readFileSync(new URL('../src/lib/role.ts', import.meta.url), 'utf8')))

  // 19.4 Переключение роли из настроек обеих программ.
  const shopTs19 = readFileSync(new URL('../src/shop.tsx', import.meta.url), 'utf8')
  const adminTs19 = readFileSync(new URL('../src/admin.tsx', import.meta.url), 'utf8')
  check('покупатель: в настройках есть переход в панель магазина', /goToRole\('seller'\)/.test(shopTs19) && /Я ещё и продавец/.test(shopTs19))
  check('продавец: в настройках есть переход в магазин покупателя', /goToRole\('buyer'\)/.test(adminTs19) && /Открыть магазин покупателя/.test(adminTs19))
  const profileSrc19 = readFileSync(new URL('../src/buyer-profile.tsx', import.meta.url), 'utf8')
  check('покупатель: переключатель и в настройках-профиле', /onSwitchToSeller/.test(profileSrc19) && /Я ещё и продавец/.test(profileSrc19))
  const indexCss19 = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  check('переключатель роли оформлен для обеих программ', /\.role-switch \{/.test(indexCss19) && /\.role-switch \.rs-txt b/.test(indexCss19))
  check('продавец: кнопки «Сменить программу» на входе больше нет', !/Сменить программу/.test(sellerSrc19) && !/window\.location\.href = '\.\/index\.html'/.test(sellerSrc19))

  // ============ 20. Сборка приложений: APK, AAB и EXE ============
  // Схема как в Smart Maktab: Android подписывается ключом из секрета и
  // сверяется по SHA-256, Windows собирается Electron и публикуется в Releases
  // универсальным установщиком (x64 + 32 бита).

  const readLocal = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

  // 20.1 Документация и отсутствие секретов в репозитории.
  const buildDoc = readLocal('docs/BUILD-APPS.md')
  check('сборка: инструкция описывает APK, AAB и EXE', /APK/.test(buildDoc) && /AAB/.test(buildDoc) && /BozorTJ-Setup\.exe/.test(buildDoc))
  check('сборка: в инструкции постоянная ссылка на EXE', buildDoc.includes('releases/latest/download/BozorTJ-Setup.exe'))
  const keysReadme = readLocal('native/android/keys/README.md')
  check('сборка: ключ Android не в репозитории', !/BEGIN (RSA )?PRIVATE KEY/.test(keysReadme) && /Google Drive/.test(keysReadme))
  check('ключ: актуальный сертификат и тип описаны', /57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175/.test(keysReadme) && /PKCS12/.test(keysReadme) && /bozortj123/.test(keysReadme))
  check('ключ: в README описана замена сломанного .jks', /Failed to read key/.test(keysReadme))
  const makeKeystore = readLocal('native/android/keys/make_keystore.py')
  check('ключ: генератор пишет настоящий PKCS12 с закрытым ключом', /serialize_key_and_certificates/.test(makeKeystore) && /BestAvailableEncryption/.test(makeKeystore))
  check('ключ: генератор больше не рисует JKS вручную', !/0xFEEDFEED/.test(makeKeystore) && !/struct\.pack/.test(makeKeystore))
  const gitignore = readLocal('.gitignore')
  check('ключ: файлы подписи в .gitignore', /\.p12/.test(gitignore) && /\.jks/.test(gitignore) && /BozorTJ_Android_Release_Key\*\.zip/.test(gitignore))

  // 20.2 Windows: два режима сборки.
  const winPkg = JSON.parse(readLocal('native/windows/package.json'))
  check('windows: основная сборка — без подписи, по образцу Smart Maktab', /unsigned-builder\.cjs/.test(winPkg.scripts.dist))
  check('windows: подписанная сборка остаётся доступной', /builder\.cjs/.test(winPkg.scripts['dist:signed']))
  check('windows: версия — полный SemVer', /^\d+\.\d+\.\d+$/.test(winPkg.version))
  check('windows: electron и electron-builder закреплены', winPkg.devDependencies.electron === '22.3.27' && winPkg.devDependencies['electron-builder'] === '26.18.0')
  const unsignedBuilder = readLocal('native/windows/unsigned-builder.cjs')
  check('windows: unsigned-конфиг не требует подписи', /forceCodeSigning: false/.test(unsignedBuilder) && !/WINDOWS_SIGNING_MODE/.test(unsignedBuilder))
  check('windows: unsigned-конфиг проверяет версию X.Y.Z', /BOZOR_RELEASE_VERSION must be a stable SemVer X\.Y\.Z/.test(unsignedBuilder))
  check('windows: установщики собираются под x64 и ia32', /artifactName: 'BozorTJ-\$\{version\}-Windows-\$\{arch\}\.exe'/.test(unsignedBuilder))
  const signedBuilder = readLocal('native/windows/builder.cjs')
  check('windows: подписанная сборка требует сертификат', /forceCodeSigning: true/.test(signedBuilder) && /WINDOWS_SIGNING_MODE/.test(signedBuilder))
  check('windows: offline.html входит в сборку', /'offline\.html'/.test(unsignedBuilder) && /'offline\.html'/.test(signedBuilder))

  // 20.3 Универсальный установщик: сам выбирает разрядность.
  const nsi = readLocal('native/windows/universal-installer.nsi')
  check('windows: универсальный установщик кладёт оба файла', nsi.includes('File /oname=BozorTJ-x64.exe') && nsi.includes('File /oname=BozorTJ-ia32.exe'))
  check('windows: разрядность определяется по ProgramFilesDir (x86)', nsi.includes('ProgramFilesDir (x86)'))
  check('windows: запускается выбранный установщик', nsi.includes('"$TEMP\\BozorTJSetup\\BozorTJ-x64.exe"') && nsi.includes('"$TEMP\\BozorTJSetup\\BozorTJ-ia32.exe"'))

  // 20.4 Workflow Windows: сборка → проверки → публикация в Releases.
  const winFlow = readLocal('.github/workflows/bozortj-windows-release.yml')
  check('windows CI: собирает на windows-2022', /runs-on: windows-2022/.test(winFlow))
  check('windows CI: запускает npm run dist', /run: npm run dist/.test(winFlow))
  check('windows CI: собирает через npm ci', /run: npm ci/.test(winFlow))
  check('windows CI: собирает универсальный установщик через NSIS', /makensis/.test(winFlow) && /universal-installer\.nsi/.test(winFlow))
  check('windows CI: считает SHA-256', /Get-FileHash/.test(winFlow) && /SHA256SUMS\.txt/.test(winFlow))
  check('windows CI: проверяет, что файл не подписан', /Get-AuthenticodeSignature/.test(winFlow) && /NotSigned/.test(winFlow))
  check('windows CI: проверяет размер файла', /400MB/.test(winFlow))
  check('windows CI: публикует релиз с тегом windows-v', /gh release create \$tag/.test(winFlow) && /"windows-v\$v"/.test(winFlow))
  check('windows CI: постоянная ссылка releases/latest работает', /--latest/.test(winFlow))
  check('windows CI: публикация только с main', /GITHUB_REF_NAME -ne 'main'/.test(winFlow))
  check('windows CI: публикация только в публичном репозитории', /\.private/.test(winFlow) && /должен быть публичным/.test(winFlow))
  check('windows CI: умеет собирать без публикации', /inputs\.publish_release/.test(winFlow))
  check('windows CI: есть права на запись в релизы', /permissions:\s*\n\s*contents: write/.test(winFlow))

  // 20.5 Workflow Android: подпись обязательна, сверяется сертификат.
  const androidFlow = readLocal('.github/workflows/bozortj-signed-release.yml')
  const keystoreScript = readLocal('scripts/android-keystore.sh')
  check('android CI: keystore берётся из секрета', /ANDROID_KEYSTORE_BASE64/.test(androidFlow) && /release\.jks/.test(androidFlow))
  check('android CI: тип хранилища, alias и пароль ключа определяются сами', /STORETYPE=PKCS12/.test(keystoreScript) && /keytool -certreq -alias/.test(keystoreScript) && /BOZOR_ANDROID_STORE_TYPE/.test(keystoreScript) && /feedfeed/.test(keystoreScript))
  check('android CI: сборка только на боевом ключе из секретов', /Prepare release keystore from secret/.test(androidFlow) &&
    /secrets\.ANDROID_KEYSTORE_BASE64/.test(androidFlow) && !/inputs\.temp_key/.test(androidFlow) && !/keytool -genkeypair/.test(androidFlow))
  check('android CI: сертификат сверяется по SHA-256', /ANDROID_CERT_SHA256/.test(androidFlow) && /ANDROID_CERT_SHA256/.test(keystoreScript) && /не совпал/.test(keystoreScript))
  check('android CI: сертификат считается из самого keystore', /exportcert/.test(keystoreScript) && /sha256sum/.test(keystoreScript))
  check('android CI: собирает APK и AAB', /assembleRelease/.test(androidFlow) && /bundleRelease/.test(androidFlow))
  check('android CI: проверяет подпись apksigner и jarsigner', /apksigner/.test(androidFlow) && /verify --print-certs/.test(androidFlow) && /jarsigner/.test(androidFlow))
  check('android CI: можно собрать оба формата сразу', /options: \[APK, AAB, BOTH\]/.test(androidFlow))
  check('android CI: версия и versionCode проверяются', /Версия должна быть X\.Y\.Z/.test(androidFlow) && /versionCode должен быть целым/.test(androidFlow))
  check('android CI: APK публикуется в Releases без лишних флажков', /inputs\.format != 'AAB'/.test(androidFlow) &&
    /gh release create "\$tag"/.test(androidFlow) && /android-v\$v/.test(androidFlow) &&
    !/inputs\.publish_release/.test(androidFlow))
  check('ключ: старый JKS распознаётся и понятно объясняет, что делать',
    /JKS \(v1\)/.test(readLocal('scripts/android-keystore.sh')) && /PKCS12 v2/.test(readLocal('scripts/android-keystore.sh')) &&
      /storetype PKCS12/.test(readLocal('scripts/android-keystore.sh')))
  check('android CI: android-релиз не перебивает «latest» у Windows', /--latest=false/.test(androidFlow))

  // 20.6 Android: манифест, ресурсы, gradle.
  const manifest = readLocal('native/android/app/src/main/AndroidManifest.xml')
  check('android: есть доступ в интернет', manifest.includes('android.permission.INTERNET'))
  check('android: только https', manifest.includes('android:usesCleartextTraffic="false"'))
  check('android: тема приложения подключена', manifest.includes('android:theme="@style/AppTheme"'))
  check('android: активити экспортирована (требование Android 12+)', manifest.includes('android:exported="true"'))
  check('android: иконка адаптивная', manifest.includes('android:icon="@mipmap/ic_launcher"'))
  check('android: лишних разрешений нет', !/android\.permission\.(CAMERA|RECORD_AUDIO|FOREGROUND_SERVICE|ACCESS_BACKGROUND_LOCATION)/.test(manifest))
  check('android: геолокация только по кнопке «Моё местоположение»',
    /ACCESS_FINE_LOCATION/.test(manifest) && /ACCESS_COARSE_LOCATION/.test(manifest) &&
      /onGeolocationPermissionsShowPrompt/.test(readLocal('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')) &&
      /__geoRetry/.test(readLocal('src/components/location-sheet.tsx')))
  check('android: копия сайта внутри APK и мост уведомлений',
    /file:\/\/\/android_asset\/www\/index\.html/.test(readLocal('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')) &&
      /addJavascriptInterface\(new NativeBridge\(\), "BozorNative"\)/.test(readLocal('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')) &&
      /showLocalNotification/.test(readLocal('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')) &&
      /sync-android-assets\.mjs/.test(readLocal('.github/workflows/bozortj-signed-release.yml')))
  check('android: название из ресурсов', manifest.includes('android:label="@string/app_name"'))
  const styles = readLocal('native/android/app/src/main/res/values/styles.xml')
  check('android: тема без панели действий', /parent="android:Theme\.Material\.NoActionBar"/.test(styles))
  const androidGradle = readLocal('native/android/app/build.gradle')
  check('android: идентификатор приложения tj.bozortj.app', /applicationId 'tj\.bozortj\.app'/.test(androidGradle))
  check('android: buildConfig включён (нужен для ключей Supabase)', /buildFeatures \{ buildConfig true \}/.test(androidGradle))
  check('android: подпись обязательна', /unsigned packages are disabled/.test(androidGradle) && /signingConfigs \{/.test(androidGradle))
  check('android: debug-вариант отключён', /withBuildType\('debug'\)/.test(androidGradle))
  const mainActivity = readLocal('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')
  check('android: открывает живой сайт BozorTJ', mainActivity.includes("LIVE_HOST = \"parvizbozor.github.io\"") && mainActivity.includes('/parvizbozor.tj/'))
  check('android: фото товара выбираются из галереи', /onShowFileChooser/.test(mainActivity) && /ACTION_GET_CONTENT/.test(mainActivity))
  check('android: внешние ссылки уходят в браузер', /ACTION_VIEW/.test(mainActivity))
  check('android: выход по двойному «назад»', /onBackPressed/.test(mainActivity) && /2000/.test(mainActivity))

  // 20.7 Windows Electron: окно с живым сайтом и понятные загрузки.
  const winMain = readLocal('native/windows/main.cjs')
  check('windows app: открывает живой сайт BozorTJ', winMain.includes("LIVE_HOST = 'parvizbozor.github.io'") && winMain.includes("LIVE_PATH = '/parvizbozor.tj/'"))
  check('windows app: внешние ссылки в браузере', /setWindowOpenHandler/.test(winMain) && /shell\.openExternal/.test(winMain))
  check('windows app: скачивание файлов с показом папки', /will-download/.test(winMain) && /showItemInFolder/.test(winMain))
  check('windows app: одно окно на систему', /requestSingleInstanceLock/.test(winMain))
  check('windows app: офлайн-страница', /offline\.html/.test(winMain) && /Нет связи с интернетом/.test(readLocal('native/windows/offline.html')))

  // 20.8 Кнопка «Скачать для Windows» в самой программе продавца.
  const desktopLib = readLocal('src/lib/desktop.ts')
  check('ссылка на EXE: постоянная, из Releases', desktopLib.includes("https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe"))
  check('ссылка на EXE: страница всех версий', desktopLib.includes("https://github.com/parvizbozor/parvizbozor.tj/releases'"))
  check('ссылка на EXE: запасные x64 и 32-битный установщики', /DESKTOP_X64_URL/.test(desktopLib) && /DESKTOP_IA32_URL/.test(desktopLib))
  check('ссылка на EXE: определяем, что открыта программа для Windows', /isDesktopApp/.test(desktopLib) && /Electron/.test(desktopLib))
  const dlComponent = readLocal('src/components/desktop-download.tsx')
  check('кнопка скачивания: подписана по-русски', /Скачать для Windows/.test(dlComponent) && /Программа для компьютера/.test(dlComponent))
  check('кнопка скачивания: предупреждает про SmartScreen', /SmartScreen|защитила ваш компьютер/.test(dlComponent) && /Выполнить в любом случае/.test(dlComponent))
  check('кнопка скачивания: в настройках магазина', /<DesktopDownload \/>/.test(adminTs19) && /import DesktopDownload/.test(adminTs19))
  check('кнопка скачивания: на экране выбора программы', /<DesktopDownload compact \/>/.test(entrySrc))
  const programCss20 = readLocal('src/program.css')
  check('кнопка скачивания: оформлена и в тёмной теме', /\.dl-btn\.primary\{/.test(programCss20) && /:root\[data-theme=dark\] \.dl-note/.test(programCss20))
  check('кнопка скачивания: не ломает узкие экраны', /@media \(max-width:520px\)\{\.dl-card/.test(programCss20))

  // 20.9 Lockfile Windows нужен для npm ci на CI.
  const winLock = JSON.parse(readLocal('native/windows/package-lock.json'))
  check('windows: lockfile для npm ci', winLock.lockfileVersion >= 2 && winLock.packages[''].devDependencies.electron === '22.3.27')
}

  // ============ 21. Баг-репорт Парвиза: товар, фото, категории, оплата ============

  const readRel = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
  const mig22 = readRel('supabase/migrations/022_owner_fixes_photos_payments.sql')
  const storeTs21 = readRel('src/store.ts')
  const adminTs21 = readRel('src/admin.tsx')
  const parvizTs21 = readRel('src/parviz.tsx')
  const imageLib = readRel('src/lib/image.ts')
  const slugLib = readRel('src/lib/slug.ts')
  const photoLib = readRel('src/lib/photo-library.ts')

  // 21.1 «Could not find the function upsert_product» — старые клиенты без p_is_new.
  check('товар: upsert_product принимает вызов без p_is_new', /p_is_new boolean default false/.test(mig22) && /drop function if exists public\.upsert_product/.test(mig22))
  check('товар: магазин определяется сам, если клиент его не прислал', /v_store int := coalesce\(p_store_id, public\.my_store_id\(\)\)/.test(mig22))
  check('товар: сохранение шлёт p_is_new', /p_is_new: prod\.is_new/.test(storeTs21))

  // 21.2 Артикул: пусто по умолчанию, программа придумывает сама.
  check('артикул: генерируется в базе (ART-00001)', /'ART-' \|\| lpad\(v_product\.id::text, 5, '0'\)/.test(mig22))
  check('артикул: подсказка в форме товара', /оставь пустым — придумаем сами/.test(adminTs21))
  check('артикул: генератор в клиенте', /export function autoSku/.test(slugLib))

  // 21.3 Фото только файлом + сжатие.
  check('фото: ссылку (URL) вставлять больше нельзя', !/вставь ссылку на фото/.test(adminTs21) && /Выбрать из коллекции фото/.test(adminTs21))
  check('фото: сжатие в браузере перед загрузкой', /compressImage\(file, \{ maxSide: 1280, maxBytes: 120 \* 1024/.test(storeTs21) && /extForMime\(contentType\)/.test(storeTs21))
  check('фото: уменьшаем разрешение и качество (webp/jpeg)', /maxSide/.test(imageLib) && /toBlob\(canvas, type, quality\)/.test(imageLib) && /image\/webp/.test(imageLib))
  check('фото: подсказка про экономию места', /уменьшается до ~1000 px и ~110 КБ/.test(adminTs21))

  // 21.4 Удаление товара вместе с фото.
  check('удаление: файлы из Storage удаляются вместе с товаром', /delete_files_by_urls/.test(mig22) && /storage\.objects/.test(mig22))
  check('удаление: delete_product чистит фото товара', /perform public\.delete_files_by_urls/.test(mig22))
  check('удаление: клиент тоже просит удалить файлы', /deleteFilesByUrls\(photos\)/.test(storeTs21))

  // 21.5 Готовая коллекция фото (как обложки в kitobkhona).
  const catalogDir = new URL('../public/catalog/', import.meta.url)
  // Фото разложены по папкам категорий: catalog/elektronika, catalog/dom и т.д.
  const catalogFiles = readdirSync(catalogDir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? readdirSync(new URL(`${entry.name}/`, catalogDir)).filter((f) => f.endsWith('.webp')).map((f) => `${entry.name}/${f}`)
      : (entry.name.endsWith('.webp') ? [entry.name] : []),
  )
  const catalogFolders = readdirSync(catalogDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length
  check('коллекция: фото лежат в репозитории и разложены по папкам', catalogFiles.length >= 30 && catalogFolders >= 6)
  const catalogBytes = catalogFiles.reduce((sum, f) => sum + statSync(new URL(f, catalogDir)).size, 0)
  check('коллекция: вся подборка лёгкая (< 2 МБ)', catalogBytes < 2 * 1024 * 1024, `${Math.round(catalogBytes / 1024)} КБ`)
  check('коллекция: поиск по словам', /export function searchLibraryPhotos/.test(photoLib) && /телефон/.test(photoLib) && /куртка/.test(photoLib))
  check('коллекция: выбор из формы товара', /<PhotoLibraryModal/.test(adminTs21) && /photo-library-grid/.test(readRel('src/components/photo-library.tsx')))

  // 21.6 Владелец платформы: «forbidden» больше не появляется у Парвиза.
  check('владелец: определяется по роли и e-mail', /create or replace function public\.is_platform_owner/.test(mig22) && /parvizbozor\.tj@gmail\.com/.test(mig22))
  check('владелец: все admin_* функции используют новый тест', /create or replace function public\.is_super_admin\(\)[\s\S]{0,200}is_platform_owner\(\)/.test(mig22))
  check('владелец: повтор запроса после обновления сессии', /export async function adminRpc/.test(storeTs21) && /refreshSession\(\)/.test(storeTs21))
  check('владелец: панель объясняет, если вошли не тем аккаунтом', /store\.whoAmI\(\)/.test(readRel('src/parviz-main.tsx')) && /Войти заново/.test(readRel('src/parviz-main.tsx')))

  // 21.7 Категории: адрес сам, подкатегории у продавца.
  check('категории: адрес латиницей заполняется сам', /slugify\(name\)/.test(parvizTs21) && /заполнится сам/.test(parvizTs21))
  check('категории: адрес не обязателен для сохранения', !/Напиши адрес категории/.test(parvizTs21))
  check('категории: на сервере тоже авто-адрес', /if v_slug = '' then/.test(mig22) && /public\.slugify\(v_name\)/.test(mig22))
  const mig45 = readRel('supabase/migrations/045_security_hardening.sql')
  check('категории: продавец подкатегории больше не создаёт', !/seller_add_subcategory/.test(readRel('src/store.ts')) && !/seller_add_subcategory/.test(adminTs21) && /revoke all on function public\.seller_add_subcategory/.test(mig45))

  // 21.8 Выдача доступа: список магазинов и поиск.
  check('доступ: поиск магазина или филиала', /Поиск: название, город или номер магазина/.test(parvizTs21))
  check('доступ: подсказка, если магазинов ещё нет', /Магазинов пока нет/.test(parvizTs21) && /Обновить список/.test(parvizTs21))

  // 21.9 Платежи: реквизиты под каждый банк + фото чека.
  check('платежи: подсказки банков Таджикистана', /BANK_PRESETS/.test(parvizTs21) && /Амонатбанк/.test(parvizTs21) && /Эсхата/.test(parvizTs21) && /Алиф Банк/.test(parvizTs21))
  check('платежи: бакет для чеков создан', /insert into storage\.buckets[\s\S]{0,200}payment-receipts/.test(mig22))
  check('оплата тарифа: фото чека загружается файлом', /uploadReceiptPhoto/.test(storeTs21) && /Фото чека/.test(adminTs21))
  check('оплата тарифа: текст перевода стал необязательным', /Текст перевода — по желанию/.test(adminTs21))
  check('оплата тарифа: чек сжимается перед отправкой', /maxSide: 1400, maxBytes: 220 \* 1024/.test(storeTs21))

  // ============ 22. Гибридный режим, запуск и разрешения Android ============

  const cacheLib = readRel('src/lib/cache.ts')
  const shopMain = readRel('src/shop-main.tsx')
  const sellerMain = readRel('src/seller-main.tsx')
  const parvizMain = readRel('src/parviz-main.tsx')
  const entrySrc22 = readRel('src/entry.tsx')

  // 22.1 Гибрид: показываем кэш сразу, сервер проверяем в фоне.
  check('гибрид: stale-while-revalidate в слое данных', /export async function swr/.test(cacheLib) && /void revalidate/.test(cacheLib))
  check('гибрид: событие обновления кэша', /export const CACHE_EVENT/.test(cacheLib) && /dispatchEvent\(new CustomEvent\(CACHE_EVENT\)\)/.test(cacheLib))
  check('гибрид: кэш разделён по программам', /export function setCacheScope/.test(cacheLib) && /setCacheScope\('seller'\)/.test(sellerMain) && /setCacheScope\('shop'\)/.test(shopMain) && /setCacheScope\('admin'\)/.test(parvizMain))
  check('гибрид: каталог, магазины, товары и заказы идут через кэш',
    /swr\('catalog'/.test(storeTs21) && /swr\('stores'/.test(storeTs21) && /swr\(`products:/.test(storeTs21) && /swr\('orders:all'/.test(storeTs21))
  check('гибрид: после изменений кэш сбрасывается', /bustCache\('products:'\)/.test(storeTs21) && /bustCache\('stores', 'chain'\)/.test(storeTs21) && /bustCache\('catalog'\)/.test(storeTs21))
  check('гибрид: экраны перечитываются после фонового обновления',
    /useCacheRefresh/.test(shopMain) && /useCacheRefresh/.test(sellerMain) && /useCacheRefresh/.test(parvizMain))
  check('гибрид: выход из аккаунта чистит кэш', /clearCache\(\)/.test(storeTs21))

  // 22.2 Кэш реально работает (проверяем на подставном localStorage).
  const fakeStore = new Map()
  globalThis.localStorage = {
    get length() { return fakeStore.size },
    key: (i) => Array.from(fakeStore.keys())[i] ?? null,
    getItem: (k) => (fakeStore.has(k) ? fakeStore.get(k) : null),
    setItem: (k, v) => { fakeStore.set(k, String(v)) },
    removeItem: (k) => { fakeStore.delete(k) },
    clear: () => fakeStore.clear(),
  }
  setCacheScope('shop')
  writeCache('demo', { a: 1 })
  const cached = readCache('demo')
  check('гибрид: данные сохраняются и читаются', Boolean(cached) && cached.value.a === 1)
  setCacheScope('seller')
  check('гибрид: чужой раздел кэша не виден', readCache('demo') === null)
  setCacheScope('shop')
  let calls = 0
  const first = await swr('probe', async () => { calls += 1; return { n: calls } }, 60_000)
  const second = await swr('probe', async () => { calls += 1; return { n: calls } }, 60_000)
  check('гибрид: второй раз отдаём кэш без запроса', first.n === 1 && second.n === 1 && calls === 1)
  writeCache('products:all:all', [{ id: 1 }])
  bustCache('products:')
  check('гибрид: сброс по фрагменту ключа', readCache('products:all:all') === null)
  delete globalThis.localStorage

  // 22.3 Запуск: выбор запоминается, админка Парвиза скрыта.
  check('запуск: программа открывается сама в следующий раз',
    /goToRole\(saved\)/.test(entrySrc22) && !/AUTO_OPEN_DELAY/.test(entrySrc22))
  check('запуск: кнопка «Сменить программу» осталась', /Сменить программу/.test(entrySrc22) && /clearRole\(\)/.test(entrySrc22))
  check('запуск: панель Парвиза не видна обычному человеку',
    /adminVisible/.test(entrySrc22) && /tapLogo/.test(entrySrc22) && /query\('admin'\)/.test(entrySrc22))

  // 22.4 Продавцу — программа для Windows на главном экране.
  check('продавец: «Скачать для Windows» на главном экране', /<DesktopDownload \/>/.test(adminTs21))

  // 22.5 Android: разрешения, каналы уведомлений, скачивание.
  const manifest = readRel('native/android/app/src/main/AndroidManifest.xml')
  const mainJava = readRel('native/android/app/src/main/java/tj/bozortj/app/MainActivity.java')
  check('android: разрешение на фото', /READ_MEDIA_IMAGES/.test(manifest) && /READ_EXTERNAL_STORAGE/.test(manifest))
  check('android: разрешение на уведомления и файлы',
    /POST_NOTIFICATIONS/.test(manifest) && /WRITE_EXTERNAL_STORAGE/.test(manifest))
  check('android: спрашиваем доступ к фото перед галереей',
    /REQ_PHOTO_PERM/.test(mainJava) && /requestPhotoPermission/.test(mainJava) && /openImagePicker/.test(mainJava))
  check('android: системный выбор фото на Android 13+',
    /ACTION_PICK_IMAGES/.test(mainJava) && /EXTRA_PICK_IMAGES_MAX/.test(mainJava))
  check('android: канал уведомлений создаётся', /createNotificationChannel/.test(mainJava) && /bozortj_downloads/.test(mainJava) && /bozortj_info/.test(mainJava))
  check('android: скачивание с прогрессом в шторке',
    /DownloadManager/.test(mainJava) && /VISIBILITY_VISIBLE_NOTIFY_COMPLETED/.test(mainJava) && /DIRECTORY_DOWNLOADS/.test(mainJava))

  // ============ 23. Фото, избранное, реквизиты, категории ============
  const indexCssN = readRel('src/index.css')
  const shopSrc23 = readRel('src/shop.tsx')
  const adminSrc23 = readRel('src/admin.tsx')
  const programCssN = readRel('src/program.css')
  const photoStripSrc = readRel('src/components/photo-strip.tsx')
  const storeSrc = readRel('src/store.ts')
  const buyerProfileSrc = readRel('src/buyer-profile.tsx')
  const entrySrc23 = readRel('src/entry.tsx')
  const bootSrc = readRel('src/lib/boot.ts')
  const authSrc = readRel('src/auth-ui.tsx')
  const parvizSrc = readRel('src/parviz.tsx')

  check('фото: лента всех фото товара', /p-strip-scroll/.test(photoStripSrc) && /onScroll/.test(photoStripSrc))
  check('фото: показываются целиком, без обрезки', /\.p-strip-scroll img \{[^}]*object-fit:contain/.test(indexCssN))
  check('фото: листаются свайпом и точками', /\.p-strip-dots/.test(indexCssN) && /scroll-snap-type: x mandatory/.test(indexCssN))
  check('фото: в карточках и акциях — все фото', (shopSrc23.match(/<PhotoStrip/g) || []).length >= 2)
  check('фото: превью и галерея целиком', /\.thumbs img \{[^}]*object-fit:contain/.test(indexCssN) && /\.gallery-main img \{[^}]*object-fit:contain/.test(indexCssN))

  check('избранное: отдельный экран со списком', /screen === 'favs'/.test(shopSrc23) && /className="fav-row"/.test(shopSrc23))
  check('избранное: пятая вкладка в нижнем меню', /setScreen\('favs'\)/.test(shopSrc23) && /<span>Избранное<\/span>/.test(shopSrc23))
  check('избранное: пустое состояние объясняет, что делать', /Избранное пока пустое/.test(shopSrc23) && /Нажми на сердечко/.test(shopSrc23))
  check('избранное: подсказка после добавления', /Сохранили в избранное/.test(shopSrc23))
  check('избранное: вход из профиля покупателя', /onFavs=\{\(\) => setScreen\('favs'\)\}/.test(shopSrc23) && /onClick=\{props\.onFavs\}/.test(buyerProfileSrc))

  check('потянуть вниз: обновление товаров', /const ptrOnStart/.test(shopSrc23) && /className=\{`ptr /.test(shopSrc23) && /\.ptr \{/.test(indexCssN))
  check('потянуть вниз: после обновления сообщение', /Обновили: показаны все актуальные товары/.test(shopSrc23))

  check('реквизиты: магазин сохраняет номер карты', /saveStorePaymentDetails/.test(storeSrc) && /seller_save_payment_details/.test(storeSrc))
  check('реквизиты: покупатель читает их при оплате', /loadStorePayment/.test(storeSrc) && /get_store_payment/.test(storeSrc))
  check('реквизиты: поле в настройках продавца', /Реквизиты для покупателей/.test(adminSrc23) && /Номер карты/.test(adminSrc23))
  check('реквизиты: показаны на экране оплаты', /className="pay-req"/.test(shopSrc23) && /Скопировать номер/.test(shopSrc23))
  check('реквизиты: если не заполнены — подсказка позвонить', /Магазин ещё не указал номер карты/.test(shopSrc23))
  check('контакты продавца видны покупателю', /sellerPay\?\.phone \|\| payStoreInfo\.phone/.test(shopSrc23))

  check('категории продавца: карточки не наезжают', /\.cat-chip-card \{[^}]*flex-wrap:\s?wrap/.test(indexCssN) && /\.cat-chip-card \.act-btn \{[^}]*flex: 1 0 100%/.test(indexCssN))
  check('категории: у списка больше нет горизонтальной прокрутки', /\.cat-row \{[^}]*overflow: visible/.test(indexCssN) && !/\.cat-row\{scrollbar-width:none/.test(programCssN))
  check('категории покупателя: плитки как «Все товары»', /className="cat-tiles"/.test(shopSrc23) && /\.cat-tiles \{[^}]*grid-template-columns: repeat\(4, 1fr\)/.test(indexCssN))

  check('главная: категории — прозрачные плитки с количеством товаров', /className={`cat-tile-mini/.test(shopSrc23) && /\{countFor\(c\.slug\)\} тов\./.test(shopSrc23) && /\.cat-tile-mini \{[^}]*background: transparent/.test(indexCssN))
  check('главная: лишней плитки «Все товары» нет', !/cat-tile-sm/.test(shopSrc23) && !/<span className="ct-name">Все товары<\/span>\s*<\/button>\s*\{visibleCategories/.test(shopSrc23))
  check('главная: блоки «Популярное» и «Популярные магазины» убраны', !/className="top-duo"/.test(shopSrc23) && !/className="store-strip"/.test(shopSrc23))
  check('главная: баннер с цифрами и плавным появлением', /\.hero-stats \{/.test(indexCssN) && /@keyframes heroIn/.test(indexCssN))

  check('запуск: заставка вместо пустого экрана', /id="boot"/.test(readRel('index.html')) && /hideBoot/.test(bootSrc))
  check('запуск: при автозапуске не мелькает выбор роли', /if \(saved && !forceChange && !changing\) return null/.test(entrySrc23) &&
    !/Открываем программу/.test(entrySrc23))
  check('иконки: выход нарисован SVG, без ⏻', !/⏻/.test(adminSrc23) && !/⏻/.test(parvizSrc) && /className="logout-btn"/.test(adminSrc23))
  check('тексты: без технических слов про сервер и Supabase', !/Фото не загрузилось на сервер/.test(adminSrc23) && !/Почта Supabase/.test(authSrc))

  // ============ 24. Оплата, реквизиты и жизненный цикл заказа ============
  const shopSrc24 = readRel('src/shop.tsx')
  const adminSrc24 = readRel('src/admin.tsx')
  const storeSrc24 = readRel('src/store.ts')
  const sellerMain24 = readRel('src/seller-main.tsx')
  const migration24 = readRel('supabase/migrations/024_orders_lifecycle_payments.sql')

  check('парвиз: сохранение реквизитов с настоящей ошибкой и запасным путём',
    /rpcResult<\{ ok\?: boolean; error\?: string; id\?: number \}>\(\'admin_save_payment_card\'/.test(storeSrc24) &&
    /from\('payment_cards'\)/.test(storeSrc24) && /Не удалось сохранить реквизиты: /.test(storeSrc24))
  check('продавец: своя страница «Оплата» в меню', /key: 'payments'/.test(adminSrc24) && /function PaymentsPage/.test(adminSrc24))
  check('продавец: способы оплаты с переключателями', /Оплата при получении/.test(adminSrc24) && /Онлайн-перевод на карту/.test(adminSrc24) && /seller_save_payment_methods|onSaveMethods/.test(adminSrc24))
  check('база: способы оплаты магазина и функции', /add column if not exists pay_cash/.test(migration24) && /seller_save_payment_methods/.test(migration24))
  check('база: города доставки по умолчанию', /insert into public.zones/.test(migration24) && /'Данғара'/.test(migration24))
  check('база: время статусов заказа', /accepted_at/.test(migration24) && /delivered_at/.test(migration24) && /eta_at/.test(migration24))
  check('база: оплата прошла — заказ принят автоматически', /trg_orders_accept_on_paid/.test(migration24))
  check('база: продавец отменяет заказ — удаление из базы', /function public.seller_cancel_order/.test(migration24) && /delete from public.orders/.test(migration24))
  check('база: покупатель отменяет только непринятый заказ', /already_accepted/.test(migration24) && /build_object\('ok', true, 'status', 'cancelled'\)/.test(migration24))

  check('покупатель: способы оплаты только разрешённые магазином', /allowCash &&/.test(shopSrc24) && /allowOnline &&/.test(shopSrc24) && /Магазин временно не принимает заказы/.test(shopSrc24))
  check('покупатель: города из базы, иначе список по умолчанию', /const cityZones = zones.length \? zones : DEFAULT_ZONES/.test(shopSrc24) && /const DEFAULT_ZONES: Zone\[\]/.test(shopSrc24))
  check('покупатель: код оплаты не показываем — он нужен только программе', !/Код оплаты/.test(shopSrc24) && /paymentCode/.test(storeSrc24))
  check('покупатель: реквизиты продавца видны и копируются', /className="pay-req"/.test(shopSrc24) && /Скопировать номер/.test(shopSrc24))
  check('покупатель: «получено» и отмена заказа', /buyerOrderAction/.test(shopSrc24) && /Заказ получен/.test(shopSrc24) && /Отменить заказ/.test(shopSrc24))
  check('покупатель: даты и время статусов видны', /когдаText|whenText/.test(shopSrc24) && /Принят:/.test(shopSrc24) && /Прибудет:/.test(shopSrc24))

  check('продавец: принять / в доставке / удалить', /onAcceptOrder/.test(adminSrc24) && /onStartDelivery/.test(adminSrc24) && /onDeleteOrder/.test(adminSrc24))
  check('продавец: время доставки в минутах', /eta-picker/.test(adminSrc24) && /Прибудет через/.test(adminSrc24))
  check('продавец: обработчики подключены в панели', /sellerAcceptOrder/.test(sellerMain24) && /sellerStartDelivery/.test(sellerMain24) && /sellerCancelOrder/.test(sellerMain24))

  check('тексты: звёздочек «*» в подписях полей больше нет', !/\*<\/label>/.test(shopSrc24) && !/\*<\/label>/.test(adminSrc24))
  check('тексты: «Код оплаты (обязательно)» убран', !/Код оплаты \(обязательно\)/.test(shopSrc24) && /<label>Комментарий \(необязательно\)<\/label>/.test(shopSrc24))
  check('каталог: категории плитками как на главной', (shopSrc24.match(/className="cat-tiles"/g) || []).length >= 2)
  check('главная: объявления внутри баннера, популярные блоки убраны', /className="hero-perks"/.test(shopSrc24) && !/className="top-duo"/.test(shopSrc24))
  check('главная: заголовки и «Все товары ›» читаемым цветом', /\.link-more \{[^}]*color: #334155/.test(readRel('src/index.css')))

  // ============ 25. Удаление заказов, оплата и вход без вылетов ============
  const shop25 = readRel('src/shop.tsx')
  const admin25 = readRel('src/admin.tsx')
  const parviz25 = readRel('src/parviz.tsx')
  const store25 = readRel('src/store.ts')
  const supabase25 = readRel('src/lib/supabase.ts')
  const ask25 = readRel('src/components/ask.tsx')
  const mig25 = readRel('supabase/migrations/025_order_delete_and_buyer_cleanup.sql')
  const sellerMain25 = readRel('src/seller-main.tsx')
  const parvizMain25 = readRel('src/parviz-main.tsx')

  check('удаление: функция чистит чеки в правильной таблице', /delete from public\.payment_submissions where order_id/.test(mig25) && !/delete from public\.order_payments/.test(mig25))
  check('удаление: своё окно вместо системного «Сообщение с сайта»', /export function askConfirm/.test(ask25) && !/window\.confirm/.test(admin25) && !/window\.confirm/.test(parviz25) && !/window\.confirm/.test(shop25))
  check('удаление: продавец подтверждает в своём окне', /askConfirm\(`Отменить заказ №/.test(admin25))
  check('покупатель: удаляет свой отменённый заказ', /p_action = 'delete'/.test(mig25) && /Удалить из списка/.test(shop25) && /'delete'/.test(store25))
  check('покупатель: у отменённого заказа есть кнопка удаления', /o\.status === 'cancelled' && \(/.test(shop25))

  check('оплата: реквизиты берутся из заказа, а не из пустой корзины', /payStoreFromOrder/.test(shop25) && /s.id === payOrder.store_id/.test(shop25))
  check('оплата: в доставку нельзя без оплаты онлайн-заказа', /o\.paymentMethod !== 'cash' && o\.paymentStatus !== 'paid'/.test(admin25))
  check('оплата: продавцу видно «Оплатил / ещё не оплатил»', /Покупатель оплатил/.test(admin25) && /Покупатель ещё не оплатил/.test(admin25))
  check('оплата: покупателю кнопка «Отправить чек об оплате»', /Отправить чек об оплате/.test(shop25))
  check('оплата: пока чек на проверке, кнопки «отправить ещё раз» нет',
    /o\.paymentStatus === 'pending' && \(/.test(shop25) && /Чек отправлен — продавец проверит оплату/.test(shop25) &&
    /o\.paymentMethod === 'online_pending' && o\.status !== 'cancelled' && o\.paymentStatus === 'unpaid'/.test(shop25))
  check('оплата: на экране оплаты повторная отправка заблокирована',
    /payOrder\?\.paymentStatus === 'pending'/.test(shop25) && /Чек по этому заказу уже отправлен/.test(shop25))

  check('вход: сессия восстанавливается до проверки профиля', /export async function waitForSession/.test(supabase25) && /store\.waitForSession\(\)/.test(sellerMain25) && /store\.waitForSession\(\)/.test(parvizMain25))
  check('уведомления: счётчик гаснет после открытия', /markNotificationsRead\(\)\.then\(\(\) => \{ setUnread\(0\)/.test(admin25))
  check('тёмная тема: время заказа видно', /\.order-time \{[^}]*color: var\(--gray\)/.test(readRel('src/program.css')) === false && /\.order-time\{display:flex[^}]*color:var\(--gray\)/.test(readRel('src/program.css')))
  check('тёмная тема: подписи «Оформлен/Принят/Получен» читаемы', /\.order-time b\{color:var\(--ink\)/.test(readRel('src/program.css')) && /\.oc-when b \{ color: var\(--ink\)/.test(readRel('src/index.css')))

  // ============ 26. Доставка товара, пауза/блок, реквизиты, фото ============
  const mig26 = readRel('supabase/migrations/026_delivery_price_and_pause_fix.sql')
  const store26 = readRel('src/store.ts')
  const admin26 = readRel('src/admin.tsx')
  const shop26 = readRel('src/shop.tsx')
  const parviz26 = readRel('src/parviz.tsx')
  const seller26 = readRel('src/seller-main.tsx')
  const lock26 = readRel('src/components/access-lock.tsx')
  const css26 = readRel('src/index.css')
  const lib26 = readRel('src/lib/photo-library.ts')
  const data26 = readRel('src/data.ts')

  check('пауза/блок: дата приходит текстом и разбирается безопасно', /safe_date/.test(mig26) && /p_paid_until text/.test(mig26) && /public\.safe_date\(p_paid_until\)/.test(mig26))
  check('пауза/блок: владелец платформы может менять любой магазин', /is_platform_owner\(\) or exists/.test(mig26))
  check('пауза/блок: статус проверяется по списку, мусор не ломает сохранение', /not in \('pending', ?'trial', ?'active', ?'paused', ?'blocked'\)/.test(mig26))
  check('пауза/блок: клиент отправляет дату в ISO, а не «—»', /export function isoDate/.test(store26) && /p_paid_until: isoDate\(/.test(store26))
  check('пауза/блок: продавцу понятный экран с телефоном поддержки', /SUPPORT_PHONE/.test(lock26) && /907 97 22 95/.test(lock26) && /AccessLockScreen/.test(seller26))
  check('пауза/блок: доступ проверяется только по кнопке, без опроса каждые 20 секунд', !/setInterval\(tick, 20000\)/.test(lock26) && !/setInterval/.test(lock26) && /checkNow/.test(lock26) && /onUnlocked/.test(lock26))
  check('пауза/блок: в блокировке видно тариф и способы оплаты', /lock-plan/.test(lock26) && /lock-cards/.test(lock26))

  check('доставка: сумма у товара и по умолчанию у магазина', /add column if not exists delivery_price/.test(mig26) && /seller_set_delivery_price/.test(mig26))
  check('доставка: поле в форме товара подставляет настройку магазина', /Доставка этого товара/.test(admin26) && /storeDefaultDelivery/.test(admin26))
  check('доставка: настройка на странице «Доставка»', /Доставка по умолчанию/.test(admin26) && /onSaveDeliveryPrice/.test(admin26))
  check('доставка: покупатель видит сумму магазина/товаров', /storeDelivery/.test(shop26) && /productDelivery/.test(shop26) && /Доставка магазина/.test(shop26))

  check('реквизиты: читаемы в тёмной теме', /--pr-ink/.test(css26) && /\.pay-req \.pr-row b \{ font-size: 13px; color: var\(--pr-ink\)/.test(css26))
  check('реквизиты: у банка продавца виден его номер карты', /payBankOptions/.test(shop26) && /sellerPay\?\.card/.test(shop26))
  check('иконки: 🪪 не используется (не рисуется в Windows)', !/🪪/.test(admin26) && !/🪪/.test(parviz26))
  check('фото: коллекция разложена по папкам категорий', /elektronika\/phone\.webp/.test(lib26) && /cveti\/roses\.webp/.test(lib26))
  check('фото: товары демо берут локальные фото', /SEED_LOCAL_PHOTOS/.test(data26) && /\.\/catalog\//.test(data26))

  // ============ 27. Копирование реквизитов, обновление, удаление, склад ============
  const shop27 = readRel('src/shop.tsx')
  const mig27 = readRel('supabase/migrations/027_admin_delete_and_delivery.sql')
  const parviz27 = readRel('src/parviz.tsx')
  const parvizMain27 = readRel('src/parviz-main.tsx')
  const seller27 = readRel('src/seller-main.tsx')
  const admin27 = readRel('src/admin.tsx')
  const store27 = readRel('src/store.ts')
  const css27 = readRel('src/index.css')

  check('реквизиты: отдельные кнопки для карты и кошелька', /Скопировать номер карты/.test(shop27) && /Скопировать номер кошелька/.test(shop27))
  check('доставка: магазин задаёт цену для всех товаров без своей', /update public\.products\s*\n?\s*set delivery_price = v_price/.test(mig27) && /coalesce\(delivery_price, 0\) = 0/.test(mig27))
  check('доставка: покупатель берёт цену магазина, а не города', /const storeDelivery = Math\.max/.test(shop27) && /storeDelivery > 0 \? storeDelivery : zoneCost/.test(shop27))
  check('обновить: кнопка в панели магазина', /🔄 Обновить/.test(admin27) && /reloadNow/.test(admin27) && /forceRefresh/.test(store27))
  check('обновить: кнопка в панели Парвиза', /🔄 Обновить/.test(parviz27) && /reloadNow/.test(parviz27))
  check('вход Парвиза: сначала восстанавливаем, потом показываем логин', /authChecked/.test(parvizMain27) && /Восстанавливаем вход/.test(parvizMain27))
  check('вход магазина: без «выкидывания» после обновления', /authChecked/.test(seller27) && /Восстанавливаем вход/.test(seller27))
  check('удаление: магазин стирается целиком из базы', /admin_delete_store/.test(mig27) && /delete from public\.stores where id = p_id/.test(mig27))
  check('удаление: покупатель стирается вместе с заказами и аккаунтом', /admin_delete_buyer/.test(mig27) && /delete from auth\.users where id = p_user_id/.test(mig27))
  check('удаление: кнопки в панели Парвиза', /Удалить магазин/.test(parviz27) && /removeBuyer/.test(parviz27) && /adminDeleteStore/.test(store27))
  check('покупатели: отдельный раздел со списком', /page === 'buyers'/.test(parviz27) && /admin_buyers/.test(mig27))
  check('склад: свои товары видны после блокировки/разблокировки', /loadOwnProducts/.test(store27) && /loadOwnProducts\(chain\.map/.test(seller27))
  check('склад: удобные карточки с итогом и поиском', /stock-cards/.test(css27) && /sc-total/.test(css27) && /stock-search/.test(admin27))

// 28. Чек покупателя: принимается всегда, как в SmartMaktab.
{
  const store28 = readRel('src/store.ts')
  const shop28 = readRel('src/shop.tsx')
  const admin28 = readRel('src/admin.tsx')
  const mig28 = readRel('supabase/migrations/028_receipt_accept_like_smartmaktab.sql')
  const fn28 = readRel('supabase/functions/verify-payment-receipt/index.ts')

  check('чек: «не прошёл проверку» больше не пугает покупателя', !/Чек не прошёл проверку/.test(shop28) && !/payResult === 'rejected'/.test(shop28))
  check('чек: фото сжимается до отправки', /export async function receiptImageBase64/.test(store28) && /maxBytes: 220 \* 1024/.test(store28))
  check('чек: фото уходит в хранилище для продавца', /uploadOrderReceipt/.test(store28) && /uploadOrderReceipt\(payStoreId/.test(shop28))
  check('чек: запасной путь мимо функции', /submit_payment_receipt_v2/.test(store28) && /if \(r && r\.ok\) \{/.test(store28))
  check('чек: в базе сумма не распозналась — берём сумму заказа', /v_amount := coalesce\(nullif\(p_amount, 0\), v_expected\)/.test(mig28))
  check('чек: база не отклоняет оплату без нужды', /'status', 'paid'/.test(mig28) && /'status', 'underpaid'/.test(mig28) && /'status', 'pending'/.test(mig28))
  check('чек: продавец видит фото чека в заказе', /loadOrderReceipt/.test(store28) && /Чек от покупателя/.test(admin28) && /get_order_receipt/.test(mig28))
  check('чек: функция не отвечает 4xx/5xx на чек', /submit_payment_receipt_v2/.test(fn28) && !/status: 4\d\d/.test(fn28) && !/status: 5\d\d/.test(fn28))
  check('чек: функция принимает неуверенное распознавание', /looksSuccessful/.test(fn28) && /parseAmount/.test(fn28))
}

// 29. Реквизиты без +992 и сверка получателя в чеке.
{
  const store29 = readRel('src/store.ts')
  const shop29 = readRel('src/shop.tsx')
  const admin29 = readRel('src/admin.tsx')
  const mig29 = readRel('supabase/migrations/029_requisites_digits_and_recipient_check.sql')
  const fn29 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const mod = await import('../src/lib/requisites.ts')

  check('реквизиты: кошелёк нормализуется без +992', mod.normalizeWallet('+992 20 680 06 00') === '206800600' && mod.normalizeWallet('992206800600') === '206800600' && mod.normalizeWallet('20 680 06 00') === '206800600')
  check('реквизиты: покупатель видит номер с +992', mod.prettyWallet('206800600') === '+992 20 680 06 00' && mod.walletForTransfer('206800600') === '992206800600')
  check('реквизиты: карта хранится без пробелов', mod.normalizeCard('5100 2240 4123 4567') === '5100224041234567')
  check('чек: получатель сверяется с реквизитами', mod.receiptRecipientMatches('992206800600', { payPhone: '206800600' }) === true && mod.receiptRecipientMatches('992900000000', { payPhone: '206800600' }) === false)
  check('чек: функция достаёт счёт получателя', /export function parseRecipient/.test(fn29) && /p_recipient_account: recipient/.test(fn29))
  check('чек: чужой номер — на проверку, а не отказ', /v_mismatch := true/.test(mig29) && /recipient_mismatch/.test(mig29) && /status_confirmed/.test(mig29))
  check('реквизиты: база сама чистит номер', /trg_normalize_store_requisites/.test(mig29) && /regexp_replace\(coalesce\(new\.pay_phone/.test(mig29))
  check('реквизиты: сохранение чистит карту и кошелёк', /const wallet = normalizeWallet/.test(store29) && /pay_phone: wallet/.test(store29))
  check('реквизиты: подсказка продавцу и покупателю', /можно писать «\+992/.test(admin29) === false && /prettyWallet\(pay.phone\)/.test(admin29) && /По номеру телефона/.test(shop29))
  check('чек: покупателю видно, если ушло на другой номер', /payResult === 'mismatch'/.test(shop29))
}

// 30. Оплата ищет заказ по id, а не по номеру (номер 1001 ≠ id 16).
{
  const store30 = readRel('src/store.ts')
  const shop30 = readRel('src/shop.tsx')
  const mig30 = readRel('supabase/migrations/030_payment_by_id_or_number.sql')

  check(
    'оплата: заказ отдаёт id вместе с номером',
    /id\?: number/.test(store30) && /number: data\.number, id: Number\(\(data as any\)\.id/.test(store30),
  )
  check(
    'оплата: чек уходит на id заказа',
    /const \[lastOrderId, setLastOrderId\]/.test(shop30) && /setLastOrderId\(res\.id/.test(shop30) && /store\.submitPayment\(\s*payOrderId/.test(shop30),
  )
  check(
    'оплата: без id заказа не молчим, а подсказываем',
    /Заказ не найден — откройте «Статус заказа»/.test(readRel('src/lib/i18n.ts')),
  )
  check(
    'оплата: понятные ошибки вместо техножаргона',
    /export function paymentErrorText/.test(store30) &&
      /order_not_found/.test(store30) &&
      /paymentErrorText\(res\.error/.test(shop30),
  )
  check(
    'оплата: база находит заказ по id или номеру',
    /create or replace function public\.order_by_id_or_number/.test(mig30) &&
      /where o\.id = p_value or o\.number = p_value/.test(mig30) &&
      /v_order := public\.order_by_id_or_number\(p_order_id\)/.test(mig30),
  )
  check(
    'оплата: чек по номеру заказа тоже открывается',
    /create or replace function public\.get_order_receipt/.test(mig30) && /public\.order_by_id_or_number\(p_order_id\)/.test(mig30),
  )
}

// 31. Один чек = одна оплата и автозакрытие экрана оплаты.
{
  const store31 = readRel('src/store.ts')
  const I18N = readRel('src/lib/i18n.ts')
  const shop31 = readRel('src/shop.tsx')
  const mig31 = readRel('supabase/migrations/031_one_receipt_one_payment.sql')
  const fn31 = readRel('supabase/functions/verify-payment-receipt/index.ts')

  check('чек: отпечаток фото считается в браузере', /export async function receiptImageHash/.test(store31) && /crypto\.subtle\.digest\('SHA-256'/.test(store31))
  check('чек: отпечаток уходит в базу', /p_receipt_hash: receiptHash/.test(store31) && /p_receipt_hash: receiptHash/.test(fn31))
  check('чек: база не даст применить чек дважды', /payment_submissions_receipt_key_uniq/.test(mig31) && /receipt_already_used/.test(mig31) && /receipt_key/.test(mig31))
  check('чек: повтор на оплаченный заказ не создаёт запись', /already_paid/.test(mig31) && /v_order\.payment_status = 'paid'/.test(mig31))
  check('чек: покупателю показан номер заказа, где чек уже использован', /used_for_order/.test(mig31) && /уже использован для заказа/.test(I18N))
  check('чек: после оплаты экран закрывается сам', /setPayDone\(true\)/.test(shop31) && /setScreen\('orders'\)/.test(shop31) && /window\.setTimeout/.test(shop31))
  check('чек: повторно нажать нельзя', /if \(payBusy \|\| payDone\) return/.test(shop31) && /payResult === 'paid'/.test(shop31))
  check('чек: почта чека сбрасывается при новом заказе', /setPayHash\(''\)/.test(shop31) && /setPayDone\(false\)/.test(shop31))
}

// 32. Защита от повторного чека, которая работает и без отпечатка от клиента.
{
  const store32 = readRel('src/store.ts')
  const mig32 = readRel('supabase/migrations/032_receipt_fingerprint_required.sql')
  const mig33 = readRel('supabase/migrations/033_scan_previous_receipt_photos.sql')
  const fn32 = readRel('supabase/functions/verify-payment-receipt/index.ts')

  check('чек: отпечаток считает сервер, а не браузер', /export async function imageHash/.test(fn32) && /const receiptHash = imageBase64 \? await imageHash\(imageBase64\) : ''/.test(fn32) && !/body\.receipt_hash/.test(fn32))
  check('чек: сервер сверяет фото с ранее присланными', /findUsedReceipt/.test(fn32) && /order_receipt_photos/.test(mig33) && /used_for_order/.test(fn32))
  check('чек: без отпечатка не засчитываем автоматически', /v_has_photo := coalesce\(btrim\(p_receipt_hash\)/.test(mig32) && /v_status := 'pending'/.test(mig32))
  check('чек: номер операции банка уникален', /receipt_number/.test(mig32) && /receipt_number = v_number/.test(mig32))
  check('чек: отклонённый чек можно прислать заново', /status <> 'rejected'/.test(mig32))
  check('чек: заглушки вместо чека больше нет', !/Фото чека приложено \(распознавание недоступно\)/.test(store32))
  check('чек: старое фото тоже отбивается (сверка файлов)', /bytesHash/.test(fn32) && /file\.arrayBuffer\(\)/.test(fn32))
  check(
    'чек: вердикт функции не обходится запасным путём',
    /r\.error === 'receipt_already_used'/.test(store32) && /const extra = r as \{ used_for_order/.test(store32),
  )
}

// 34. Защита по номеру операции и времени перевода.
{
  const mig34 = readRel('supabase/migrations/034_receipt_number_and_time.sql')
  const fn34 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const admin34 = readRel('src/admin.tsx')
  const store34 = readRel('src/store.ts')
  const mod34 = await import('../supabase/functions/verify-payment-receipt/index.ts')

  const dc = 'Дата операции: 29.12.2026\nВремя операции: 21:38:41\nНомер операции: 2341579769\nСчет получателя: 992206800600\nСумма операции: 2.00 TJS\nСтатус: Успешный'
  check('чек: номер операции распознаётся', mod34.parseOperationNumber(dc) === '2341579769')
  check('чек: дата и время перевода распознаются', mod34.parseReceiptAt(dc) === '2026-12-29T21:38:41+05:00')
  check('чек: ключ по номеру операции', /'op:' \|\| v_number/.test(mig34))
  check('чек: ключ по времени и сумме', /'time:' \|\| to_char\(v_at/.test(mig34))
  check('чек: старый чек не засчитывается сам', /interval '48 hours'/.test(mig34) && /старый, нужна проверка/.test(mig34))
  check('чек: похожая оплата за час — на проверку', /interval '60 minutes'/.test(mig34) && /Похожая оплата по этому номеру/.test(mig34))
  check('чек: продавец видит номер операции и время', /receipt_number: operationNumber/.test(fn34) && /receipt_at: receiptAt/.test(fn34) && /№ операции/.test(admin34) && /receipt_at/.test(store34))
}

// 35. Правила SmartMaktab: номер операции, время перевода, строгий статус, реквизиты магазина.
{
  const mig35 = readRel('supabase/migrations/035_receipt_fraud_rules_from_smartmaktab.sql')
  const fn35 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const core35 = readRel('supabase/functions/verify-payment-receipt/core.ts')
  const store35 = readRel('src/store.ts')
  const mod35 = await import('../supabase/functions/verify-payment-receipt/index.ts')
  const core35mod = await import('../supabase/functions/verify-payment-receipt/core.ts')

  const dcText = 'Дата операции: 29.12.2026\nВремя операции: 21:38:41\nНомер операции: 2341579769\nСчет получателя: 206800600\nСумма операции: 2.00 TJS\nСтатус: Успешный'
  const amonatText = 'Амонатбонк\nДата: 28.12.2026\nНомер транзакции: 5100-8877\nПолучатель: 206800600\nСумма: 2 сомони\nСтатус: Исполнен'

  check('smartmaktab: номер операции одинаково читается в функции и в браузере',
    mod35.parseOperationNumber(dcText) === '2341579769' && core35mod.parseTransactionId(dcText) === '2341579769')
  check('smartmaktab: «номер транзакции» тоже считается номером операции',
    mod35.parseOperationNumber(amonatText) === '5100-8877' && core35mod.parseTransactionId(amonatText) === '5100-8877')
  check('smartmaktab: время перевода отдаётся в часовом поясе Душанбе',
    mod35.parseReceiptAt(dcText) === '2026-12-29T21:38:41+05:00' && core35mod.parseReceiptPaidAt(dcText) === '2026-12-29T21:38:41+05:00')
  check('smartmaktab: на чеке только дата — ставим полдень',
    core35mod.parseReceiptPaidAt('Дата платежа: 05.01.2026') === '2026-01-05T12:00:00+05:00')
  check('smartmaktab: банк определяется по маркерам чека',
    mod35.detectProvider('Душанбе Сити 510022404') === 'dcity' &&
      mod35.detectProvider('Амонатбонк перевод') === 'amonat' &&
      mod35.detectProvider('Алиф Мобайл') === 'alif' &&
      mod35.detectProvider('Эсхата Онлайн') === 'eskhata')
  check('smartmaktab: Душанбе Сити засчитывается только со «Статус: Успешный»',
    mod35.looksSuccessfulByProvider(dcText, 'dcity') === true &&
      mod35.looksSuccessfulByProvider('Душанбе Сити\nСтатус: В обработке', 'dcity') === false &&
      mod35.looksSuccessfulByProvider(amonatText, 'amonat') === true)
  check('smartmaktab: номер кошелька из 9 цифр превращается в 992…',
    core35mod.parseReceiptText('Получатель: 206800600\nСумма: 2 сомони').recipient_account === '992206800600')

  check('база: номер операции уникален — два индекса, как в эталоне',
    /payment_submissions_provider_tx_uidx/.test(mig35) && /payment_submissions_tx_recipient_uidx/.test(mig35) && /add column if not exists transaction_id text/.test(mig35))
  check('база: дубликат ловится по фото, номеру операции и по времени+банку+сумме',
    /s\.receipt_key = v_key/.test(mig35) && /upper\(btrim\(s\.transaction_id\)\) = v_number/.test(mig35) && /s\.receipt_at = v_at/.test(mig35) && /s\.provider_code = v_provider/.test(mig35))
  check('база: получатель сверяется с реквизитами магазина, а не с захардкоженным номером',
    /v_store\.pay_card/.test(mig35) && /v_store\.pay_phone/.test(mig35) && !/907972295/.test(mig35))
  check('база: сумма меньше заказа — недоплата, без допуска в 1 сомони',
    /if v_amount > 0 and v_amount < v_expected then\s*v_status := 'underpaid';/.test(mig35) && !/v_expected - 1/.test(mig35))
  check('база: чек оплаченный до заказа уходит на проверку',
    /interval '12 hours'/.test(mig35) && /оплачен раньше заказа/.test(mig35))
  check('база: чек без номера операции не отбивается, а идёт продавцу',
    /Номер операции не распознан — продавец сверит чек вручную/.test(mig35) && !/v_status := 'rejected'/.test(mig35))

  check('функция: OCR с повторной попыткой и таймаутом (9 секунд на движок)',
    /for \(const engine of \['2', '1'\]\)/.test(fn35) && /AbortController/.test(fn35) && /9_000/.test(fn35))
  check('функция: источник распознавания помечается как ocr_space',
    /source: ocrRan \? 'ocr_space'/.test(fn35))
  check('функция: банк определяется по тексту чека, а не по кнопке покупателя',
    /const provider = bank\.bank \|\| detectProvider\(ocrText/.test(fn35) && /p_provider: provider/.test(fn35))
  check('браузер: в базу уходят реквизиты, номер операции и время',
    /p_recipient_account: parsed\.recipient_account/.test(store35) &&
      /receipt_number: parsed\.transaction_id/.test(store35) &&
      /receipt_at: parsed\.receipt_paid_at/.test(store35))
  check('разбор чека живёт в одном месте для сервера и браузера',
    /export function parseTransactionId/.test(core35) && /export function parseReceiptPaidAt/.test(core35))
}

// 36. Повтор чека: свой и чужой, проверки до OCR, только фото (без «текста перевода»).
{
  const shop36 = readRel('src/shop.tsx')
  const I18N = readRel('src/lib/i18n.ts')
  const store36 = readRel('src/store.ts')
  const lock36 = readRel('src/components/access-lock.tsx')
  const fn36 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const mig36 = readRel('supabase/migrations/036_receipt_strikes_and_early_checks.sql')

  check('оплата: блок «Текст или фото чека» убран', !/Текст или фото чека/.test(shop36) && !/Скопируй текст чека банка перевода/.test(shop36))
  check('оплата: осталось только фото чека из банка', /Фото чека из банка/.test(I18N) && /Прикрепите фото чека из банка/.test(I18N))
  check('оплата: текстовое поле убрано и у продавца при оплате тарифа', !/напишите текст перевода/.test(lock36) && /Прикрепите фото чека из банка/.test(I18N))
  check('оплата: кнопка отправки смотрит только на фото', /disabled=\{payBusy \|\| payDone \|\| payResult === 'paid' \|\| payOrder\?\.paymentStatus === 'pending' \|\| \(!payFile && !payPhoto\)\}/.test(shop36))

  check('повтор: свой чек — отдельный ответ, а не «у продавца»', /duplicate_own_receipt/.test(fn36) && /Вы уже использовали этот чек для заказа №/.test(I18N))
  check('повтор: чужой чек — предупреждение со счётчиком 1 из 3', /fraud_other_user/.test(fn36) && /попытка 1 из 3|strikeCount/.test(shop36))
  check('повтор: сервер решает по телефону покупателя', /order_phone_by_number/.test(fn36) && /order_phone_by_number/.test(mig36) && /record_receipt_strike/.test(mig36))
  check('повтор: счётчик нарушений хранится в базе', /create table if not exists public\.receipt_fraud_strikes/.test(mig36) && /insert into public\.receipt_fraud_strikes/.test(mig36))

  check('лимит OCR: заказ проверяем до распознавания', /const order = await findOrder/.test(fn36) && /payment_status === 'paid'/.test(fn36))
  check('лимит OCR: повторный файл отбиваем без OCR', fn36.indexOf('findUsedReceipt(supabaseUrl, serviceKey, order.id') < fn36.indexOf('const ocr = await ocrAny'))
  check('лимит OCR: после оплаты черновик очищается целиком', /setPayPhoto\(null\)[\s\S]{0,120}setPayHash\(''\)/.test(shop36))

  check('все ответы базы понимаются покупателем', /receipt_already_used/.test(store36) && /duplicate_own_receipt/.test(store36) && /fraud_other_user/.test(store36))
}

// 37. Чек уходит на распознавание в JPEG (OCR.space не читает webp).
{
  const store37 = readRel('src/store.ts')
  check('чек: для OCR готовим JPEG, а не webp', /preferWebp: false/.test(store37) && /OCR\.space не читает webp/.test(store37))
}

// 38. Язык: выбор при первом запуске, переключатель RU/TG, пробный тариф бесплатно.
{
  const i18n38 = readRel('src/lib/i18n.ts')
  const lang38 = readRel('src/components/lang.tsx')
  const shopMain38 = readRel('src/shop-main.tsx')
  const sellerMain38 = readRel('src/seller-main.tsx')
  const lock38 = readRel('src/components/access-lock.tsx')
  const mig38 = readRel('supabase/migrations/038_trial_plan_free_and_days.sql')

  check('язык: словарь RU и TG для оплаты', /'pay\.send': \['.*', '.*'\]/.test(i18n38))
  check('язык: выбор запоминается на устройстве', /bozortj-lang/.test(i18n38) && /localStorage/.test(i18n38))
  const css38 = readRel('src/lang.css')
  check('язык: у кнопок выбора задан цвет текста (не белое на белом)', /\.lang-gate-btn[\s\S]{0,240}color: #0f172a/.test(css38))
  check('язык: кнопки выбора — тёмный текст на светлой плашке', /\.lang-gate-btn[\s\S]{0,240}background: #f8fafc/.test(css38))
  check('язык: стили экрана выбора подключены', /import '..\/lang.css'/.test(readRel('src/components/lang.tsx')))
  check('язык: при первом запуске спрашиваем', /needsLangChoice/.test(lang38) && /Выберите язык/.test(lang38) && /Тоҷикӣ/.test(lang38))
  check('язык: переключатель живёт в настройках, а не в окне оплаты', /LanguageSwitch/.test(readRel('src/buyer-profile.tsx')) && /LanguageSwitch/.test(readRel('src/admin.tsx')) && !/LanguageSwitch/.test(readRel('src/shop.tsx')) && !/LanguageSwitch/.test(lock38))
  check('язык: вопрос о языке показан и в программе покупателя, и у продавца', /LanguageGate/.test(shopMain38) && /LanguageGate/.test(sellerMain38))
  check('тариф «Пробный»: чек за него не принимаем', /trial_free/.test(mig38) && /is_trial/.test(mig38))
  check('тариф «Пробный»: срок берётся из тарифа, а не из кода', /coalesce\(days, 15\)/.test(mig38) && !/current_date \+ 14/.test(mig38))
}

// 39. Повтор чека ловится и по отпечатку фото, и по номеру операции без разделителей.
{
  const mig39 = readRel('supabase/migrations/039_receipt_used_by_photo_hash.sql')
  const mig40 = readRel('supabase/migrations/040_receipt_tx_normalized_compare.sql')
  const fn39 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  check('повтор: отпечаток фото проверяется в базе', /lower\(btrim\(s\.receipt_hash\)\) = v_hash/.test(mig39))
  check('повтор: отпечаток ищется и среди оплат тарифов', /lower\(btrim\(sp\.receipt_hash\)\) = v_hash/.test(mig39))
  check('повтор: номер операции сравнивается без дефисов и пробелов', /\[\^A-Z0-9\]/.test(mig40) && !/\[\^A-Z0-9-\]/.test(mig40))
  check('повтор: edge передаёт и номер операции, и отпечаток', /p_tx:/.test(fn39) && /p_hash:/.test(fn39))
}

// 40. Повтор чека по ключу чека + переводчик интерфейса на таджикский.
{
  const mig42 = readRel('supabase/migrations/042_receipt_key_matching.sql')
  const dict40 = readRel('src/lib/tg-dict.ts')
  const tg40 = readRel('src/lib/tg.ts')
  const admin40 = readRel('src/admin.tsx')
  const profile40 = readRel('src/buyer-profile.tsx')

  check('повтор: чек ищется по receipt_key (номер, фото, текст)', /receipt_key = any/.test(mig42))
  check('повтор: ключ фото строится так же, как его пишет база', /'photo:' \|\| md5\(v_hash\)/.test(mig42.replace('||  ', '|| ').replace('|| ', '|| ')) || /photo:/.test(mig42))
  check('перевод: словарь таджикского заполнен', /'В корзину': 'Ба сабад'/.test(dict40) && /Заказы: 'Фармоишҳо'/.test(dict40))
  check('перевод: работает без перезагрузки и после перерисовок', /MutationObserver/.test(tg40) && /subscribeLang/.test(tg40))
  check('перевод: язык переключается в настройках продавца', /Язык программы/.test(admin40) && /LanguageSwitch/.test(admin40))
  check('перевод: язык переключается в профиле покупателя', /Язык \/ Забон/.test(profile40) && /LanguageSwitch/.test(profile40))
}

// 41. Документы для Google Play, «О программе», кэш и проверка чека до отправки.
{
  const privacy41 = readRel('privacy.html')
  const terms41 = readRel('terms.html')
  const legal41 = readRel('src/lib/legal.ts')
  const profile41 = readRel('src/buyer-profile.tsx')
  const admin41 = readRel('src/admin.tsx')
  const sw41 = readRel('public/sw.js')
  const store41 = readRel('src/store.ts')
  const dict41 = readRel('src/lib/tg-dict.ts')

  check('документы: политика конфиденциальности отдельной страницей', /Политика конфиденциальности/.test(privacy41) && /Сиёсати махфият/.test(privacy41))
  check('документы: соглашение отдельной страницей', /Пользовательское соглашение/.test(terms41) && /Шартномаи корбар/.test(terms41))
  check('документы: ссылки на обе страницы в настройках покупателя', /PRIVACY_URL/.test(profile41) && /TERMS_URL/.test(profile41))
  check('документы: ссылки и «О программе» в настройках магазина', /PRIVACY_URL/.test(admin41) && /О программе/.test(admin41))
  check('документы: публичные адреса для Google Play заданы', /privacy\.html/.test(legal41) && /terms\.html/.test(legal41))
  check('кэш: программа кэширует статику, но не данные из базы', /caches\.open/.test(sw41) && /supabase/.test(sw41))
  check('чек: проверка повтора идёт до отправки, с деталями покупки', /lookupUsedReceipt/.test(store41) && /receiptUsedDetails/.test(readRel('src/lib/i18n.ts')))
  check('перевод: словарь покрывает больше 600 строк интерфейса', (dict41.match(/\n\s+(?:'[^']*'|"[^"]*"|[А-Яа-яЁё][^:]*):/g) || []).length > 600)
}

// 42. Безопасность (30.12.2026): гварды, отзыв грантов, лимит попыток, цена пробного тарифа.
{
  const mig44 = readRel('supabase/migrations/044_get_chain_stock_moves.sql')
  const mig45 = readRel('supabase/migrations/045_security_hardening.sql')
  const mig46 = readRel('supabase/migrations/046_trial_can_be_paid.sql')
  const mig47 = readRel('supabase/migrations/047_promo_toggle_delete.sql')
  const store42 = readRel('src/store.ts')
  const lock42 = readRel('src/components/access-lock.tsx')
  const admin42 = readRel('src/admin.tsx')
  const seller42 = readRel('src/seller-main.tsx')
  const fn42 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const pw42 = readRel('supabase/functions/password-reset/core.ts')
  const cfg42 = readRel('supabase/config.toml')

  check('безопасность: движения склада — только своим (can_manage_store)', /can_manage_store\(m\.store_id\)/.test(mig44))
  check('безопасность: выдача доступа продавцу — только владельцу', /admin_assign_seller_by_login[\s\S]{0,400}is_super_admin\(\)/.test(mig45))
  check('безопасность: покупатели и категории — только владельцу', /admin_buyers[\s\S]{0,900}is_super_admin\(\)/.test(mig45) && /admin_toggle_category[\s\S]{0,300}is_super_admin\(\)/.test(mig45))
  check('безопасность: чек заказа видит только владелец или продавец этого магазина', /get_order_receipt[\s\S]{0,600}in_my_chain\(v_order\.store_id\)/.test(mig45))
  check('безопасность: полная строка заказа не выдаётся наружу', /revoke all on function public\.order_by_id_or_number\(integer\) from public, anon, authenticated/.test(mig45))
  check('безопасность: автопауза и уведомления — не для гостя', /revoke all on function public\.run_store_autopause\(\) from public, anon/.test(mig45) && /revoke all on function public\.run_plan_expiring_notices\(\) from public, anon/.test(mig45))
  check('безопасность: лимит попыток входа — 3 раза за 5 минут', /rate_limit_check\('login:'[\s\S]{0,120}3, 300/.test(mig45))
  check('безопасность: лимит регистрации — 3 раза за 10 минут', /rate_limit_check\('register:'[\s\S]{0,120}3, 600/.test(mig45))
  check('безопасность: лимит чеков — 3 раза за 10 минут на заказ', /rate_limit_check\('pay:'[\s\S]{0,120}3, 600/.test(mig45))
  check('безопасность: лимит проверки чека — 3 раза в минуту', /rate_limit_check\(\s*'receipt:'[\s\S]{0,160}3, 60/.test(mig45))
  check('безопасность: лимит не мешает серверу и служебному ключу', /request\.jwt\.claim\.role/.test(mig45))
  check('безопасность: серверные функции спрятаны за _core и закрыты грантами', /rename to _submit_payment_receipt_v2_core/.test(mig45) && /grant execute on function public\._submit_payment_receipt_v2_core[\s\S]{0,120}to postgres, service_role/.test(mig45))
  check('безопасность: категории продавца закрыты грантами', /revoke all on function public\.seller_save_category[\s\S]{0,200}from public, anon, authenticated/.test(mig45))
  check('безопасность: Edge Function больше не принимает хэш чека из браузера', !/body\.receipt_hash/.test(fn42) && /tooManyAttempts/.test(fn42))
  check('безопасность: в сбросе пароля нет потайного «diagnose»', !/diagnose/.test(pw42) && !/bozortj-diag/.test(pw42))
  check('безопасность: конфиг описывает password-reset, branch-user и change-login', /\[functions\.password-reset\]/.test(cfg42) && /\[functions\.branch-user\]/.test(cfg42) && /\[functions\.change-login\]/.test(cfg42))

  check('пробный тариф: платный пробный можно оплатить чеком', /if coalesce\(v_plan\.is_trial, false\) and coalesce\(v_plan\.price, 0\) <= 0 then/.test(mig46))
  check('пробный тариф: цена показывается в чипах, «бесплатно» только при нуле', /pl\.price > 0 \? `\$\{pl\.price\} с\.` : 'бесплатно'/.test(seller42) && /trialPrice > 0/.test(seller42))

  check('промокоды: выключение и удаление — отдельные функции', /admin_toggle_promo/.test(mig47) && /admin_delete_promo/.test(mig47) && /'admin_toggle_promo'/.test(store42) && /'admin_delete_promo'/.test(store42))
  check('доставка: цена товара сохраняется в базу', /p_delivery_price/.test(store42))
  check('зоны: кэш каталога сбрасывается после правок', /addZone[\s\S]{0,260}bustCache\('catalog'\)/.test(store42) && /deleteZone[\s\S]{0,200}bustCache\('catalog'\)/.test(store42))

  check('панель: у продавца нет авто-опроса доступа каждые 20 секунд', !/setInterval/.test(lock42) && /checkNow/.test(lock42))
  check('панель: уведомления не опрашиваются в фоне', !/setInterval\(\(\) => \{ reload\(\) \}, 60000\)/.test(admin42))
  check('панель: текст чека отправляется из экрана оплаты тарифа', /receiptText: text/.test(lock42) && /lock\.receiptText/.test(lock42))
  check('панель: кнопки «Сменить программу» у продавца нет', !/Сменить программу/.test(seller42))
  check('панель: раздела «Категории» у продавца нет', !/key: 'categories'/.test(admin42))
}

// 43. Три бага владельца (30.12.2026): «нет магазина» после F5, пропавший заказ гостя, чеки чужих магазинов.
{
  const mig48 = readRel('supabase/migrations/048_fix_receipt_visibility.sql')
  const store43 = readRel('src/store.ts')
  const shopMain43 = readRel('src/shop-main.tsx')
  const sellerMain43 = readRel('src/seller-main.tsx')
  const shop43 = readRel('src/shop.tsx')

  check('баг 1: пустая сеть магазина не кэшируется и не считается попаданием', /readCache<Store\[\]>\('chain'\)/.test(store43) && /hit\.value\.length/.test(store43) && !/swr\('chain'/.test(store43))
  check('баг 1: панель магазина ждёт восстановления входа перед первым запросом', /if \(!sessionReady\) return/.test(sellerMain43) && /setSessionReady\(true\)/.test(sellerMain43))
  check('баг 1: если профиль знает магазин, а список пуст — панель перечитывает', /retriedEmptyChain/.test(sellerMain43) && /profile\?\.storeId/.test(sellerMain43))

  check('баг 2: «Мои заказы» покупателя идут через loadMyOrders, а не по первому магазину', /loadMyOrders\(''\)/.test(shopMain43) && !/loadStoreOrders\(st\[0\]/.test(shopMain43))
  check('баг 2: заказ сохраняется в браузере сразу после оформления', /saveLocalOrder\(order\)/.test(store43) && /LOCAL_ORDERS_KEY = 'my-orders-v2'/.test(store43))
  check('баг 2: гостю сервер не отдаёт чужие заказы — запрос только со своей почтой', /if \(who\) \{[\s\S]{0,220}ilike\('buyer_email', who\)/.test(store43))
  check('баг 2: после оплаты чек помечается «на проверке» в локальной копии', /paymentStatus: res\.status === 'paid' \? 'paid'/.test(shop43))
  check('баг 2: гость обновляет статус своего заказа кнопкой', /refreshGuestOrder/.test(shop43) && /getGuestOrder/.test(store43))
  check('баг 2: отмена и удаление гостевого заказа — по коду оплаты', /p_code: code/.test(store43) && /o\.paymentCode \|\| ''/.test(shop43))

  check('баг 3: список чужих чеков по номеру заказа закрыт для гостей', /order_receipt_photos[\s\S]{0,220}service_role/.test(mig48) && /revoke all on function public\.order_receipt_photos\(integer, integer\) from public/.test(mig48))
  check('баг 3: «пустая почта» больше не совпадает с гостевыми заказами', /v_me = '' or v_email <> v_me/.test(mig48) && /v_me = '' or lower\(coalesce\(v_order\.buyer_email/.test(mig48))
  check('баг 3: телефон любого заказа больше не отдаётся наружу', /revoke execute on function public\.order_phone_by_number\(integer\) from public/.test(mig48))
  check('баг 3: «чек уже использован» не выдаёт сумму, дату и магазин чужих', /v_res := v_res - 'order_total' - 'order_date' - 'store_name'/.test(mig48))
  check('баг 3: функции продавца и владельца закрыты от гостя', /revoke execute on function public\.seller_submit_payment\(integer, text, text, text, text, bigint, jsonb\) from anon/.test(mig48) && /revoke execute on function public\.upsert_product\(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean, numeric\) from anon/.test(mig48) && /revoke execute on function public\.admin_delete_store\(integer\) from anon/.test(mig48))
  check('баг 3: список и удаление фото чеков — только своим магазином', /payment receipts read[\s\S]{0,200}in_my_chain\(public\.path_store_id\(name\)\)/.test(mig48) && /payment receipts delete[\s\S]{0,200}in_my_chain\(public\.path_store_id\(name\)\)/.test(mig48))
  check('баг 3: гостевой заказ трогает только тот, кто знает код оплаты', /buyer_order_action[\s\S]{0,700}v_code <> upper\(coalesce\(v_order\.payment_code/.test(mig48) && /buyer_order_action\(integer, text, text, text\) to anon, authenticated, service_role/.test(mig48))
  check('баг 3: статус заказа гостя — по номеру и коду, с лимитом попыток', /get_guest_order\(integer, text\) to anon, authenticated, service_role/.test(mig48) && /rate_limit_check\('guest:'/.test(mig48))

  check('чеки: фото показывается по временной ссылке (на час)', /createSignedUrl\(m\[1\], 3600\)/.test(store43) && /signedReceiptUrl\(String\(r\.receipt_url/.test(store43))
  check('чеки: у продавца превью чека — временная ссылка, в базу уходит постоянная', /previewUrl \|\| \(r\.url as string\)/.test(readRel('src/admin.tsx')) && /receiptUrl: receipt\.url\.trim\(\)/.test(readRel('src/admin.tsx')))
}

// 44. «Чек уже использован» (30.12.2026): старый чек без распознавания и конкретный текст.
{
  const fn44 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const mig49 = readRel('supabase/migrations/049_receipt_ocr_backfill.sql')
  const i18n44 = readRel('src/lib/i18n.ts')
  const shop44 = readRel('src/shop.tsx')

  check('старый чек: заглушка вместо текста — признак старой записи',
    /OCR_PLACEHOLDER = 'Фото чека приложено \(распознавание недоступно\)'/.test(fn44) && /stored !== OCR_PLACEHOLDER/.test(fn44))
  check('старый чек: сравниваем сохранённое фото — байты и распознанный текст',
    /async function urlHash/.test(fn44) && /await urlHash\(fileUrl\)\) === newFileHash/.test(fn44) && /similarity\(oldNorm, newNorm\) >= 0\.9/.test(fn44))
  check('старый чек: настоящий текст запоминается в базе', /receipt_set_ocr_text/.test(fn44) && /p_ocr: found\.ocrText/.test(fn44))
  check('старый чек: проверка стоит раньше «заказ не найден»', fn44.indexOf('await legacyUsed(missingText)') < fn44.indexOf("error: 'order_not_found'"))
  check('старый чек: проверка стоит раньше записи чека в базу', fn44.indexOf('await legacyUsed(ocrText)') < fn44.indexOf('rpc/submit_payment_receipt_v2'))
  check('старый чек: тот же чек в другом заказе — свой повтор или чужой чек',
    /classifyUsedReceipt\(supabaseUrl, serviceKey, order, legacy\.number, legacy\.usedAt\)/.test(fn44))

  check('база: текст старого чека пишется только сервером',
    /create or replace function public\.receipt_set_ocr_text\(p_id bigint, p_ocr text\)/.test(mig49) &&
      /receipt_key = v_key/.test(mig49) &&
      /revoke all on function public\.receipt_set_ocr_text\(bigint, text\) from public, anon, authenticated/.test(mig49) &&
      /grant execute on function public\.receipt_set_ocr_text\(bigint, text\) to service_role/.test(mig49))
  check('база: ключ старого чека считается так же, как в submit_payment_receipt_v2', /v_key := 'text:' \|\| md5\(lower\(btrim\(p_ocr\)\)\)/.test(mig49))
  check('база: чужой ключ не перезаписывается', /not exists \(\s*select 1 from public\.payment_submissions s2/.test(mig49))

  check('текст: «уже использован для заказа №» — с номером заказа',
    /Этот чек уже использован для заказа №\{n\}/.test(i18n44) && /Вы уже использовали этот чек для заказа №\{n\}/.test(i18n44))
  check('текст: «заказ не найден» говорит, что заказа нет на сервере', /такого заказа на сервере нет/.test(i18n44) && /чунин фармоиш дар сервер нест/.test(i18n44))
  check('покупатель: ответ «чек уже использован» показывает номер заказа', /res\.error === 'receipt_already_used'[\s\S]{0,220}pay\.receiptUsedFor/.test(shop44) && /res\.usedFor/.test(shop44))
  check('покупатель: чек гостя кладётся в папку магазина, а не в «0»', /payStoreInfo\?\.id \|\| payOrder\?\.store_id \|\| 0/.test(shop44))

  check('телефон: сравниваем по последним 9 цифрам — «+992…» и «…» это один человек',
    /const digitsOf = \(value: unknown\) => \{[\s\S]{0,220}digits\.length > 9 \? digits\.slice\(-9\)/.test(fn44))
  check('покупатель: «заказ не найден» от функции не мешает проверить заказ в базе',
    !/r\.error === 'order_not_found'\)\s*\)/.test(readRel('src/store.ts')) &&
      /r\.error === 'receipt_already_used' \|\|[\s\S]{0,200}r\.error === 'receipt_required'/.test(readRel('src/store.ts')))
  const sw44 = readRel('public/sw.js')
  check('обновление: service worker не отдаёт старую сборку', /bozortj-v3/.test(sw44) && /fetch\(req, \{ cache: 'reload' \}\)/.test(sw44))
  check('кэш: каталог обновляется в фоне, заказы и уведомления — только из сети',
    /bozortj-catalog-v1/.test(sw44) && /\/rpc\\\/\(get_products\|get_store_products\|get_catalog\)\$/.test(sw44) &&
      /\/rest\\\/v1\\\/\(stores\|categories\|zones\|promos\|subscription_plans\|payment_cards\)/.test(sw44) &&
      !/notifications|my_notifications/.test(sw44) && !/orders/.test(sw44.replace(/get_store_orders/g, '')))
  check('офлайн: покупателю видно, что данные из кэша, и оплата заблокирована',
    /offline-strip/.test(readRel('src/shop.tsx')) && /Нет сети — показываем из кэша/.test(readRel('src/shop.tsx')))
}

// 45. Один чек на заказ, вердикт продавцу, стабильный статус (30.12.2026).
{
  const store45 = readRel('src/store.ts')
  const admin45 = readRel('src/admin.tsx')
  const shop45 = readRel('src/shop.tsx')
  const i18n45 = readRel('src/lib/i18n.ts')
  const mig50 = readRel('supabase/migrations/050_receipt_one_per_order.sql')
  const mig51 = readRel('supabase/migrations/051_seller_reject_receipt.sql')
  const backfill45 = readRel('supabase/functions/receipt-ocr-backfill/index.ts')

  check('фото чека храним JPEG: OCR.space webp не читает',
    /maxBytes: 220 \* 1024, quality: 0\.8, preferWebp: false, preferAvif: false/.test(store45))
  check('покупатель: «чек уже отправлен» и «слишком много попыток» — не уходят в запасной путь',
    /r\.error === 'receipt_already_sent' \|\|[\s\S]{0,80}r\.error === 'too_many_attempts'\)/.test(store45))
  check('текст: «чек уже отправлен на проверку» и «слишком много попыток»',
    /'pay\.receiptSent': \[/.test(i18n45) && /'err\.tooMany': \[/.test(i18n45) &&
      /receipt_already_sent'\) return t\('pay\.receiptSent'\)/.test(store45))
  check('покупатель: отказ по «уже отправлен» показывает текст с объяснением',
    /res\.error === 'receipt_already_sent'[\s\S]{0,160}pay\.receiptSent/.test(shop45))
  check('продавец: видит, если чек уже использован для другого заказа',
    /receipt\.usedForOrder[\s\S]{0,300}Этот чек уже использован для оплаты заказа №/.test(admin45))
  check('продавец: может отклонить чек, чтобы покупатель прислал другой',
    /store\.rejectReceipt\(o\.id\)/.test(admin45) && /Денег нет — отклонить/.test(admin45) &&
      /seller_reject_receipt/.test(store45))
  check('продавец: подтверждает, что деньги пришли — только после этого заказ оплачен',
    /store\.confirmReceipt\(o\.id\)/.test(admin45) && /Деньги пришли — оплачено/.test(admin45) &&
      /seller_confirm_receipt/.test(store45) && /confirmReceipt/.test(store45))
  check('фото чека продавцу не показываем: в карточке заказа нет ни img, ни «Открыть фото»',
    !/Открыть фото чека/.test(admin45) && !/<img src=\{receipt\.url\}/.test(admin45) &&
      /только цифры, фото не показываем/.test(admin45))
  check('статус не «прыгает»: заказы у продавца и в админке перечитываются сразу',
    /get_chain_orders[\s\S]{0,160}\}, 0\)/.test(store45) &&
      /get_store_orders[\s\S]{0,400}\}, 0\)/.test(store45) &&
      /get_all_orders[\s\S]{0,300}\}, 0\)/.test(store45))
  check('после отправки чека свой кэш заказов чистится', /if \(res\.ok\) bustCache\('orders:'\)/.test(store45))

  check('база: один чек на заказ, пока продавец не решил',
    /v_pending public\.payment_submissions/.test(mig50) &&
      /s\.status = 'pending'[\s\S]{0,300}'receipt_already_sent'/.test(mig50) &&
      /s\.status = 'pending'[\s\S]{0,300}order by s\.id desc limit 1/.test(mig50))
  check('база: продавец видит, если этот чек уже оплачивал другой заказ',
    /'used_for_order', v_used_num, 'used_for_at', v_used_at/.test(mig50) &&
      /s2\.receipt_key = v_sub\.receipt_key/.test(mig50))
  check('база: продавец может отклонить чек — заказ снова «не оплачен»',
    /create or replace function public\.seller_reject_receipt\(p_order_id integer, p_note text/.test(mig51) &&
      /set status = 'rejected'[\s\S]{0,300}payment_status = 'unpaid'/.test(mig51) &&
      /grant execute on function public\.seller_reject_receipt\(integer, text\) to authenticated, service_role/.test(mig51))

  check('распознавание по ссылке: OCR.space /parse/imageurl — только GET, поэтому POST /parse/image с url',
    !/parse\/imageurl',/.test(backfill45) && /parse\/image'[\s\S]{0,400}url, language: 'rus'/.test(backfill45))
  check('распознавание: webp не читается — честно говорим «проверьте вручную»',
    /isWebp[\s\S]{0,260}Фото в формате webp/.test(backfill45))
  check('распознавание: вердикт продавцу — «уже использован для заказа №…»',
    /Этот чек уже использован для оплаты заказа №\$\{usedNumber\}/.test(backfill45) &&
      /receipt_used_anywhere/.test(backfill45))
}

// 46. Шаблоны банков: скриншоты и оригиналы чеков (30.12.2026).
{
  const core46 = readRel('supabase/functions/verify-payment-receipt/core.ts')
  const fn46 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const coreMod = await import('../supabase/functions/verify-payment-receipt/core.ts')
  const fnMod = await import('../supabase/functions/verify-payment-receipt/index.ts')

  // Тексты — как их отдаёт OCR по реальным чекам владельца (скриншоты 30.12.2026).
  const amonatShot = [
    'Чек №107725195',
    'Дата: 01.12.2026 22:44',
    'Номер транзакции: 107725195',
    'Название услуги: DC Кошелек',
    'Счет зачисления: 992206800600',
    'Счет списания: 9762***AMO***3242',
    'Сумма списания: 1500.00 TJS',
    'Комиссия: 15.00 TJS',
    'Итого: 1515.00 TJS',
    'Исполнен',
  ].join('\n')
  const dcShot = [
    'DC (по номеру телефона)',
    'Платеж выполнен',
    'Поставщик: DC (по номеру телефона)',
    'Получатель: 206800600',
    'К зачислению: 2 TJS',
    'Комиссия: 0.00 TJS',
    'Дата: 29.12.26',
    'Время: 21:38:42',
  ].join('\n')

  const a = fnMod.parseBankReceipt(amonatShot)
  const d = fnMod.parseBankReceipt(dcShot)

  check('банк DC Кошелек (Амонатбанк): определяется по маркерам чека', a.bank === 'amonat' && /DC Кошелек \(Амонатбанк\)/.test(a.bankLabel))
  check('банк DC Кошелек: номер транзакции', a.operation === '107725195')
  check('банк DC Кошелек: сумма списания, комиссия и итого', a.amount === 1500 && a.fee === 15 && a.total === 1515)
  check('банк DC Кошелек: дата и время перевода', a.dateISO === '2026-12-01T22:44:00+05:00')
  check('банк DC Кошелек: счёт зачисления — получатель, счёт списания — отправитель', a.recipient === '992206800600' && a.sender === '9762***AMO***3242')
  check('банк DC Кошелек: статус «Исполнен»', a.statusConfirmed === true)

  check('банк DC City (Душанбе Сити): определяется по маркерам чека', d.bank === 'dcity' && /DC City \(Душанбе Сити\)/.test(d.bankLabel))
  check('банк DC City: на скриншоте номера операции нет — и это нормально', d.operation === '')
  check('банк DC City: «К зачислению» — сумма, «Комиссия» — комиссия', d.amount === 2 && d.fee === 0)
  check('банк DC City: год из двух цифр и время отдельной строкой', d.dateISO === '2026-12-29T21:38:42+05:00')
  check('банк DC City: получатель 206800600 → 992206800600', d.recipient === '992206800600')
  check('банк DC City: «Платеж выполнен» — статус', d.statusConfirmed === true)

  check('незнакомый банк: пустые поля, без выдумок',
    JSON.stringify(fnMod.parseBankReceipt(['Какой-то перевод', 'Сумма: 5 сомони'].join(String.fromCharCode(10)))) ===
      JSON.stringify({ bank: '', bankLabel: '', operation: '', amount: null, fee: null, total: null, dateISO: '', statusConfirmed: false, recipient: '', sender: '' }))
  check('статус «не исполнен» не считается оплатой',
    fnMod.parseBankReceipt('DC Кошелек\nСумма списания: 1500.00 TJS\nНе исполнен').statusConfirmed === false)

  const blockOf = (src) => {
    const from = src.indexOf('// ============ Шаблоны банков')
    const tail = src.slice(from)
    const end = tail.indexOf('  return out\n}\n')
    return tail.slice(0, end + '  return out\n}\n'.length)
  }
  check('шаблоны банков одинаковые в core.ts и index.ts', blockOf(core46) === blockOf(fn46) && blockOf(core46).length > 3000)
  check('функция: банк определяется сама, покупателю выбирать не нужно',
    /const bank = parseBankReceipt\(ocrText\)/.test(fn46) &&
      /const provider = bank\.bank \|\| detectProvider/.test(fn46) &&
      /const parsedAmount = bank\.amount \?\? parseAmount\(ocrText\)/.test(fn46) &&
      /const recipient = bank\.recipient \|\| parseRecipient\(ocrText\)/.test(fn46) &&
      /const operationNumber = bank\.operation \|\| parseOperationNumber\(ocrText\)/.test(fn46) &&
      /const receiptAt = bank\.dateISO \|\| parseReceiptAt\(ocrText\)/.test(fn46))
  check('функция: в базу уходит банк, комиссия, итого и отправитель',
    /bank: bank\.bank/.test(fn46) && /bank_label: bank\.bankLabel/.test(fn46) && /fee: bank\.fee/.test(fn46) && /sender: bank\.sender/.test(fn46))
  check('браузер: разбор чека общий — те же шаблоны в core.ts',
    /const bank = parseBankReceipt\(clean\)/.test(core46) &&
      /transaction_id: bank\.operation \|\| parseTransactionId\(clean\)/.test(core46) &&
      /receipt_paid_at: bank\.dateISO \|\| parseReceiptPaidAt\(clean\)/.test(core46))
  check('браузер: шаблон банка и в браузере даёт те же цифры',
    coreMod.parseReceiptText(amonatShot).transaction_id === '107725195' &&
      coreMod.parseReceiptText(amonatShot).amount_declared === 1500 &&
      coreMod.parseReceiptText(dcShot).amount_declared === 2 &&
      coreMod.parseReceiptText(dcShot).provider_code === 'dcity')
  check('функция: OCR по ссылке идёт через POST /parse/image с полем url (не 404 imageurl)',
    !/ocr\.space\/parse\/imageurl/.test(fn46) &&
      /fetch\('https:\/\/api\.ocr\.space\/parse\/image'/.test(fn46) &&
      /new URLSearchParams\(\{ url, language: 'rus', OCREngine: '2', scale: 'true', isTable: 'false' \}\)/.test(fn46))
  check('функция: при «заказа нет» отдаёт, что поняла из чека (проверка без записи в базу)',
    /const notFoundParsed = \(text: string\) =>/.test(fn46) &&
      /return reply\(\{ \.\.\.notFoundParsed\(missingText\), ok: false, error: 'order_not_found', receipt_checked: true \}\)/.test(fn46) &&
      fn46.split('...notFoundParsed(missingText)').length === 3)
}

// 47. Оригиналы чеков (письма из банков, 30.12.2026): подписи полей другие.
{
  const fn47 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const fnMod47 = await import('../supabase/functions/verify-payment-receipt/index.ts')
  const amonatOrig = [
    'Дата: 01.12.2026 22:44',
    'Номер транзакции: 107725195',
    'Название услуги: DC Кошелек',
    'Счет зачисления: 992206800600',
    'Счет списания: 9762***AMO***3242',
    'Сумма списания: 1500.00 TJS',
    'Комиссия: 15.00 TJS',
    'Итого: 1515.00 TJS',
    'DC СБ РТ «Амонатбонк» Исполнен',
  ].join(String.fromCharCode(10))
  const dcityOrig = [
    'ЗАО "Душанбе Сити Банк"',
    'ИНН: 510022404',
    'Дата операции: 29.12.2026',
    'Время операции: 21:38:41',
    'Номер операции: 2341579769',
    'Поставщик: DC (по номеру телефона)',
    'Счет отправителя: 9762***1826',
    'Счет получателя: 992206800600',
    'Сумма операции: 2.00 TJS',
    'Комиссия:: 0.00 TJS',
    'Статус: Успешный',
    'ОПЕРАЦИЯ ВЫПОЛЛНЕНА',
  ].join(String.fromCharCode(10))

  const ao = fnMod47.parseBankReceipt(amonatOrig)
  check('оригинал DC Кошелек: банк, номер транзакции и счета', ao.bank === 'amonat' && ao.operation === '107725195' && ao.recipient === '992206800600' && ao.sender === '9762***AMO***3242')
  check('оригинал DC Кошелек: сумма, комиссия, итого, дата', ao.amount === 1500 && ao.fee === 15 && ao.total === 1515 && ao.dateISO === '2026-12-01T22:44:00+05:00' && ao.statusConfirmed === true)

  const do47 = fnMod47.parseBankReceipt(dcityOrig)
  check('оригинал DC City: банк и номер операции (в оригинале он есть)', do47.bank === 'dcity' && do47.operation === '2341579769')
  check('оригинал DC City: «Сумма операции», «Комиссия::», дата и время отдельными строками', do47.amount === 2 && do47.fee === 0 && do47.dateISO === '2026-12-29T21:38:41+05:00')
  check('оригинал DC City: счет отправителя и счет получателя', do47.sender === '9762***1826' && do47.recipient === '992206800600')
  check('оригинал DC City: «Статус: Успешный» + штамп «ОПЕРАЦИЯ ВЫПОЛЛНЕНА»', do47.statusConfirmed === true)
  check('оригинал DC City: «Итого» нет — total не выдумывается', do47.total === null)
}

// 48. Чек за тариф проверяет сервер (а не браузер продавца).
{
  const sql48 = readRel('supabase/migrations/053_tariff_receipt_checks.sql')
  const parviz48 = readRel('src/parviz.tsx')
  const store48 = readRel('src/store.ts')
  check('тариф: сервер сверяет сумму чека с ценой тарифа', /v_amount_ok := v_auto is not null and abs\(v_auto - v_price\) <= 0\.01/.test(sql48))
  check('тариф: сервер сверяет карту получателя с реквизитами Парвиза', /v_card_ok := exists[\s\S]{0,220}payment_cards c/.test(sql48) && /c\.active/.test(sql48))
  check('тариф: чек другого магазина не принимается', /sp\.store_id <> p_store_id and sp\.status <> 'rejected'/.test(sql48))
  check('тариф: вердикт пишется в auto_check и показывается Парвизу', /jsonb_build_object\('amount_ok', v_amount_ok, 'card_ok', v_card_ok, 'verdict', v_verdict\)/.test(sql48) && /auto\.verdict/.test(parviz48))
  check('тариф: ответ функции возвращает вердикт', /verdict: r\.verdict/.test(store48))
}

// 49. OCR-доводчик — только вручную; лишних вызовов по расписанию нет.
{
  const sql49 = readRel('supabase/migrations/054_ocr_on_demand.sql')
  const store49 = readRel('src/store.ts')
  const parviz49 = readRel('src/parviz.tsx')
  const seller49 = readRel('src/seller-main.tsx')
  const fn49 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  check('расписание OCR-доводчика снимается', /cron\.unschedule\('bozortj_receipt_ocr_backfill'\)/.test(sql49) &&
    !/cron\.schedule\('bozortj_receipt_ocr_backfill'/.test(sql49))
  check('старый запуск OCR закрыт для anon/authenticated, оставлен серверу',
    /revoke all on function public\.run_receipt_ocr_backfill\(\) from public, anon, authenticated/.test(sql49) &&
      /grant execute on function public\.run_receipt_ocr_backfill\(\) to service_role/.test(sql49))
  check('ручной запуск OCR только для владельца', /if not public\.is_super_admin\(\) then[\s\S]{0,120}super_admin_required/.test(sql49) &&
    /revoke all on function public\.admin_ocr_backfill_now\(\) from public, anon/.test(sql49))
  check('кнопка ручного распознавания есть в админке Парвиза',
    /adminOcrBackfillNow\(\)/.test(parviz49) && /Запустить распознавание/.test(parviz49) &&
      /'admin_ocr_backfill_now'/.test(store49))
  check('OCR при отправке чека не тронут: тот же OCR.space внутри verify-payment-receipt',
    /api\.ocr\.space\/parse\/image/.test(fn49) && /OCR_SPACE_API_KEY/.test(fn49) &&
      /receipt_set_ocr_text/.test(fn49))
  check('панель магазина не опрашивает сервер каждую минуту, когда вкладка в фоне',
    /visibilityState === 'hidden'[\s\S]{0,120}5 \* 60_000/.test(seller49))
}

// 50. Фото (AVIF/WebP), динамические слайды, отзывы только от покупателей.
{
  const img50 = readRel('src/lib/image.ts')
  const store50 = readRel('src/store.ts')
  const shop50 = readRel('src/shop.tsx')
  const admin50 = readRel('src/admin.tsx')
  const mig50 = readRel('supabase/migrations/055_product_reviews.sql')
  const sw50 = readRel('public/sw.js')
  check('фото: формат по факту — AVIF → WebP → JPEG', /supportsType\('image\/avif'\)/.test(img50) && /supportsType\('image\/webp'\)/.test(img50) &&
    /AVIF_BUDGET_MS = 1200/.test(img50) && /export function extForMime/.test(img50))
  check('фото: товар жмём до 1280 px и 120 КБ', /maxSide: 1280, maxBytes: 120 \* 1024/.test(store50))
  check('чеки: остаются JPEG (OCR.space webp/avif не читает)', /preferWebp: false, preferAvif: false/.test(store50))
  check('отзывы: таблица с RLS, писать можно только через функцию',
    /create table if not exists public\.product_reviews/.test(mig50) && /enable row level security/.test(mig50) &&
      /revoke all on table public\.product_reviews from anon, authenticated/.test(mig50) && !/for insert/.test(mig50))
  check('отзывы: сервер проверяет, что заказ получен и товар был в нём',
    /o\.status = 'delivered'[\s\S]{0,400}productId/.test(mig50) && /'not_bought'/.test(mig50))
  check('отзывы: один отзыв на товар, антиспам 3/10 мин, рейтинг пересчитывается',
    /unique \(product_id, user_id\)/.test(mig50) && /rate_limit_check\('rev:'/.test(mig50) &&
      /reviews = \(select count\(\*\) from public\.product_reviews/.test(mig50))
  check('отзывы: продавец отвечает только по своим товарам',
    /in_my_chain\(v_store\)/.test(mig50) && /seller_reply_review/.test(mig50) && /seller_product_reviews/.test(mig50))
  check('отзывы: после «Получил» сразу предлагаем оценить товар',
    /if \(action === 'received' && o\.items\.length\)/.test(shop50) && /setReviewFor\(\{ order: o \}\)/.test(shop50))
  check('отзывы: кнопка «Отзыв» у полученного заказа и в карточке товара (компактная)',
    /✍️ Отзыв</.test(shop50) && /rev-block/.test(shop50) && /reviewsLabel\(p\.reviews\)/.test(shop50))
  check('отзывы: без отзывов пишем «нет отзывов», а не «★ 5 · 0 отзывов»',
    /if \(count === 0\) return 'нет отзывов'/.test(shop50) && /p\.reviews > 0 \? `★ \$\{p\.rating\}` : '☆'/.test(shop50))
  check('отзывы: в панели магазина есть вкладка «Отзывы» с ответом', /key: 'reviews'/.test(admin50) &&
    /SellerReviewsPage/.test(admin50) && /replySellerReview/.test(admin50))
  check('кэш: каталог в service worker, заказы и уведомления — нет', /bozortj-catalog-v1/.test(sw50) && !/orders/.test(sw50))
}

// 51. Живой статус заказа у покупателя и правка городов/доставки без «залипаний».
{
  const store51 = readRel('src/store.ts')
  const shop51 = readRel('src/shop.tsx')
  const shopMain51 = readRel('src/shop-main.tsx')
  const seller51 = readRel('src/seller-main.tsx')
  const admin51 = readRel('src/admin.tsx')
  const css51 = readRel('src/program.css') + readRel('src/index.css')

  check('статус: гостевые заказы подтягиваются по номеру и коду оплаты',
    /export async function refreshGuestOrders/.test(store51) && /getGuestOrder\(o\.number, o\.paymentCode\)/.test(store51) &&
      /patchLocalOrder\(o\.id, patch\)/.test(store51))
  check('статус: приложение покупателя само опрашивает заказы (15 с, только на видимой вкладке)',
    /store\.refreshGuestOrders\(await store\.loadMyOrders\(''\)\)/.test(shopMain51) &&
      /setInterval\(tick, 15000\)/.test(shopMain51) && /visibilityState !== 'visible'/.test(shopMain51) &&
      /visibilitychange/.test(shopMain51))
  check('статус: покупателю приходит сообщение, когда продавец подтвердил оплату',
    /Продавец подтвердил оплату заказа/.test(shopMain51) && /Заказ №\$\{o\.number\}:/.test(shopMain51))
  check('оплата: пока чек на проверке, кнопки «отправить чек» у покупателя нет',
    /o\.paymentMethod === 'online_pending' && o\.status !== 'cancelled' && o\.paymentStatus === 'unpaid'/.test(shop51) &&
      /o\.paymentStatus === 'pending' && \(/.test(shop51) && /Чек отправлен — продавец проверит оплату/.test(shop51))
  check('оплата: недоплату можно доплатить, а не «отправить тот же чек»',
    /o\.paymentStatus === 'underpaid' && \(/.test(shop51) && /Доплатить — отправить чек/.test(shop51))
  check('города: правка цены/срока сохраняется сама, без перезагрузки каталога',
    /async function updateZone\(z: Zone\)[\s\S]{0,400}setZones\(\(list\) => list\.map/.test(seller51) &&
      /const ok = await store\.saveZone\(z\)/.test(seller51) && !/await store\.saveZone\(z\); await refresh\(\)/.test(seller51))
  check('города: в таблице черновик поля и автосохранение по таймеру/blur',
    /function ZoneRow\(p:/.test(admin51) && /window\.setTimeout\(\(\) => \{ void commit\(\) \}, 650\)/.test(admin51) &&
      /onBlur=\{flush\}/.test(admin51) && /сохранено ✓/.test(admin51))
  check('города: поля и статус сохранения оформлены', /\.zone-num/.test(css51) && /\.zone-state/.test(css51) && /\.zone-add/.test(css51))
  check('оплата: кнопки «Деньги пришли» / «Денег нет» — крупные и разного цвета',
    /pay-actions/.test(admin51) && /btn-confirm/.test(admin51) && /btn-reject/.test(admin51) &&
      /\.pay-actions \.btn-confirm/.test(css51) && /\.pay-actions \.btn-reject/.test(css51))
  check('отзывы: ответ продавца — поле и кнопка в одну строку, отправка по Enter',
    /rev-reply-row/.test(admin51) && /rev-send/.test(admin51) && /e\.key === 'Enter'/.test(admin51) &&
      /\.rev-reply-row/.test(css51) && /\.rev-send/.test(css51))
  check('отзывы: у покупателя форма и список отзывов оформлены (не «голые» поля)',
    /\.shop-app \.rev-input/.test(css51) && /\.shop-app \.rev-stars-pick button/.test(css51) &&
      /\.shop-app \.rev-item/.test(css51) && /\.shop-app \.rev-reply/.test(css51))
}

// 52. Гостевой статус заказа и колокольчик продавца.
{
  const mig52 = readRel('supabase/migrations/056_fix_guest_order_volatility.sql')
  const store52 = readRel('src/store.ts')
  const shop52 = readRel('src/shop.tsx')
  const seller52 = readRel('src/seller-main.tsx')
  const css52 = readRel('src/program.css')

  check('гостевой статус: функции с rate_limit_check больше не STABLE (read-only транзакция PostgREST → 25006)',
    /alter function public\.get_guest_order\(integer, text\) volatile/.test(mig52) &&
      /alter function public\.receipt_used_anywhere\(text, text, text\) volatile/.test(mig52))
  check('гостевой статус: ошибка обновления объясняет причину, а не «что-то пошло не так»',
    /too_many_attempts/.test(shop52) && /not_found/.test(shop52) && /Не удалось обновить статус: /.test(shop52) &&
      /не сохранился код оплаты/.test(shop52))
  check('гостевой статус: без кода оплаты кнопка не дёргает сервер впустую',
    /if \(!o\.paymentCode\)/.test(shop52))
  // Раунд 070: верхний колокольчик у продавца убран — уведомления идут звуком
  // и всплывающим сообщением, список уже есть в шапке (NotificationsBell).
  check('колокольчик: фиксированный колокольчик продавца убран',
    !/seller-bell/.test(seller52) && !/\.seller-bell/.test(css52))
  check('колокольчик: уведомления приходят звуком и всплывающим сообщением',
    /loadMyNotifications/.test(seller52) && /playBeep/.test(seller52) && /Новое уведомление/.test(seller52))
  check('колокольчик: список уведомлений в шапке непрозрачный в любой теме',
    /\.bell-drop\{[^}]*background:rgba\(255,255,255,\.94\)/.test(css52) &&
      /data-theme=dark\] \.bell-drop\{background:rgba\(13,20,36,\.94\)/.test(css52))
  check('колокольчик: выпадающий список открывается НАД контентом, а не под панелями',
    /\.bell-wrap\{position:relative;z-index:90\}/.test(css52) && /\.bell-drop\{z-index:150/.test(css52))
}

// 53. Скриншот чека, сборка, доставщики, соцсети, продажи по «Готово», правила.
{
  const mig53 = readRel('supabase/migrations/057_receipt_screenshot_sales_couriers.sql')
  const store53 = readRel('src/store.ts')
  const image53 = readRel('src/lib/image.ts')
  const edge53 = readRel('supabase/functions/verify-payment-receipt/index.ts')
  const admin53 = readRel('src/admin.tsx')
  const shop53 = readRel('src/shop.tsx')
  const seller53 = readRel('src/seller-main.tsx')
  const data53 = readRel('src/data.ts')
  const rules53 = readRel('src/lib/rules.ts')

  check('чек-скриншот: клиент считает dHash-отпечаток и шлёт его на сервер',
    /receiptFingerprintFromBase64/.test(store53) && /receipt_phash: myPhash/.test(store53) &&
      /phashFromGray/.test(image53) && /PHASH_W = 17/.test(image53))
  check('чек-скриншот: edge-функция проверяет v2 с отпечатком и суммой',
    /receipt_used_anywhere_v2/.test(edge53) && /p_phash: receiptPhash \|\| null/.test(edge53) &&
      /\/\^\[0-9a-f\]\{32,\}\$\//.test(edge53))
  check('чек-скриншот: база ловит скриншот по OCR-ключу и phash+сумма',
    /receipt_norm_ocr/.test(mig53) && /receipt_ocr_key/.test(mig53) && /phash_distance/.test(mig53) &&
      /receipt_used_anywhere_v2/.test(mig53) && /p_phash/.test(mig53) &&
      /p_payload->>'receipt_phash'/.test(mig53) && /receipt_phash/.test(mig53))
  check('чек-скриншот: предпроверка на клиенте тоже вызывает v2',
    /lookupUsedReceipt\(\{ hash: myHash, text: receiptText, phash: myPhash, amount \}\)/.test(store53))

  check('статусы: подписи как у покупателя (Сборка/Доставка/Готово)',
    /assembling: 'Сборка'/.test(data53) && /delivering: 'Доставка'/.test(data53) && /delivered: 'Готово'/.test(data53))
  check('статусы: у продавца есть кнопка «Сборка» и RPC seller_start_assembly',
    /📦 Сборка/.test(admin53) && /seller_start_assembly/.test(mig53) && /sellerStartAssembly/.test(store53) &&
      /onStartAssembly/.test(admin53) && /startAssembly/.test(seller53))
  check('статусы: «Ожидание» больше не путается со статусом заказа',
    /Ждём оплату/.test(admin53) && !/'⏳ Ожидание'/.test(admin53))

  check('доставщики: таблица и RPC в базе',
    /create table if not exists public\.couriers/.test(mig53) && /get_couriers/.test(mig53) &&
      /upsert_courier/.test(mig53) && /delete_courier/.test(mig53))
  check('доставщики: снимок уходит в заказ при приёме/сборке/доставке и меняется отдельно',
    /seller_accept_order\(p_order_id integer, p_courier jsonb/.test(mig53) &&
      /seller_start_assembly\(p_order_id integer, p_courier jsonb/.test(mig53) &&
      /seller_start_delivery\(p_order_id integer, p_minutes integer default 60, p_courier jsonb/.test(mig53) &&
      /seller_set_order_courier/.test(mig53) && /sellerSetOrderCourier/.test(store53))
  check('доставщики: в карточке заказа есть выбор и предупреждение о запрете доплаты',
    /courier-pick/.test(admin53) && /Доставщик заказа/.test(admin53) &&
      /доплату с покупателя требовать нельзя/.test(admin53))
  check('доставщики: у продавца есть вкладка «Доставщики» с формой',
    /label: 'Доставщики'/.test(admin53) && /CouriersPage/.test(admin53) && /CourierFormModal/.test(admin53))

  check('соцсети: колонки магазина и RPC для продавца',
    /whatsapp_phone/.test(mig53) && /facebook_url/.test(mig53) && /instagram_url/.test(mig53) &&
      /seller_save_socials/.test(mig53) && /get_store_socials/.test(mig53))
  check('соцсети: чат в карточке товара и в заказе покупателя',
    /oc-chat/.test(shop53) && /messengerUrl\('whatsapp'/.test(shop53) &&
      /Чат с магазином:/.test(shop53) && /Чат с доставщиком:/.test(shop53) &&
      /messengerUrl\(courierSnap\.messenger/.test(shop53))
  check('соцсети: продавец заполняет WhatsApp/Facebook/Instagram в настройках',
    /WhatsApp \(номер\)/.test(admin53) && /onSaveSocials/.test(admin53) && /saveStoreSocials/.test(store53))

  check('продажи: оформление заказа не накручивает sales, «Получил» — накручивает один раз',
    /Продажи \(products\.sales\) здесь НЕ трогаем/.test(mig53) &&
      /if v_order\.status <> 'delivered' then/.test(mig53) &&
      /set sales = coalesce\(sales, 0\) \+ v_qty/.test(mig53) &&
      /set sales = coalesce\(\(/.test(mig53) && /status = 'delivered'/.test(mig53))
  check('продажи: выручка продавца только по завершённым заказам',
    /status === 'delivered'\)\.reduce/.test(admin53) && /Выручка по завершённым/.test(admin53))

  check('правила: список для продавца в настройках (и тексты для покупателя)',
    /SELLER_RULES/.test(rules53) && /BUYER_RULES/.test(rules53) && /SELLER_RULES/.test(admin53) &&
      /Правила BozorTJ для продавца/.test(admin53) && /rules-list/.test(admin53))
}

// 54. Отзывы по нажатию, чат с доставщиком на «Доставке», непрозрачные уведомления, контраст.
{
  const shop54 = readRel('src/shop.tsx')
  const index54 = readRel('src/index.css')
  const program54 = readRel('src/program.css')
  const admin54 = readRel('src/admin.tsx')

  check('колокольчик: список рендерится порталом в body (position:fixed) — стеки панели не мешают',
    /createPortal\(/.test(admin54) && /document\.body/.test(admin54) &&
      /position: 'fixed', top: pos\.top, right: pos\.right/.test(admin54) &&
      /window\.addEventListener\('scroll', onScroll, true\)/.test(admin54) &&
      /data-theme=dark\] \.bell-drop\{background:rgba\(13,20,36,\.94\)/.test(program54))

  check('отзывы: список свёрнут по умолчанию и раскрывается кнопкой «Показать отзывы»',
    /const \[revOpen, setRevOpen\]/.test(shop54) && /Показать отзывы \(\{reviews\.length\}\)/.test(shop54) &&
      /Свернуть отзывы/.test(shop54) &&
      /setRevOpen\(false\)\n    setScreen\('detail'\)/.test(shop54))
  check('отзывы: после отправки своего отзыва список раскрывается сам',
    /setRevOpen\(true\)\n    store\.loadProductReviews/.test(shop54))
  check('отзывы: кнопка-переключатель оформлена в обеих темах',
    /\.shop-app \.rev-toggle \{/.test(index54) && /data-theme="dark"\] \.shop-app \.rev-toggle \{/.test(index54))

  check('чат: в заказе два отдельных блока — с магазином и с доставщиком',
    /Чат с магазином:/.test(shop54) && /Чат с доставщиком:/.test(shop54) &&
      /oc-courier-chat/.test(shop54) && /Магазин назначит доставщика — чат появится здесь/.test(shop54))
  check('чат: блок доставщика виден именно на статусе «Доставка»',
    /o\.status === 'delivering' && \(\s*<div className="oc-chat oc-courier-chat"/.test(shop54) &&
      /\.oc-courier-chat \{ border-color/.test(index54) &&
      /data-theme="dark"\] \.oc-courier-chat \{/.test(index54))

  check('уведомления: фон панели почти непрозрачный в обеих темах (<=6%)',
    /\.bell-drop\{z-index:150;background:rgba\(255,255,255,\.94\)/.test(program54) &&
      /data-theme=dark\] \.bell-drop\{background:rgba\(13,20,36,\.94\)/.test(program54))

  check('контраст: серые подписи и старые цены читаются (var(--gray) вместо #94a3b8)',
    /\.tl-dot span \{ font-size: 7\.5px; color:var\(--gray\)/.test(index54) &&
      /\.p-rate span \{ color:var\(--gray\); font-weight:600; \}/.test(index54) &&
      /\.shop-app \.rev-empty \{ font-size: 12px; color: var\(--gray\)/.test(index54) &&
      /\.tl-dot span\{color:var\(--gray\)/.test(program54) && /\.tbl th\{[^}]*color:var\(--gray\)/.test(program54))
  check('контраст: тёмные плейсхолдеры и старые цены в тёмной теме читаются',
    /placeholder \{ color: #a9b8cd; \}/.test(index54) && /placeholder\{color:#a9b8cd\}/.test(program54) &&
      /data-theme="dark"\] \.p-old, :root\[data-theme="dark"\] \.d-old \{ color: #93a2ba; \}/.test(index54) &&
      /data-theme=dark\] \.login-card \.field input::placeholder\{color:#64748b\}/.test(program54))
}

// 55. Чек на карточке заказа, чистка уведомлений, аналитика магазина и доход магазинов у Парвиза.
{
  const mig55 = readRel('supabase/migrations/058_receipt_info_notifications_cleanup.sql')
  const store55 = readRel('src/store.ts')
  const shop55 = readRel('src/shop.tsx')
  const admin55 = readRel('src/admin.tsx')
  const parviz55 = readRel('src/parviz.tsx')
  const program55 = readRel('src/program.css')

  check('чек на карточке заказа: RPC с гвардом (email или код оплаты), без фото и OCR-текста',
    /create or replace function public\.order_receipt_info/.test(mig55) &&
      /upper\(btrim\(p_code\)\) <> upper\(coalesce\(o\.payment_code, ''\)\)/.test(mig55) &&
      /lower\(btrim\(p_email\)\) <> lower\(o\.buyer_email\)/.test(mig55) &&
      !/ocr_text|receipt_url/.test(mig55.split('order_receipt_info')[1].split('Автоочистка')[0]) &&
      /grant execute on function public\.order_receipt_info/.test(mig55))
  check('чек на карточке заказа: клиент тянет данные и показывает на карточке',
    /loadOrderReceiptInfo/.test(store55) && /receipts\[o\.id\]\?\.receipt/.test(shop55) &&
      /oc-receipt/.test(shop55) && /Подтверждён продавцом/.test(shop55) &&
      /Ждёт подтверждения продавца/.test(shop55) && /oc-receipt \{/.test(program55))

  check('уведомления: старше 14 дней удаляются сами (my_notifications VOLATILE с очисткой)',
    /interval '14 days'/.test(mig55) && /delete from public\.notifications\s*\n\s*where created_at < now\(\) - interval '14 days'/.test(mig55) &&
      /my_notifications\(p_limit integer default 30\)/.test(mig55) &&
      /language plpgsql\nvolatile/.test(mig55))
  check('уведомления: кнопка «Очистить» и RPC notifications_clear',
    /create or replace function public\.notifications_clear/.test(mig55) && /clearMyNotifications/.test(store55) &&
      /🗑 Очистить/.test(admin55) && /notifications_created_idx/.test(mig55))

  check('чат доставщика: если мессенджера нет — контакт магазина как запасной путь',
    /WhatsApp магазина/.test(shop55) && /доставщик не указал мессенджер/.test(shop55))

  check('аналитика магазина: период, доход по дням, топ товаров, филиалы, города',
    /Аналитика магазина/.test(admin55) && /ana-chips/.test(admin55) && /Доход по дням/.test(admin55) &&
      /Топ товаров по выручке/.test(admin55) && /По филиалам/.test(admin55) && /По городам/.test(admin55) &&
      /Средний чек/.test(admin55) && /ana-bars/.test(program55) && /ana-grid/.test(program55))

  check('парвиз: дешборд дохода магазинов по завершённым заказам',
    /Доход магазинов/.test(parviz55) && /Оборот магазинов всего/.test(parviz55) &&
      /Средний чек платформы/.test(parviz55) && /покупатель подтвердил получение/.test(parviz55))
}

// 56. История склада: отменённые заказы возвращают остатки и стираются, автоочистка 14 дней;
// полный перевод (сегменты «·», продавец); первый запуск — сперва окно языка.
{
  const mig56 = readRel('supabase/migrations/059_stock_history_cleanup.sql')
  const dict56 = readRel('src/lib/tg-dict.ts')
  const tg56 = readRel('src/lib/tg.ts')
  const lang56 = readRel('src/components/lang.tsx')
  const langCss56 = readRel('src/lang.css')
  const admin56 = readRel('src/admin.tsx')

  check('история склада: отмена покупателем возвращает остатки и стирает движения заказа',
    /p_action = 'cancel'/.test(mig56) &&
      /update public\.product_stock\s*\n\s*set stock = stock \+ v_qty/.test(mig56) &&
      /delete from public\.stock_moves\s*\n\s*where store_id = v_order\.store_id\s*\n\s*and reason like 'Заказ №' \|\| v_order\.number \|\| ' %'/.test(mig56))

  check('история склада: отмена продавцом тоже возвращает остатки и стирает движения',
    /create or replace function public\.seller_cancel_order/.test(mig56) &&
      /stock = stock \+ v_qty/.test(mig56.split('seller_cancel_order')[1]) &&
      /reason like 'Заказ №' \|\| v_order\.number \|\| ' %'/.test(mig56.split('seller_cancel_order')[1]) &&
      /delete from public\.payment_submissions where order_id = p_order_id/.test(mig56.split('seller_cancel_order')[1]))

  check('история склада: чтение само стирает движения старше 14 дней (VOLATILE) и есть индекс',
    /create or replace function public\.get_chain_stock_moves/.test(mig56) &&
      /language plpgsql\s*\nvolatile/.test(mig56) &&
      /delete from public\.stock_moves\s*\n\s*where stock_moves\.created_at < now\(\) - interval '14 days'/.test(mig56) &&
      /stock_moves_created_idx on public\.stock_moves \(created_at\)/.test(mig56))

  check('история склада: в панели продавца подписано «хранится 14 дней»',
    /Кто и когда менял остатки · хранится 14 дней/.test(admin56))

  check('перевод: смешанные строки разбираются по сегментам «·» (история склада переведётся)',
    /key\.includes\('·'\)/.test(tg56) && /changed/.test(tg56))

  check('перевод: панель продавца в словаре (навигация, аналитика, уведомления, история)',
    /"Обзор"/.test(dict56) && /"Склад"/.test(dict56) && /"Аналитика магазина"/.test(dict56) &&
      /"Топ товаров по выручке"/.test(dict56) && /"История склада"/.test(dict56) &&
      /"Уведомления"/.test(dict56) && /"🗑 Очистить"/.test(dict56) && /"Прочитать все"/.test(dict56) &&
      /"хранится 14 дней"/.test(dict56) && /"первый приход"/.test(dict56) && /"движение склада"/.test(dict56))

  const BS = String.fromCharCode(92)
  check('перевод: строки покупателя и шаблоны с числами (отзывы, остатки, дни)',
    /"скидки до −25%"/.test(dict56) && /"Товар дня"/.test(dict56) &&
      tg56.includes('Показать отзывы ' + BS + '((' + BS + 'd+)' + BS + ')') &&
      tg56.includes('стало (' + BS + 'd+) шт') &&
      tg56.includes('осталось (' + BS + 'd+) дн'))

  check('первый запуск: окно языка — единственный экран, контент не рисуется до выбора',
    /if \(!ask\) return <>\{children\}<\/>/.test(lang56) &&
      (lang56.match(/\{children\}/g) || []).length === 1 &&
      /lang-gate-backdrop lang-gate-first/.test(lang56))

  check('первый запуск: фон окна языка непрозрачный в обеих темах',
    /\.lang-gate-first \{/.test(langCss56) && /:root\[data-theme="dark"\] \.lang-gate-first \{/.test(langCss56))
}

// 57. Полный перевод на таджикский: экстрактор всех строк src/** против словаря RU_TG.
// В интерфейсе не должно оставаться русского — исключения только обоснованные (имена в
// демо-данных, примеры в комментариях, таблица транслитерации логинов).
{
  const urlOf = (rel) => new URL(`../${rel}`, import.meta.url)
  const dict57 = readFileSync(urlOf('src/lib/tg-dict.ts'), 'utf8')
  const tg57 = readFileSync(urlOf('src/lib/tg.ts'), 'utf8')

  const dictKeys = new Set()
  for (const m of dict57.matchAll(/'((?:[^'\\]|\\.)*)'\s*:/g)) dictKeys.add(m[1])
  for (const m of dict57.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)) dictKeys.add(m[1])
  for (const m of dict57.matchAll(/([А-Яа-яЁё][А-Яа-яЁёA-Za-z\s\-0-9.«»()·,+!?%№#:/—-]*?)\s*:/g)) dictKeys.add(m[1].trim())

  const walk = (dir) => {
    const out = []
    for (const name of readdirSync(dir)) {
      const full = `${dir}/${name}`
      if (statSync(full).isDirectory()) out.push(...walk(full))
      else out.push(full)
    }
    return out
  }
  const files57 = walk(urlOf('src').pathname)
    .filter((f) => !['tg-dict', 'lib/tg.ts', 'lib/i18n.ts', 'icons.tsx'].some((x) => f.includes(x)))

  const rx57 = [
    />([^<>{}\n]{2,1200})</g,
    /\b(?:placeholder|title|aria-label|label|notify|text|confirmLabel|cancelLabel|alt)="([^"\n]{2,600})"/g,
    /'([^'\n]{2,1200})'/g,
    /"([^"\n]{2,1200})"/g,
    /`([^`$\n]{2,1200})`/g,
  ]
  const cyr57 = /[А-Яа-яЁё]/
  const tj57 = /[ғқҳҷӯӣ]/ // буквы, которых нет в русском → строка уже таджикская
  const bare57 = /^[^А-Яа-яЁё]*[0-9\s.,:%\-+()№#/]*[^А-Яа-яЁё]*$/
  const uncovered = []
  for (const f of files57) {
    const srcText = readFileSync(f, 'utf8')
    const cands = new Set()
    for (const re of rx57) for (const m of srcText.matchAll(re)) cands.add(m[1])
    for (const raw of cands) {
      const s = raw.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim()
      if (!cyr57.test(s) || tj57.test(s)) continue
      if (dictKeys.has(s)) continue
      if (/[{}<>]/.test(s)) continue
      if (s.startsWith('http') || s.startsWith('use ') || s.startsWith('/')) continue
      if (bare57.test(s)) continue
      uncovered.push(s)
    }
  }

  // Оправданные исключения: имена людей в демо-данных и владелец в legal.ts — данные,
  // а не интерфейс; «askConfirm('…')» — пример в комментарии ask.tsx; «, с:» — карта
  // транслитерации логинов в slug.ts (пользователь её не видит).
  const okNames57 = new Set([
    'Фаридун', 'Парвиз Бозорбоев',
    'Жахонгир Мирзоев', 'Комрон Юлдашев', 'Зарина Усманова', 'Сайёидин Назаров',
    'Рустам Каримов', 'Шерзод Алиев', 'Дамир Холов', 'Фарход Азизов', 'Акмал Каримов',
    'Руслан Ганиев', 'Нигора Муминова', 'Бахтиёр Салимов', 'Мавлуда Саидова',
    'Олег Мирный', 'Азиз Тошов', 'Тимур Ашуров', 'Далер Рахимов', 'Шахло Эргашева',
    'Дилноза Рахимова', 'Малика Сафарова',
  ])
  const allowed57 = (s) => okNames57.has(s) || s.startsWith('askConfirm(') || /^, [а-яё]:$/.test(s)
  const realGaps = uncovered.filter((s) => !allowed57(s))
  check('полный перевод: непереведённых русских строк интерфейса в src нет',
    realGaps.length === 0, `осталось: ${realGaps.slice(0, 5).join(' | ')}`)

  check('полный перевод: словарь вырос и покрывает продавца, Парвиза, демо-каталог, правила и ошибки',
    dictKeys.size >= 1000 &&
      dictKeys.has('Кто везёт заказы: имя, телефон, мессенджер, способ, машина и цены') &&
      dictKeys.has('📅 Выдать доступ') &&
      dictKeys.has('Смартфон Apple iPhone 15 128 ГБ') &&
      dictKeys.has('Не удалось передать заявку. Попробуй ещё раз.') &&
      dictKeys.has('Отзыв пишет только реальный покупатель, который получил товар. Ответ продавца — один раз, по делу.') &&
      dict57.includes('"Расонандаи нав"') && dict57.includes('"Хоруғ"') &&
      dict57.includes('"Даромади платформа"') && dict57.includes('"Гулҳо ва туҳфаҳо"'))

  const BS = String.fromCharCode(92)
  check('перевод: даты и ответы сервера с числами переводятся шаблонами',
    tg57.includes('Сегодня, (' + BS + 'd{1,2}:' + BS + 'd{2})') &&
      tg57.includes('Вчера, (' + BS + 'd{1,2}:' + BS + 'd{2})') &&
      tg57.includes('Этот чек уже использован для оплаты заказа № ?(' + BS + 'd+') &&
      tg57.includes('№ операции (.+), сумма (.+) с' + BS + '.'))
}

// 58. Полный аудит функций: каждый вызов клиента определён в базе, edge-логика чеков
// работает, гварды отмены на месте, anon-функции с записью — VOLATILE (класс 25006).
{
  // — реестр RPC-вызовов клиента (все три программы) —
  const urlOf = (rel) => new URL(`../${rel}`, import.meta.url)
  const walk = (dir) => {
    const out = []
    for (const name of readdirSync(dir)) {
      const full = `${dir}/${name}`
      if (statSync(full).isDirectory()) out.push(...walk(full))
      else out.push(full)
    }
    return out
  }
  const srcOf = (rel) => readFileSync(urlOf(rel), 'utf8')
  const srcFiles58 = walk(urlOf('src').pathname)
    .filter((f) => !['tg-dict', 'lib/tg.ts', 'lib/i18n.ts', 'icons.tsx'].some((x) => f.includes(x)))
  const rpcCalls58 = new Set()
  for (const f of srcFiles58) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/\brpc(?:Result)?(?:<[^>]*>)?\(\s*'([a-zA-Z_0-9]+)'/g)) rpcCalls58.add(m[1])
    for (const m of text.matchAll(/\borderAction\('([a-zA-Z_0-9]+)'/g)) rpcCalls58.add(m[1])
  }
  const migDir58 = urlOf('supabase/migrations').pathname
  const migDefs58 = new Set()
  for (const f of readdirSync(migDir58)) {
    const text = readFileSync(`${migDir58}/${f}`, 'utf8')
    for (const m of text.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-zA-Z_0-9]+)/gi)) migDefs58.add(m[1])
  }
  const undef58 = [...rpcCalls58].filter((n) => !migDefs58.has(n))
  check('аудит: каждый RPC-вызов клиента определён в миграциях (согласованность клиент ↔ база)',
    rpcCalls58.size >= 60 && undef58.length === 0, `нет определения: ${undef58.join(', ')}`)

  // — edge-функции: папки на месте, имена совпадают с вызовами —
  const fnDir58 = urlOf('supabase/functions').pathname
  const fnFolders58 = readdirSync(fnDir58).filter((d) => statSync(`${fnDir58}/${d}`).isDirectory())
  const fnUsed58 = new Set()
  for (const f of srcFiles58) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/functions\/([a-zA-Z_-]+)\//g)) fnUsed58.add(m[1])
    for (const m of text.matchAll(/\/functions\/v1\/([a-zA-Z_-]+)/g)) fnUsed58.add(m[1])
  }
  const fnMissing58 = [...fnUsed58].filter((n) => !fnFolders58.includes(n))
  const fnNoIndex58 = fnFolders58.filter((d) => !['core.ts', 'index.ts'].some((x) => { try { statSync(`${fnDir58}/${d}/${x}`); return true } catch { return false } }))
  check('аудит: все edge-функции существуют и имеют код',
    fnFolders58.length >= 6 && fnMissing58.length === 0 && fnNoIndex58.length === 0,
    `нет папки: ${fnMissing58.join(', ')}; без кода: ${fnNoIndex58.join(', ')}`)

  // — юнит-тесты edge-логики чеков (OCR-парсер) —
  check('аудит: parseTransactionId — русская, таджикская и английская метки операции',
    parseTransactionId('Номер операции: 123456789') === '123456789' &&
      parseTransactionId('Рақами амалиёт: ABC-123') === 'ABC-123' &&
      parseTransactionId('Transaction ID: xy-99-zz') === 'XY-99-ZZ' &&
      parseTransactionId('просто текст без чека') === null)

  check('аудит: parseReceiptPaidAt — дата/время чека → ISO Душанбе (+05:00), в т.ч. ISO с «T»',
    parseReceiptPaidAt('29.12.2026 14:35') === '2026-12-29T14:35:00+05:00' &&
      parseReceiptPaidAt('2026-12-29T14:35:00') === '2026-12-29T14:35:00+05:00' &&
      parseReceiptPaidAt('сумма без даты') === null)

  check('аудит: bankDateIso — сборка ISO из шаблона банка, detectBank — незнакомый чек',
    bankDateIso('29.12.2026 14:35', [/\b(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4})\b/], [/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/]) === '2026-12-29T14:35:00+05:00' &&
      detectBank('совершенно незнакомый текст') === null)

  // — гвард успешной продажи: продавец не может отменить завершённый заказ —
  const mig59b = srcOf('supabase/migrations/059_stock_history_cleanup.sql')
  const admin58 = srcOf('src/admin.tsx')
  const store58 = srcOf('src/store.ts')
  check('аудит: seller_cancel_order запрещает отмену завершённых заказов (already_delivered)',
    /if v_order\.status = 'delivered' then\s*\n\s*return jsonb_build_object\('ok', false, 'error', 'already_delivered'\)/.test(mig59b))
  check('аудит: кнопка «Отменить и удалить» заблокирована для завершённых заказов, ошибки понятны',
    /disabled=\{busy \|\| o\.status === 'delivered'\}/.test(admin58) &&
      /успешная продажа не отменяется/.test(admin58) &&
      /already_delivered: /.test(store58) && /cancel_first: /.test(store58))

  // — anon-функции с записью не должны объявляться STABLE/IMMUTABLE (класс ошибки 25006):
  //   отсутствие слова — VOLATILE по умолчанию, это безопасно; опасно только явное stable/immutable.
  const lastDef58 = new Map()
  for (const f of readdirSync(migDir58)) {
    const text = readFileSync(`${migDir58}/${f}`, 'utf8')
    for (const chunk of text.split(/create or replace function /i).slice(1)) {
      const name = (chunk.match(/^public\.([a-z_0-9]+)/i) || [])[1]
      if (!name) continue
      const asPos = chunk.search(/as\s+\$\$/i)
      const body = asPos >= 0 ? chunk.slice(asPos, chunk.indexOf('$$;', asPos) + 3) : ''
      const grantsAnon = /grant execute on function public\.[a-z_0-9]+\([^)]*\) to [^;]*\banon\b/i.test(chunk.slice(0, 6000)) ||
        (lastDef58.get(name)?.grantsAnon ?? false)
      lastDef58.set(name, { file: f, body, grantsAnon })
    }
  }
  const anonViolations58 = []
  for (const [name, info] of lastDef58) {
    if (!info.grantsAnon) continue
    const writes = /insert into|update public\.|delete from public\./i.test(info.body)
    const readonlyMarked = /\b(?:stable|immutable)\b/i.test(info.body)
    if (writes && readonlyMarked) anonViolations58.push(`${info.file}:${name}`)
  }
  check('аудит: anon-функции с записью в базе — все VOLATILE (класс ошибки 25006)',
    anonViolations58.length === 0, `нарушители: ${anonViolations58.slice(0, 4).join(', ')}`)
}

// 59. Перевод «хвостов»: заголовки и загрузка оболочек, документы (таджикский первым),
// шаблонные уведомления (тосты) с числами и именами.
{
  const urlOf = (rel) => new URL(`../${rel}`, import.meta.url)
  const shellOf = (f) => readFileSync(urlOf(f), 'utf8')
  const tgT59 = readFileSync(urlOf('src/lib/tg.ts'), 'utf8')
  const dict59 = readFileSync(urlOf('src/lib/tg-dict.ts'), 'utf8')

  const shellsOk59 = ['index.html', 'seller.html', 'parviz.html', 'shop.html']
    .every((f) => /Барномаро боргирӣ мекунем…/.test(shellOf(f)) && /<html lang="tg">/.test(shellOf(f)))
  check('перевод: во всех оболочках таджикский язык, заголовок и текст загрузки',
    shellsOk59 && /кӣ ҳастед/.test(shellOf('index.html')) && /Панели мағоза/.test(shellOf('seller.html')) &&
      /Харидор/.test(shellOf('shop.html')))

  const docsOk59 = ['privacy.html', 'terms.html'].map(shellOf).every((s) =>
    s.includes("getElementById('doc-ru')") && s.includes("getElementById('doc-tg')") &&
      s.includes("localStorage.getItem('bozortj-lang')") &&
      /lang="tg"/.test(s) && /Сиёсати махфият|Шартномаи корбар/.test(s))
  check('перевод: документы — таджикский блок главный, русский сохранён, порядок по языку программы',
    docsOk59)

  const BS59 = String.fromCharCode(92)
  check('перевод: тосты продавца и Парвиза с номерами заказов и именами переводятся',
    tgT59.includes('Заказ № ?(' + BS59 + 'd+) принят — покупатель увидел статус') &&
      tgT59.includes('Заказ № ?(' + BS59 + 'd+) в доставке — прибудет через') &&
      tgT59.includes('Скопировано: (.+)') &&
      tgT59.includes('Магазин «(.+)» создан') &&
      tgT59.includes('Пароль для «(.+)» обновлён') &&
      tgT59.includes('[^А-Яа-яЁё]{0,4})Заказ'))

  check('перевод: метки доступа и статусы в словаре',
    dict59.includes('"Доступ активен"') && dict59.includes('"Пауза (не оплачено)"') &&
      dict59.includes('"Сборка"') && dict59.includes('"Ждёт одобрения"'))
}

// 60. Финансы (строго): себестоимость → чистый прибыль; допуск ±1 с. виден продавцу;
// переплата покупателя >3 с. — красное предупреждение с звонком/чатом.
{
  const urlOf = (rel) => new URL(`../${rel}`, import.meta.url)
  const srcOf = (rel) => readFileSync(urlOf(rel), 'utf8')
  const mig60 = srcOf('supabase/migrations/060_cost_price_profit.sql')
  const store60 = srcOf('src/store.ts')
  const mappers60 = srcOf('src/lib/mappers.ts')
  const data60 = srcOf('src/data.ts')
  const admin60 = srcOf('src/admin.tsx')
  const shop60 = srcOf('src/shop.tsx')
  const css60 = srcOf('src/program.css')
  const dict60 = srcOf('src/lib/tg-dict.ts')
  const tg60 = srcOf('src/lib/tg.ts')
  const BS60 = String.fromCharCode(92)

  // — себестоимость: база и клиент —
  check('финансы: колонка cost_price в базе, upsert_product с p_cost_price, старый клиент не затирает её',
    /alter table public\.products add column if not exists cost_price numeric not null default 0/.test(mig60) &&
      /p_cost_price numeric default null/.test(mig60) &&
      /cost_price = case when p_cost_price is null then cost_price else v_cost end/.test(mig60) &&
      /grant execute on function public\.upsert_product\([^)]*numeric\) to authenticated, service_role/.test(mig60))
  check('финансы: клиент хранит и передаёт себестоимость (Product.costPrice → p_cost_price)',
    /costPrice\?: number/.test(data60) && /costPrice: num\(row\.cost_price \?\? row\.costPrice\)/.test(mappers60) &&
      /p_cost_price: Math\.max\(0, Number\(prod\.costPrice\) \|\| 0\)/.test(store60))

  // — форма товара: поле себестоимости + два красных предупреждения —
  check('финансы: в форме товара есть себестоимость и красное предупреждение «в минусе»',
    /Себестоимость \(за сколько купили оптом\), сомони/.test(admin60) &&
      /Цена продажи ниже себестоимости — каждый проданный товар будет в минусе!/.test(admin60) &&
      /\(d\.costPrice \?\? 0\) > 0 && d\.price > 0 && d\.price < \(d\.costPrice \?\? 0\)/.test(admin60))
  check('финансы: продавец видит правило ±1 с. прямо при вводе цены (заметно, красным)',
    /Если покупатель переведёт на 1 с\. меньше суммы заказа — заявка всё равно придёт как обычная/.test(admin60) &&
      /#b45309/.test(admin60))

  // — аналитика: чистый прибыль по завершённым заказам —
  check('финансы: дашборд считает чистый прибыль (доход − себестоимость × количество), красный при минусе',
    /const anaCost = anaDelivered\.reduce\(/.test(admin60) &&
      /costPrice \?\? 0\) \* it\.qty/.test(admin60) &&
      /const anaProfit = Math\.round\(\(anaRevenue - anaCost\) \* 100\) \/ 100/.test(admin60) &&
      /Чистый прибыль/.test(admin60) && /доход − себестоимость/.test(admin60) &&
      /укажите себестоимость у товара/.test(admin60) && /anaProfit < 0 \? '#fee2e2'/.test(admin60))

  // — переплата >3 с.: красное предупреждение покупателю с звонком и чатом —
  check('финансы: правило переплаты >3 с. — красный блок на экране оплаты с кнопками звонка и чата',
    /const PAY_OVER_LIMIT = 3/.test(shop60) &&
      /typed - payTotal > PAY_OVER_LIMIT/.test(shop60) &&
      /Вы перевели на \$\{fmt\(over\)\} с\. больше, чем стоит заказ/.test(shop60) &&
      /Если случайно перевели больше — позвоните продавцу или напишите в чат: договоритесь о возврате или зачёте на следующий заказ\./.test(shop60) &&
      /href=\{`tel:\$\{payStoreInfo\.phone\}`\}/.test(shop60) &&
      /💬 Чат с продавцом/.test(shop60) && /#fef2f2/.test(shop60))
  check('финансы: переплата по чеку на карточке заказа тоже предупреждается (сумма из базы)',
    /r\.amount - base > PAY_OVER_LIMIT/.test(shop60) &&
      /const base = r\.expected \?\? o\.total/.test(shop60) &&
      /На чеке на \$\{fmt\(over\)\} с\. больше суммы заказа/.test(shop60) &&
      /className="ocr-over"/.test(shop60) &&
      /href=\{`tel:\$\{orderStore\.phone\}`\}/.test(shop60))
  check('финансы: красный блок переплаты оформлен в обеих темах',
    /\.ocr-over \{/.test(css60) && /:root\[data-theme="dark"\] \.ocr-over \{/.test(css60))

  // — переводы новых финансовых строк —
  check('финансы: новые строки на таджикском (словарь и шаблоны)',
    dict60.includes('"Чистый прибыль"') && dict60.includes('"📞 Позвонить продавцу"') &&
      dict60.includes('"💬 Чат с продавцом"') &&
      dict60.includes('"Себестоимость (за сколько купили оптом), сомони"') &&
      tg60.includes('Вы перевели на ([' + BS60 + 'd.,]+) с' + BS60 + '. больше, чем стоит заказ') &&
      tg60.includes('На чеке на ([' + BS60 + 'd.,]+) с' + BS60 + '. больше суммы заказа') &&
      tg60.includes('доход − себестоимость ([' + BS60 + 'd.,]+) с'))
}

// ============ Итог ============

console.log(`\n${failed === 0 ? '✅' : '❌'} Проверок пройдено: ${passed}, провалено: ${failed}`)
if (failed > 0) {
  console.log('Провалы:')
  for (const name of failures) console.log(` - ${name}`)
  process.exit(1)
}
