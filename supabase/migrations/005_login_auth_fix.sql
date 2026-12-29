-- ============================================================
-- BozorTJ · 005_login_auth_fix — crypt() из схемы extensions
-- ============================================================
-- pgcrypto размещён в схеме extensions; RPC-функции с search_path=public
-- не видят crypt()/gen_salt(). Добавляем extensions в search_path.

create or replace function public.register_by_login(
  p_login text, p_password text, p_full_name text, p_phone text,
  p_role text, p_store_name text default '', p_city text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(p_login) || '@bozortj.local';
  v_store_id int;
begin
  if p_role not in ('buyer', 'seller') then
    return jsonb_build_object('ok', false, 'error', 'bad_role');
  end if;
  if p_login is null or trim(p_login) = '' then
    return jsonb_build_object('ok', false, 'error', 'login_required');
  end if;
  if p_password is null or length(p_password) < 6 then
    return jsonb_build_object('ok', false, 'error', 'password_too_short');
  end if;
  if exists (select 1 from auth.users where lower(email) = v_email) then
    return jsonb_build_object('ok', false, 'error', 'login_taken');
  end if;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, is_super_admin, raw_user_meta_data)
  select gen_random_uuid(), v_email, crypt(p_password, gen_salt('bf', 10)), now(), false,
         jsonb_build_object('login', p_login, 'full_name', p_full_name, 'phone', p_phone)
  where not exists (select 1 from auth.users where lower(email) = v_email);

  if p_role = 'seller' and coalesce(p_store_name, '') <> '' then
    insert into public.stores (name, type, city, phone, owner, emoji, color, access_status, plan_code)
    values (p_store_name, 'shop', p_city, p_phone, p_full_name, '🏪', '#2563eb', 'trial', 'trial')
    returning id into v_store_id;
  end if;

  insert into public.profiles (email, login, role, full_name, phone, store_id)
  values (v_email, p_login, p_role, p_full_name, p_phone, v_store_id)
  on conflict (email) do update set
    login = excluded.login,
    role = excluded.role,
    full_name = excluded.full_name,
    phone = excluded.phone,
    store_id = coalesce(excluded.store_id, public.profiles.store_id),
    updated_at = now();

  return jsonb_build_object('ok', true, 'login', p_login, 'role', p_role, 'store_id', v_store_id);
end;
$$;

create or replace function public.login_by_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(p_login) || '@bozortj.local';
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles where lower(login) = lower(p_login);
  if v_profile is null then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
  if not exists (
    select 1 from auth.users u
    where lower(u.email) = v_email
      and crypt(p_password, u.encrypted_password) = u.encrypted_password
  ) then
    return jsonb_build_object('ok', false, 'error', 'bad_password');
  end if;
  return jsonb_build_object(
    'ok', true,
    'login', v_profile.login,
    'role', v_profile.role,
    'store_id', v_profile.store_id,
    'full_name', v_profile.full_name,
    'phone', v_profile.phone
  );
end;
$$;

create or replace function public.admin_reset_login_password(p_login text, p_new_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(p_login) || '@bozortj.local';
begin
  if length(p_new_password) < 6 then
    return jsonb_build_object('ok', false, 'error', 'password_too_short');
  end if;
  update auth.users
  set encrypted_password = crypt(p_new_password, gen_salt('bf', 10)), updated_at = now()
  where lower(email) = v_email;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
  return jsonb_build_object('ok', true, 'login', p_login);
end;
$$;
