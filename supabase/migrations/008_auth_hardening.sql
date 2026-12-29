-- ============================================================
-- BozorTJ · 008_auth_hardening — закрытие прав и починка старых аккаунтов
-- ============================================================
-- Что делает:
--   1. удаляет мусорную отладочную функцию dbg_signin (проверка пароля анониму);
--   2. сбрасывает PUBLIC-права у ВСЕХ функций public и выдаёт их заново:
--      guest (anon) — только витрина и регистрация заказа,
--      authenticated — рабочие функции (внутри проверяются владелец/роль),
--      service_role — всё;
--   3. перекрывает дыры, которые оставались доступны анониму:
--      admin_set_profile_role, admin_assign_seller, admin_update_store,
--      admin_add_store, set_profile_details, register_by_login,
--      get_buyer_orders, update_order_status, get_order_payments,
--      upsert_payment_card, delete_payment_card;
--   4. ПОЧИНКА старых аккаунтов: пользователи, созданные прежней SQL-вставкой
--      в auth.users, не имеют aud/role/instance_id и строки в auth.identities —
--      GoTrue такой аккаунт не находит («Invalid login credentials»).
--      Здесь они дозаполняются до состояния, которое пишет сам GoTrue.
--
-- Безопасно запускать повторно (idempotent).

-- ============ 1. Мусор ============

drop function if exists public.dbg_signin(text, text);

-- ============ 2. Права на функции ============
-- Важно: у функций в PostgreSQL EXECUTE по умолчанию выдан роли PUBLIC,
-- поэтому `revoke ... from anon` сам по себе ничего не даёт. Сначала снимаем
-- PUBLIC, потом выдаём точно нужным ролям.

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon, authenticated', r.sig);
  end loop;
end;
$$;

-- service_role — все функции (нужен Edge Function и обслуживанию)
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  loop
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;

-- authenticated — рабочие функции, кроме служебных.
-- Служебные выдаются только service_role:
--   service_register_account, admin_reset_login_password, login_by_login,
--   register_by_login, set_profile_details, get_all_profiles,
--   admin_reset_password.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype <> 'trigger'::regtype
       and p.proname not in (
         'service_register_account', 'admin_reset_login_password', 'login_by_login',
         'register_by_login', 'set_profile_details', 'get_all_profiles', 'admin_reset_password',
         'handle_new_user', 'touch_updated_at'
       )
  loop
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end;
$$;

-- guest (ещё не вошёл) — только витрина, оформление заказа, оплата и проверки входа
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'get_catalog', 'get_products', 'get_stores', 'get_store', 'get_store_products',
         'get_store_payment_info', 'create_order', 'submit_payment_receipt',
         'check_login_exists', 'check_email_exists', 'get_my_profile', 'get_seller_access',
         'get_order_payments', 'get_buyer_orders', 'get_my_stores',
         'is_super_admin', 'can_manage_store'
       )
  loop
    execute format('grant execute on function %s to anon', r.sig);
  end loop;
end;
$$;

-- ============ 3. Функции с проверкой владельца/роли ============

-- Заказы покупателя: только свои (или Парвиз).
create or replace function public.get_buyer_orders(p_email text)
returns setof public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.is_super_admin() and v_email <> v_me then
    return;
  end if;
  return query
    select * from public.orders
     where lower(coalesce(buyer_email, '')) = v_email
     order by id desc;
end;
$$;

-- Чеки по заказу: владелец магазина, сам покупатель или Парвиз.
create or replace function public.get_order_payments(p_order_id int)
returns setof public.payment_submissions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    return;
  end if;
  if not public.is_super_admin()
     and not public.can_manage_store(v_order.store_id)
     and lower(coalesce(v_order.buyer_email, '')) <> v_me then
    return;
  end if;
  return query
    select * from public.payment_submissions
     where order_id = p_order_id
     order by id desc;
end;
$$;

-- Статус заказа: продавец своего магазина, Парвиз, либо покупатель (только отмена).
create or replace function public.update_order_status(
  p_order_id int,
  p_status text,
  p_payment_status text default null,
  p_delivery_info jsonb default null
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    return null;
  end if;

  if not public.is_super_admin()
     and not public.can_manage_store(v_order.store_id)
     and not (lower(coalesce(v_order.buyer_email, '')) = v_me and p_status = 'cancelled') then
    raise exception 'forbidden';
  end if;

  if p_payment_status is not null then
    update public.orders
       set status = coalesce(p_status, status),
           payment_status = p_payment_status,
           delivery_info = coalesce(p_delivery_info, delivery_info)
     where id = p_order_id
     returning * into v_order;
  else
    update public.orders
       set status = coalesce(p_status, status),
           delivery_info = coalesce(p_delivery_info, delivery_info)
     where id = p_order_id
     returning * into v_order;
  end if;

  return v_order;
end;
$$;

-- Карты магазина: только свой магазин (или Парвиз).
create or replace function public.upsert_payment_card(
  p_id int, p_store_id int, p_bank_code text, p_card_number text,
  p_recipient_name text, p_phone text, p_is_default boolean
)
returns public.seller_payment_cards
language plpgsql
security definer
set search_path = public
as $$
declare
  v_card public.seller_payment_cards;
begin
  if not public.can_manage_store(p_store_id) then
    raise exception 'forbidden';
  end if;

  if p_is_default then
    update public.seller_payment_cards set is_default = false where store_id = p_store_id;
  end if;

  if p_id = 0 or p_id is null then
    insert into public.seller_payment_cards
      (store_id, bank_code, card_number, recipient_name, phone, is_default, active)
    values
      (p_store_id, p_bank_code, p_card_number, p_recipient_name, p_phone, p_is_default, true)
    returning * into v_card;
  else
    update public.seller_payment_cards
       set bank_code = p_bank_code,
           card_number = p_card_number,
           recipient_name = p_recipient_name,
           phone = p_phone,
           is_default = p_is_default
     where id = p_id and store_id = p_store_id
     returning * into v_card;
  end if;

  return v_card;
end;
$$;

create or replace function public.delete_payment_card(p_id int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store_id int;
begin
  select store_id into v_store_id from public.seller_payment_cards where id = p_id;
  if v_store_id is null then
    return false;
  end if;
  if not public.can_manage_store(v_store_id) then
    raise exception 'forbidden';
  end if;
  delete from public.seller_payment_cards where id = p_id;
  return true;
end;
$$;

-- Обновление магазина: продавец — только свои контакты, Парвиз — всё.
create or replace function public.admin_update_store(
  p_id int, p_name text, p_type text, p_city text, p_address text, p_phone text, p_owner text,
  p_emoji text, p_color text, p_commission numeric, p_plan_code text, p_access text,
  p_paid_until date, p_platform_income numeric, p_sales_month numeric
)
returns public.stores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out public.stores;
  v_super boolean := public.is_super_admin();
begin
  if not public.can_manage_store(p_id) then
    raise exception 'forbidden';
  end if;

  update public.stores set
    name = coalesce(nullif(btrim(p_name), ''), name),
    type = coalesce(nullif(p_type, ''), type),
    city = coalesce(nullif(p_city, ''), city),
    address = coalesce(p_address, address),
    phone = coalesce(p_phone, phone),
    owner = coalesce(p_owner, owner),
    emoji = coalesce(nullif(p_emoji, ''), emoji),
    color = coalesce(nullif(p_color, ''), color),
    commission_percent = case when v_super then coalesce(p_commission, commission_percent) else commission_percent end,
    plan_code = case when v_super then coalesce(nullif(p_plan_code, ''), plan_code) else plan_code end,
    access_status = case when v_super then coalesce(nullif(p_access, ''), access_status) else access_status end,
    paid_until = case when v_super then p_paid_until else paid_until end,
    platform_income = case when v_super then coalesce(p_platform_income, platform_income) else platform_income end,
    sales_month = case when v_super then coalesce(p_sales_month, sales_month) else sales_month end
  where id = p_id
  returning * into v_out;

  return v_out;
end;
$$;

-- Новый магазин вручную — только Парвиз (продавцы создаются при регистрации).
create or replace function public.admin_add_store(
  p_name text, p_type text, p_city text, p_address text,
  p_phone text, p_owner text, p_emoji text, p_color text, p_main_category text
)
returns public.stores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.stores;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden';
  end if;

  insert into public.stores (name, type, main_category, city, address, phone, owner, emoji, color, access_status, plan_code, joined)
  values (
    p_name, coalesce(nullif(p_type, ''), 'shop'), coalesce(p_main_category, ''),
    coalesce(p_city, ''), coalesce(p_address, ''), coalesce(p_phone, ''), coalesce(p_owner, ''),
    coalesce(nullif(p_emoji, ''), '🏪'), coalesce(nullif(p_color, ''), '#2563eb'),
    'active', 'month', to_char(now(), 'DD.MM.YYYY')
  )
  returning * into v_store;

  return v_store;
end;
$$;

-- Роль профиля — только Парвиз.
create or replace function public.admin_set_profile_role(p_profile_id uuid, p_role text, p_store_id int)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden';
  end if;

  update public.profiles
     set role = p_role,
         store_id = p_store_id,
         updated_at = now()
   where id = p_profile_id
   returning * into v_profile;

  return v_profile;
end;
$$;

-- Привязка продавца по email — только Парвиз.
create or replace function public.admin_assign_seller(p_email text, p_store_id int, p_role text default 'seller')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not public.is_super_admin() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  update public.profiles
     set role = p_role,
         store_id = p_store_id,
         updated_at = now()
   where lower(email) = lower(btrim(p_email))
   returning jsonb_build_object('ok', true, 'email', email, 'role', role, 'store_id', store_id)
    into v_result;

  if v_result is null then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;
  return v_result;
end;
$$;

-- ============ 4. Починка аккаунтов, созданных прежней SQL-вставкой ============
-- GoTrue ищет пользователя по aud='authenticated' + instance_id и ждёт
-- непустые токен-поля; без этого вход невозможен.

update auth.users
   set aud = coalesce(nullif(aud, ''), 'authenticated'),
       role = coalesce(nullif(role, ''), 'authenticated'),
       instance_id = coalesce(instance_id, '00000000-0000-0000-0000-000000000000'::uuid),
       raw_app_meta_data = coalesce(raw_app_meta_data, jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'))),
       raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb),
       email_confirmed_at = coalesce(email_confirmed_at, now()),
       created_at = coalesce(created_at, now()),
       updated_at = coalesce(updated_at, now()),
       confirmation_token = coalesce(confirmation_token, ''),
       recovery_token = coalesce(recovery_token, ''),
       email_change_token_new = coalesce(email_change_token_new, ''),
       email_change = coalesce(email_change, ''),
       email_change_token_current = coalesce(email_change_token_current, ''),
       phone_change = coalesce(phone_change, ''),
       phone_change_token = coalesce(phone_change_token, ''),
       reauthentication_token = coalesce(reauthentication_token, '')
 where aud is null
    or role is null
    or instance_id is null
    or confirmation_token is null
    or recovery_token is null
    or email_change_token_new is null
    or email_change is null
    or email_change_token_current is null
    or phone_change is null
    or phone_change_token is null
    or reauthentication_token is null;

-- Строка личности (auth.identities) — без неё часть операций GoTrue ломается.
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text,
       u.id,
       jsonb_build_object(
         'sub', u.id::text,
         'email', lower(u.email),
         'email_verified', true,
         'phone_verified', false
       ),
       'email',
       now(), now(), now()
  from auth.users u
 where u.email is not null
   and not exists (select 1 from auth.identities i where i.user_id = u.id);

-- Профиль Парвиза — гарантированно владелец
update public.profiles
   set role = 'super_admin', login = coalesce(nullif(login, ''), 'parviz'), updated_at = now()
 where lower(email) = 'parvizbozor.tj@gmail.com';

-- ============ 5. Отчёт ============
select
  (select count(*) from auth.users u where u.aud = 'authenticated') as users_with_aud,
  (select count(*) from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id)) as users_without_identity,
  (select count(*) from public.profiles where role = 'super_admin') as super_admins,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'dbg_signin') as dbg_signin_left;
