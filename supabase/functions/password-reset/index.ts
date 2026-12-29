// BozorTJ · Edge Function «password-reset» — точка входа Deno.
// Вся логика в core.ts (её проверяет scripts/test-registration.mjs в Node).
//
// Деплой (без проверки JWT — кнопку нажимает ещё не вошедший человек):
//   supabase functions deploy password-reset --no-verify-jwt
//
// Секреты: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (Supabase подставляет сам).
// Публичный ключ нужен только для вызовов Auth — берём стандартный.

import { createPasswordResetHandler } from './core.ts'

const env = {
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  publicKey: Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '',
  siteUrl: Deno.env.get('BOZOR_SITE_URL') || '',
}

Deno.serve(createPasswordResetHandler({ env }))
