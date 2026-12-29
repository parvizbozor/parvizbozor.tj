-- ============================================================
-- BozorTJ · 009_register_by_login_compat — совместимость со старым клиентом
-- ============================================================
-- Зачем: опубликованный сайт (gh-pages) вызывает RPC `register_by_login`
-- и `login_by_login`. Прежняя версия `register_by_login` вставляла строку в
-- auth.users без aud/role/instance_id и без auth.identities — такой аккаунт
-- GoTrue найти не может, поэтому вход после регистрации не работал.
--
-- Здесь функция переписана так, чтобы создавать ровно те строки, которые
-- пишет сам GoTrue (aud, role, instance_id, токен-поля, auth.identities).
-- Аккаунт сразу готов к `signInWithPassword`, а профиль и магазин создаёт
-- `service_register_account` — как в схеме Edge Function `register-user`.
--
-- Функции снова доступны anon — иначе опубликованный клиент не сможет
-- регистрироваться. Когда фронтенд будет пересобран на Edge Function,
-- доступ можно закрыть (см. 008_auth_hardening.sql).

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
  v_raw text := btrim(coalesce(p_login, ''));
  v_handle text;
  v_email text;
  v_role text := lower(btrim(coalesce(p_role, 'buyer')));
  v_full text := btrim(coalesce(p_full_name, ''));
  v_store text := btrim(coalesce(p_store_name, ''));
  v_user_id uuid;
  v_result jsonb;
begin
  if v_raw = '' then
    return jsonb_build_object('ok', false, 'error', 'login_required');
  end if;
  if position('@' in v_raw) > 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_login');
  end if;

  -- та же нормализация, что в src/lib/login.ts
  v_handle := lower(regexp_replace(v_raw, '[\s+()-]', '', 'g'));
  if v_handle ~ '^992\d{9}$' then
    v_handle := substr(v_handle, 4);
  end if;
  if v_handle !~ '^[a-z0-9._-]{3,60}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_login');
  end if;

  if v_role not in ('buyer', 'seller') then
    return jsonb_build_object('ok', false, 'error', 'bad_role');
  end if;
  if p_password is null or length(p_password) < 6 then
    return jsonb_build_object('ok', false, 'error', 'password_too_short');
  end if;
  if length(v_full) < 2 then
    return jsonb_build_object('ok', false, 'error', 'full_name_required');
  end if;
  if v_role = 'seller' and length(v_store) < 2 then
    return jsonb_build_object('ok', false, 'error', 'store_name_required');
  end if;

  v_email := v_handle || '@bozortj.local';
  if exists (select 1 from auth.users where lower(email) = v_email) then
    return jsonb_build_object('ok', false, 'error', 'login_taken');
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token,
    is_sso_user, is_anonymous
  ) values (
    '00000000-0000-0000-0000-000000000000'::uuid,
    gen_random_uuid(),
    'authenticated',
    'authenticated',
    v_email,
    crypt(p_password, gen_salt('bf', 10)),
    now(),
    jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
    jsonb_build_object('login', v_handle, 'login_name', v_raw, 'full_name', v_full, 'phone', coalesce(p_phone, ''), 'role', v_role),
    now(), now(),
    '', '', '', '', '', '', '', '',
    false, false
  )
  returning id into v_user_id;

  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (
    v_user_id::text,
    v_user_id,
    jsonb_build_object('sub', v_user_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
    'email', now(), now()
  );

  v_result := public.service_register_account(
    v_user_id, v_handle, v_role, v_full, coalesce(p_phone, ''),
    case when v_role = 'seller' then v_store else '' end,
    case when btrim(coalesce(p_city, '')) <> '' then btrim(p_city) else 'Душанбе' end
  );

  return jsonb_build_object(
    'ok', true,
    'user_id', v_user_id,
    'login', v_handle,
    'email', v_email,
    'role', v_role,
    'store_id', v_result -> 'store_id'
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'login_taken');
end;
$$;

grant execute on function public.register_by_login(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.login_by_login(text, text) to anon, authenticated;

-- Проверка пары логин+пароль (старый клиент вызывает её перед signInWithPassword).
-- Важно: ищем auth-пользователя по профилю/email, а не по шаблону
-- `<логин>@bozortj.local` — иначе супер-админ с настоящим email не войдёт.

create or replace function public.login_by_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_raw text := btrim(coalesce(p_login, ''));
  v_handle text;
  v_profile public.profiles;
  v_user auth.users;
begin
  if v_raw = '' then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;

  v_handle := lower(regexp_replace(v_raw, '[\s+()-]', '', 'g'));
  if v_handle ~ '^992\d{9}$' then
    v_handle := substr(v_handle, 4);
  end if;

  select * into v_profile
    from public.profiles
   where lower(coalesce(login, '')) in (v_handle, lower(v_raw))
      or lower(coalesce(email, '')) in (v_handle, lower(v_raw), v_handle || '@bozortj.local', lower(v_raw) || '@bozortj.local')
   order by (lower(coalesce(login, '')) = v_handle) desc
   limit 1;

  if v_profile is null then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;

  select * into v_user from auth.users where id = v_profile.user_id;
  if v_user.id is null and coalesce(v_profile.email, '') <> '' then
    select * into v_user from auth.users where lower(email) = lower(v_profile.email) limit 1;
  end if;
  if v_user.id is null then
    select * into v_user from auth.users where lower(email) = v_handle || '@bozortj.local' limit 1;
  end if;

  if v_user.id is null then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
  if p_password is null or v_user.encrypted_password is null
     or crypt(p_password, v_user.encrypted_password) <> v_user.encrypted_password then
    return jsonb_build_object('ok', false, 'error', 'bad_password');
  end if;

  return jsonb_build_object(
    'ok', true,
    'login', coalesce(v_profile.login, v_handle),
    'role', v_profile.role,
    'store_id', v_profile.store_id,
    'full_name', v_profile.full_name,
    'phone', v_profile.phone,
    'email', v_user.email
  );
end;
$$;

grant execute on function public.login_by_login(text, text) to anon, authenticated;
