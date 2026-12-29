// Публичная конфигурация BozorTJ для клиента.
// Публичные ключи безопасны для кода — доступ на сервере защищается RLS.
// Заполните SUPABASE_PUBLISHABLE_KEY (анон-ключ) из Project Settings → API.
// По优先ности: переменные окружения (VITE_*) → хардкод.

const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined
const envKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const SUPABASE_URL =
  envUrl || 'https://frqsaojckmhfwfxgaxfr.supabase.co'

export const SUPABASE_PUBLISHABLE_KEY =
  envKey || 'sb_publishable_2-6RM40z2DNYDtqNL8CbQQ_YJfwaJ3N'

// Режим «онлайн»: ключ настроен → приложение работает с сервером.
// Без настроенного ключа — демо-режим (данные в браузере).
export const IS_LIVE_MODE =
  SUPABASE_URL.startsWith('https://') &&
  SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_') &&
  !SUPABASE_PUBLISHABLE_KEY.includes('REPLACE_WITH')
