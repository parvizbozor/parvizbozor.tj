// BozorTJ · Edge Function «admin-users» — точка входа Deno.
// Логика в core.ts. Деплой (проверка JWT включена — функция только для Парвиза):
//   supabase functions deploy admin-users
//
// Секреты: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (Supabase подставляет сам),
// SUPABASE_ANON_KEY / SUPABASE_PUBLISHABLE_KEY.

import { createAdminUsersHandler } from './core.ts'

const env = {
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  publicKey: Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '',
}

Deno.serve(createAdminUsersHandler({ env }))
