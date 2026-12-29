-- ============================================================
-- BozorTJ · 004_login_auth — аккаунты по логину + пароль (без Email)
-- ============================================================
-- Покупатели и продавцы регистрируются ТОЛЬКО по логину и паролю,
-- как в SmartMaktab (учитель создаёт аккаунт без email).
-- Email нужен только супер-админу Парвизу.
-- Внутри Supabase Auth для логин-аккаунтов используется синтетический
-- email: <логин>@bozortj.local — пользователь его никогда не видит.

-- Логин в профилях
alter table public.profiles add column if not exists login text;
create unique index if not exists profiles_login_key on public.profiles (lower(login));

-- ============ RPC: регистрация по логину ============

create or replace function public.register_by_login(
  p_login text, p_password text, p_full_name text, p_phone text,
  p_role text, p_store_name text default '', p_city text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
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

  -- auth-аккаунт с синтетическим email (триггер создаст профиль)
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, is_super_admin, raw_user_meta_data)
  select gen_random_uuid(), v_email, crypt(p_password, gen_salt('bf', 10)), now(), false,
         jsonb_build_object('login', p_login, 'full_name', p_full_name, 'phone', p_phone)
  where not exists (select 1 from auth.users where lower(email) = v_email);

  -- продавец: создаём магазин с пробным доступом
  if p_role = 'seller' and coalesce(p_store_name, '') <> '' then
    insert into public.stores (name, type, city, phone, owner, emoji, color, access_status, plan_code)
    values (p_store_name, 'shop', p_city, p_phone, p_full_name, '🏪', '#2563eb', 'trial', 'trial')
    returning id into v_store_id;
  end if;

  -- профиль: role, login, детали (триггер уже создал с 'pending')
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

-- ============ RPC: вход по логину + пароль ============

create or replace function public.login_by_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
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

-- ============ RPC: проверка существования логина ============

create or replace function public.check_login_exists(p_login text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object('ok', true, 'exists',
    exists(select 1 from public.profiles where lower(login) = lower(p_login)));
end;
$$;

-- ============ RPC: сброс пароля по логину (админ Парвиз делает) ============

create or replace function public.admin_reset_login_password(p_login text, p_new_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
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

-- ============ RPC: выдать доступ продавцу по логину ============

create or replace function public.admin_assign_seller_by_login(p_login text, p_store_id int, p_role text default 'seller')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
  set role = p_role, store_id = p_store_id, updated_at = now()
  where lower(login) = lower(p_login)
  returning jsonb_build_object('ok', true, 'login', login, 'role', role, 'store_id', store_id);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
end;
$$;

-- ============ RPC: профиль по логину ============

create or replace function public.get_profile_by_login(p_login text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles where lower(login) = lower(p_login);
  if v_profile is null then
    return 'null'::jsonb;
  end if;
  return jsonb_build_object(
    'login', v_profile.login,
    'email', v_profile.email,
    'role', v_profile.role,
    'store_id', v_profile.store_id,
    'full_name', v_profile.full_name,
    'phone', v_profile.phone
  );
end;
$$;

-- ============ Обновляем get_my_profile: добавляем login ============

create or replace function public.get_my_profile()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'profile', coalesce((select jsonb_build_object('id',p.id,'email',p.email,'login',p.login,'role',p.role,'store_id',p.store_id,'display_name',p.display_name,'full_name',p.full_name,'phone',p.phone)
      from public.profiles p where p.user_id = auth.uid()), 'null'::jsonb),
    'email', coalesce(auth.jwt() ->> 'email', '')
  )
$$;

-- Триггер: профиль при регистрации (обновляем по email, если профиль уже есть)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, email, role)
  values (new.id, coalesce(new.email, ''), 'pending')
  on conflict (email) do update
    set user_id = excluded.user_id,
        role = excluded.role,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============ Супер-админ Парвиз (реальный email) ============

insert into auth.users (id, email, encrypted_password, email_confirmed_at, is_super_admin, raw_user_meta_data)
select gen_random_uuid(), 'parvizbozor.tj@gmail.com', crypt('vCZjq5TUamn@PUZ@msJU', gen_salt('bf', 10)), now(), true,
       jsonb_build_object('full_name', 'Парвиз', 'role', 'super_admin')
where not exists (select 1 from auth.users where lower(email) = 'parvizbozor.tj@gmail.com');

insert into public.profiles (email, login, role, display_name)
values ('parvizbozor.tj@gmail.com', 'parviz', 'super_admin', 'Парвиз')
on conflict (email) do update set role = 'super_admin', login = 'parviz', updated_at = now();
