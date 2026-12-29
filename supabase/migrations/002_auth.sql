-- ============================================================
-- BozorTJ · 002_auth — регистрация и сброс пароля
-- Регистрация аккаунтов проходит через Supabase Auth (signUp
-- на клиенте, корректный bcrypt-хеш). RPC ниже финализирует
-- профиль: устанавливает роль, имя, телефон и создаёт магазин
-- для продавца. Сброс пароля — клиентский resetPasswordForEmail.
-- ============================================================

-- Добавляем колонки профиля: полное имя и телефон
alter table public.profiles add column if not exists full_name text not null default '';
alter table public.profiles add column if not exists phone text not null default '';

-- Финализация профиля после регистрации: роль, имя, телефон.
-- Для продавца также создаёт магазин (пробный доступ) и привязывает.
create or replace function public.set_profile_details(
  p_email text,
  p_role text,
  p_full_name text,
  p_phone text,
  p_store_name text default '',
  p_city text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
  v_store_id int;
begin
  select id into v_profile_id from public.profiles where email = lower(p_email);

  if p_role = 'seller' and coalesce(p_store_name, '') <> '' then
    -- создаём магазин продавца с пробным доступом
    insert into public.stores (name, type, city, phone, owner, emoji, color, access_status, plan_code)
    values (p_store_name, 'shop', p_city, p_phone, p_full_name, '🏪', '#2563eb', 'trial', 'trial')
    returning id into v_store_id;
  end if;

  if v_profile_id is null then
    -- профиль ещё не создан triggerом (редкий случай) — создаём
    insert into public.profiles (email, role, full_name, phone, store_id)
    values (lower(p_email), p_role, p_full_name, p_phone, v_store_id)
    returning id into v_profile_id;
  else
    update public.profiles
    set role = p_role,
        full_name = p_full_name,
        phone = p_phone,
        store_id = coalesce(v_store_id, store_id),
        updated_at = now()
    where id = v_profile_id;
  end if;

  return jsonb_build_object('ok', true, 'email', lower(p_email), 'role', p_role, 'store_id', v_store_id);
end;
$$;

-- Проверка существования email (для сброса пароля в любом окне входа)
create or replace function public.check_email_exists(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object('ok', true, 'exists',
    exists(select 1 from auth.users where email = lower(p_email)));
end;
$$;

-- Прежняя функция под общим именем (соответствует check_email_exists)
create or replace function public.admin_reset_password(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object('ok', true, 'exists',
    exists(select 1 from auth.users where email = lower(p_email)));
end;
$$;
