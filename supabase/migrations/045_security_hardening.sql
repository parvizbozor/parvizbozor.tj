-- 045: безопасность — закрываем дыры, найденные при проверке живой базы 30.12.2026.
--
-- 1) Функции «выдать доступ продавцу», переключение категорий, промокоды и города доставки
--    теперь только для владельца платформы (is_super_admin()).
--    Продавец создаёт себе филиал со своим логином и паролем через Edge Function «branch-user»
--    (она проверяет, что филиал — часть его сети), а не через admin_assign_seller_by_login.
-- 2) order_by_id_or_number (полная строка заказа) больше не выдаётся наружу: только postgres/service_role.
--    Гости получают заказ по номеру через создание заказа и подпись чека, а не через общий перебор.
-- 3) get_order_receipt (фото чека) — только владельцу или продавцу этого магазина.
-- 4) Служебные функции (автопауза, уведомления о тарифе, старые login/register) — не для anon/authenticated.
-- 5) Лимит попыток: вход 3 раза за 5 минут, регистрация 3 раза за 10 минут,
--    проверка чека 3 раза за минуту, отправка чека за заказ 3 раза за 10 минут.
-- 6) Свои категории магазина у продавца убираем: категории ведёт только Парвиз.

-- ============ 0. Таблица лимитов и функция проверки ============

create table if not exists public.rate_limits (
  key text primary key,
  attempts integer not null default 0,
  window_start timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.rate_limits enable row level security;
revoke all on table public.rate_limits from public, anon, authenticated;

create or replace function public.rate_limit_check(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_att integer;
  v_start timestamptz;
begin
  if p_key is null or btrim(p_key) = '' then
    return true;
  end if;

  select attempts, window_start into v_att, v_start
    from public.rate_limits
   where key = p_key
   for update;

  if not found then
    insert into public.rate_limits (key, attempts, window_start, updated_at)
    values (p_key, 1, now(), now());
    -- редко подчищаем старые записи, чтобы таблица не росла
    if random() < 0.02 then
      delete from public.rate_limits where updated_at < now() - interval '2 days';
    end if;
    return greatest(1, p_max) >= 1;
  end if;

  if v_start < now() - make_interval(secs => greatest(1, p_window_seconds)) then
    update public.rate_limits
       set attempts = 1, window_start = now(), updated_at = now()
     where key = p_key;
    return greatest(1, p_max) >= 1;
  end if;

  v_att := v_att + 1;
  update public.rate_limits set attempts = v_att, updated_at = now() where key = p_key;
  return v_att <= greatest(1, p_max);
end;
$$;

revoke all on function public.rate_limit_check(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_check(text, integer, integer) to postgres, service_role;

-- ============ 1. Выдача доступа продавцу — только владелец ============

create or replace function public.admin_assign_seller_by_login(p_login text, p_store_id integer, p_role text default 'seller')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_login text;
  v_role text;
  v_store integer;
begin
  if not public.is_super_admin() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  update public.profiles
     set role = p_role,
         store_id = p_store_id,
         updated_at = now()
   where lower(login) = lower(p_login)
  returning login, role, store_id into v_login, v_role, v_store;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;

  return jsonb_build_object('ok', true, 'login', v_login, 'role', v_role, 'store_id', v_store);
end;
$$;

revoke all on function public.admin_assign_seller_by_login(text, integer, text) from public;
grant execute on function public.admin_assign_seller_by_login(text, integer, text) to authenticated, service_role;

-- ============ 2. Категории, промокоды, города — только владелец ============

create or replace function public.admin_toggle_category(p_slug text, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_super_admin() then
    return false;
  end if;
  update public.categories set active = p_active where slug = p_slug;
  return true;
end;
$$;

create or replace function public.admin_upsert_promo(p_id integer, p_code text, p_percent numeric, p_description text, p_expires text, p_active boolean)
returns public.promos
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_promo public.promos;
begin
  if public.my_role() not in ('seller', 'super_admin', 'admin') then
    return null;
  end if;

  if p_id = 0 then
    insert into public.promos (code, percent, description, expires, active)
    values (p_code, p_percent, p_description, p_expires, p_active)
    returning * into v_promo;
  else
    update public.promos
       set code = p_code, percent = p_percent, description = p_description, expires = p_expires, active = p_active
     where id = p_id
     returning * into v_promo;
  end if;
  return v_promo;
end;
$$;

create or replace function public.admin_upsert_zone(p_id integer, p_city text, p_cost numeric, p_free_from numeric, p_days text)
returns public.zones
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_zone public.zones;
begin
  if public.my_role() not in ('seller', 'super_admin', 'admin') then
    return null;
  end if;

  if p_id = 0 then
    insert into public.zones (city, cost, free_from, days)
    values (p_city, p_cost, p_free_from, p_days)
    returning * into v_zone;
  else
    update public.zones
       set city = p_city, cost = p_cost, free_from = p_free_from, days = p_days
     where id = p_id
     returning * into v_zone;
  end if;
  return v_zone;
end;
$$;

create or replace function public.admin_delete_zone(p_id integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.my_role() not in ('seller', 'super_admin', 'admin') then
    return false;
  end if;
  delete from public.zones where id = p_id;
  return true;
end;
$$;

revoke all on function public.admin_toggle_category(text, boolean) from public;
revoke all on function public.admin_upsert_promo(integer, text, numeric, text, text, boolean) from public;
revoke all on function public.admin_upsert_zone(integer, text, numeric, numeric, text) from public;
revoke all on function public.admin_delete_zone(integer) from public;

grant execute on function public.admin_toggle_category(text, boolean) to authenticated, service_role;
grant execute on function public.admin_upsert_promo(integer, text, numeric, text, text, boolean) to authenticated, service_role;
grant execute on function public.admin_upsert_zone(integer, text, numeric, numeric, text) to authenticated, service_role;
grant execute on function public.admin_delete_zone(integer) to authenticated, service_role;

-- ============ 3. Список покупателей — только владелец ============

create or replace function public.admin_buyers()
returns table (
  user_id uuid,
  login text,
  email text,
  phone text,
  full_name text,
  city text,
  orders_count integer,
  orders_total numeric,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.user_id,
         coalesce(nullif(p.login, ''), split_part(coalesce(p.email, ''), '@', 1)) as login,
         coalesce(nullif(p.contact_email, ''), p.email) as email,
         p.phone,
         coalesce(nullif(p.full_name, ''), p.display_name) as full_name,
         p.city,
         (select count(*)::int from public.orders o where o.buyer_email in (p.email, p.contact_email) or (p.phone is not null and o.phone = p.phone)),
         (select coalesce(sum(o.total), 0) from public.orders o where o.buyer_email in (p.email, p.contact_email) or (p.phone is not null and o.phone = p.phone)),
         p.created_at
    from public.profiles p
   where coalesce(p.role, 'buyer') = 'buyer'
     and public.is_super_admin()
   order by p.created_at desc nulls last;
$$;

revoke all on function public.admin_buyers() from public;
grant execute on function public.admin_buyers() to authenticated, service_role;

-- ============ 4. Чек заказа — только владелец или продавец этого магазина ============

create or replace function public.get_order_receipt(p_order_id integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders;
  v_out jsonb;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then
    return '{}'::jsonb;
  end if;

  if not (public.is_super_admin() or public.in_my_chain(v_order.store_id)) then
    return '{}'::jsonb;
  end if;

  select jsonb_build_object(
           'id', s.id,
           'amount', s.amount_declared,
           'status', s.status,
           'receipt_url', s.receipt_url,
           'provider', s.provider_code,
           'created_at', s.created_at,
           'status_confirmed', s.status_confirmed,
           'note', s.review_note,
           'recipient', s.recipient_account,
           'receipt_number', s.receipt_number,
           'receipt_at', s.receipt_at,
           'ocr_text', left(coalesce(s.ocr_text, ''), 2000)
         )
    into v_out
    from public.payment_submissions s
   where s.order_id = v_order.id
   order by s.id desc
   limit 1;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;

revoke all on function public.get_order_receipt(integer) from public, anon;
grant execute on function public.get_order_receipt(integer) to authenticated, service_role;

-- ============ 5. Полная строка заказа — только сервер ============

revoke all on function public.order_by_id_or_number(integer) from public, anon, authenticated;
grant execute on function public.order_by_id_or_number(integer) to postgres, service_role;

-- ============ 6. Служебные функции — не для наружу ============

revoke all on function public.run_store_autopause() from public, anon;
grant execute on function public.run_store_autopause() to authenticated, service_role;

revoke all on function public.run_plan_expiring_notices() from public, anon;
grant execute on function public.run_plan_expiring_notices() to authenticated, service_role;

-- старая функция отправки чека (клиент её не использует — у него submit_payment_receipt_v2)
revoke all on function public.submit_payment_receipt(integer, text, text, numeric, text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.submit_payment_receipt(integer, text, text, numeric, text, jsonb, text, boolean) to postgres, service_role;

-- ============ 7. Свои категории магазина убираем (категории ведёт только Парвиз) ============

revoke all on function public.seller_save_category(text, text, text, text, integer, boolean) from public, anon, authenticated;
revoke all on function public.seller_add_subcategory(text, text, text) from public, anon, authenticated;
revoke all on function public.seller_hide_category(text, boolean) from public, anon, authenticated;
revoke all on function public.seller_delete_category(text) from public, anon, authenticated;

grant execute on function public.seller_save_category(text, text, text, text, integer, boolean) to postgres, service_role;
grant execute on function public.seller_add_subcategory(text, text, text) to postgres, service_role;
grant execute on function public.seller_hide_category(text, boolean) to postgres, service_role;
grant execute on function public.seller_delete_category(text) to postgres, service_role;

-- ============ 8. Лимит попыток входа / регистрации / чеков ============

-- Вход по логину: старые тела переименовываем в _core, наружу отдаём обёртку с лимитом.
do $$
begin
  if exists (select 1 from pg_proc where proname = 'login_by_login' and pronamespace = 'public'::regnamespace)
     and not exists (select 1 from pg_proc where proname = '_login_by_login_core' and pronamespace = 'public'::regnamespace) then
    alter function public.login_by_login(text, text) rename to _login_by_login_core;
  end if;
end
$$;

revoke all on function public._login_by_login_core(text, text) from public, anon, authenticated;
grant execute on function public._login_by_login_core(text, text) to postgres, service_role;

create or replace function public.login_by_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check('login:' || lower(btrim(coalesce(p_login, ''))), 3, 300) then
      return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
    end if;
  end if;
  return public._login_by_login_core(p_login, p_password);
end;
$$;

revoke all on function public.login_by_login(text, text) from public;
grant execute on function public.login_by_login(text, text) to anon, authenticated, service_role;

-- Регистрация по логину (старая, через неё уже не регистрируем, но лимит ставим).
do $$
begin
  if exists (select 1 from pg_proc where proname = 'register_by_login' and pronamespace = 'public'::regnamespace)
     and not exists (select 1 from pg_proc where proname = '_register_by_login_core' and pronamespace = 'public'::regnamespace) then
    alter function public.register_by_login(text, text, text, text, text, text, text) rename to _register_by_login_core;
  end if;
end
$$;

revoke all on function public._register_by_login_core(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public._register_by_login_core(text, text, text, text, text, text, text) to postgres, service_role;

create or replace function public.register_by_login(p_login text, p_password text, p_full_name text, p_phone text, p_role text, p_store_name text default ''::text, p_city text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check('register:' || lower(btrim(coalesce(p_login, ''))), 3, 600) then
      return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
    end if;
  end if;
  return public._register_by_login_core(p_login, p_password, p_full_name, p_phone, p_role, p_store_name, p_city);
end;
$$;

revoke all on function public.register_by_login(text, text, text, text, text, text, text) from public;
grant execute on function public.register_by_login(text, text, text, text, text, text, text) to anon, authenticated, service_role;

-- Проверка «этот чек уже использовали»: лимит 3 раза в минуту на один чек.
-- Внутренние вызовы (из функций и из Edge Function под service_role) не лимитируются.
do $$
begin
  if exists (select 1 from pg_proc where proname = 'receipt_used_anywhere' and pronamespace = 'public'::regnamespace)
     and not exists (select 1 from pg_proc where proname = '_receipt_used_anywhere_core' and pronamespace = 'public'::regnamespace) then
    alter function public.receipt_used_anywhere(text, text, text) rename to _receipt_used_anywhere_core;
  end if;
end
$$;

revoke all on function public._receipt_used_anywhere_core(text, text, text) from public, anon, authenticated;
grant execute on function public._receipt_used_anywhere_core(text, text, text) to postgres, service_role;

create or replace function public.receipt_used_anywhere(p_tx text, p_hash text default null, p_ocr_text text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check(
      'receipt:' || coalesce(nullif(btrim(coalesce(p_tx, '')), ''), md5(coalesce(p_hash, '') || coalesce(p_ocr_text, '') || 'x')),
      3, 60
    ) then
      return jsonb_build_object('found', false, 'error', 'too_many_attempts');
    end if;
  end if;
  return public._receipt_used_anywhere_core(p_tx, p_hash, p_ocr_text);
end;
$$;

revoke all on function public.receipt_used_anywhere(text, text, text) from public;
grant execute on function public.receipt_used_anywhere(text, text, text) to anon, authenticated, service_role;

-- Отправка чека за заказ: лимит 3 раза в 10 минут на один заказ.
do $$
begin
  if exists (select 1 from pg_proc where proname = 'submit_payment_receipt_v2' and pronamespace = 'public'::regnamespace)
     and not exists (select 1 from pg_proc where proname = '_submit_payment_receipt_v2_core' and pronamespace = 'public'::regnamespace) then
    alter function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text)
      rename to _submit_payment_receipt_v2_core;
  end if;
end
$$;

revoke all on function public._submit_payment_receipt_v2_core(integer, numeric, text, text, text, boolean, jsonb, text, text) from public, anon, authenticated;
grant execute on function public._submit_payment_receipt_v2_core(integer, numeric, text, text, text, boolean, jsonb, text, text) to postgres, service_role;

create or replace function public.submit_payment_receipt_v2(
  p_order_id integer,
  p_amount numeric default null,
  p_provider text default 'dcity',
  p_ocr_text text default '',
  p_receipt_url text default '',
  p_status_confirmed boolean default false,
  p_payload jsonb default '{}'::jsonb,
  p_recipient_account text default '',
  p_receipt_hash text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check('pay:' || coalesce(p_order_id::text, '0'), 3, 600) then
      return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
    end if;
  end if;
  return public._submit_payment_receipt_v2_core(
    p_order_id, p_amount, p_provider, p_ocr_text, p_receipt_url,
    p_status_confirmed, p_payload, p_recipient_account, p_receipt_hash
  );
end;
$$;

revoke all on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text) from public;
grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text) to anon, authenticated, service_role;