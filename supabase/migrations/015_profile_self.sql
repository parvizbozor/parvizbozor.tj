-- BozorTJ · 015 · Покупатель редактирует свой профиль.
--
-- 1. В профиле появляется город (для адреса доставки и «ближайшего филиала»).
-- 2. RPC update_my_profile(): имя, телефон, город — только для своей строки.
--    Логин и пароль меняются иначе: логин — через Edge Function «change-login»
--    (нужен сервисный ключ, чтобы поправить auth.users и auth.identities),
--    пароль — обычным supabase.auth.updateUser() из-под своей сессии.
--
-- Миграция идемпотентна.

alter table public.profiles
  add column if not exists city text not null default '';

-- Один логин — один аккаунт (без учёта регистра). Индекс создаём, если он не мешает:
-- при наличии дублей миграция не упадёт, а просто не создаст индекс.
create unique index if not exists profiles_login_unique
  on public.profiles (lower(login))
  where coalesce(login, '') <> '';

create or replace function public.update_my_profile(
  p_full_name text default null,
  p_phone text default null,
  p_city text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := nullif(btrim(coalesce(p_full_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_city text := nullif(btrim(coalesce(p_city, '')), '');
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;

  if v_name is not null and length(v_name) < 2 then
    return jsonb_build_object('ok', false, 'error', 'full_name_required');
  end if;

  update public.profiles
     set full_name = coalesce(v_name, full_name),
         display_name = coalesce(v_name, display_name),
         phone = coalesce(v_phone, phone),
         city = coalesce(v_city, city),
         updated_at = now()
   where user_id = v_uid;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.update_my_profile(text, text, text) from public;
grant execute on function public.update_my_profile(text, text, text) to authenticated, service_role;

-- Профиль всегда читается/пишется только для своей строки.
drop policy if exists profiles update own on public.profiles;
create policy profiles update own on public.profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
