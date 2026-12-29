import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, IS_LIVE_MODE } from '../config'

// Реальный Supabase-клиент (только когда ключ настроен).
export const IS_LIVE = IS_LIVE_MODE

// Ссылка из письма «сброс пароля» приходит параметрами в адресе страницы:
//   #access_token=…&type=recovery      → надо сразу предложить новый пароль
//   #error=…&error_description=…       → ссылка истекла/уже использована
// Читаем ДО создания клиента: supabase-js вычищает hash при инициализации,
// и после этого отличить вход по ссылке от обычного входа нельзя.
function readAuthLinkParams(): URLSearchParams {
  if (typeof window === 'undefined' || !window.location) return new URLSearchParams()
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : ''
  const search = window.location.search.startsWith('?') ? window.location.search.slice(1) : ''
  return new URLSearchParams(hash || search)
}

const authLink = readAuthLinkParams()

/** Пришли по ссылке «сброс пароля» из письма. */
export const PASSWORD_RECOVERY_LINK = authLink.get('type') === 'recovery'
/** Ссылка битая: `otp_expired`, `access_denied` и т.п. */
export const AUTH_LINK_ERROR = authLink.get('error_description') || authLink.get('error') || ''

export const supabase: SupabaseClient | null = IS_LIVE
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true },
    })
  : null

export function isOnline() {
  return IS_LIVE
}

/**
 * Ждём, пока supabase-js восстановит сохранённую сессию из хранилища.
 * Без этого при обновлении страницы первый запрос уходил без входа и панель
 * «выкидывала» человека из аккаунта.
 */
export async function waitForSession(timeoutMs = 6000) {
  if (!supabase) return null
  const { data } = await supabase.auth.getSession()
  if (data.session) return data.session
  return await new Promise<Session | null>((resolve) => {
    let done = false
    let unsub: (() => void) | null = null
    const finish = (value: Session | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      unsub?.()
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) finish(session)
    })
    unsub = () => sub.subscription.unsubscribe()
  })
}

/** true, если человек уже вошёл (сессия восстановлена). */
export async function hasSession(): Promise<boolean> {
  if (!supabase) return false
  const session = await waitForSession()
  return Boolean(session)
}

// Безопасный вызов: в демо-режиме возвращает null.
export async function rpc<T = any>(name: string, params: Record<string, unknown> = {}): Promise<T | null> {
  if (!supabase) return null
  const { data, error } = await supabase.rpc(name, params)
  if (error) {
    console.warn('rpc error', name, error)
    return null
  }
  return (data as T) ?? null
}

/**
 * Вызов RPC с текстом ошибки (для случаев, когда важно объяснить покупателю,
 * что именно не так: «не хватает на складе филиала», «филиал не принимает заказы»).
 */
export async function rpcResult<T = any>(
  name: string,
  params: Record<string, unknown> = {},
): Promise<{ data: T | null; error: string }> {
  if (!supabase) return { data: null, error: '' }
  const { data, error } = await supabase.rpc(name, params)
  if (error) {
    console.warn('rpc error', name, error)
    return { data: null, error: error.message || 'rpc_error' }
  }
  return { data: (data as T) ?? null, error: '' }
}

export async function select<T = any>(table: string, query = ''): Promise<T[]> {
  if (!supabase) return []
  const { data, error } = await supabase.from(table).select(query)
  if (error) {
    console.warn('select error', table, error)
    return []
  }
  return (data as T[]) ?? []
}

export async function invokeFunction<T = any>(slug: string, body: Record<string, unknown> = {}): Promise<T | null> {
  if (!supabase) return null
  const { data, error } = await supabase.functions.invoke(slug, body)
  if (error) {
    console.warn('function error', slug, error)
    return null
  }
  return (data as T) ?? null
}
