// BozorTJ · Edge Function «register-user» — точка входа Deno.
// Вся логика в core.ts (её же проверяет scripts/test-registration.mjs в Node).
//
// Деплой (обязательно без проверки JWT — регистрируется ещё гость):
//   supabase functions deploy register-user --no-verify-jwt
//
// Секреты функции: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
// (первые два Supabase подставляет сам; публичный ключ можно задать секретом).

import { createRegisterHandler } from './core.ts'

const env = {
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  publicKey: Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '',
}

Deno.serve(createRegisterHandler({ env }))
