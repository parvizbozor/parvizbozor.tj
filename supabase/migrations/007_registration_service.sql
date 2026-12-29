-- ============================================================
-- BozorTJ · 007_registration_service — рабочая регистрация по логину
-- ============================================================
-- Схема как в SmartMaktab (smartmaktabtj/smartmaktab):
--   Edge Function «register-user» (service_role) создаёт аккаунт через
--   Официальный Supabase Auth Admin API, затем вызывает RPC
--   public.service_register_account(...), которая пишет профиль и создаёт
--   магазин продавцу. Прямая запись в auth.users (004_login_auth.sql)
--   больше не используется: она ломала signInWithPassword.
--
-- Эта миграция:
--   1. гарантирует нужные колонки профиля;
--   2. исправляет триггер public.handle_new_user (логин/имя/телефон);
--   3. создаёт service_register_account (доступна только service_role);
--   4. добавляет помощники public.is_super_admin / public.can_manage_store;
--   5. закрывает дыры в правах: сброс пароля, чужие товары, чужие заказы.
--
-- Файл безопасно запускать повторно (idempotent).

-- ============ 1. Колонки профиля ============

alter table public.profiles add column if not exists full_name text not null default '';
alter table public.profiles add column if not exists phone text not null default '';
alter table public.profiles add column if not exists login text;
create unique index if not exists profiles_login_key on public.profiles (lower(login));
create index if not exists profiles_email_lower_idx on public.profiles (lower(email));

-- Старые логин-аккаунты: восстанавливаем login из синтетического email
update public.profiles
   set login = split_part(lower(email), '@', 1)
 where login is null
   and lower(email) like '%@bozortj.local';

-- Парвиз — всегда супер-админ (профиль уже должен существовать)
update public.profiles
   set role = 'super_admin', updated_at = now()
 where lower(email) = 'parvizbozor.tj@gmail.com'
   and role <> 'super_admin';

-- ============ 2. Триггер профиля при создании auth-пользователя ============
-- Заполняет login/full_name/phone из user_metadata (их передаёт Edge Function)
-- и не падает, если профиль с таким email уже есть.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(coalesce(new.email, ''));
  v_login text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'login', new.raw_user_meta_data ->> 'login_name', '')));
  v_full text := coalesce(new.raw_user_meta_data ->> 'full_name', '');
  v_phone text := coalesce(new.raw_user_meta_data ->> 'phone', '');
begin
  -- владелец платформы получает роль автоматически, даже если аккаунт создан
  -- вручную в Supabase Dashboard (Authentication → Users → Add user)
  if v_email = 'parvizbozor.tj@gmail.com' then
    v_login := coalesce(nullif(v_login, ''), 'parviz');
  end if;

  -- профиль с таким email уже есть → привязываем к новому auth-пользователю
  update public.profiles
     set user_id = new.id,
         login = coalesce(nullif(v_login, ''), login),
         role = case when v_email = 'parvizbozor.tj@gmail.com' then 'super_admin' else role end,
         full_name = case when btrim(v_full) <> '' then v_full else full_name end,
         phone = case when btrim(v_phone) <> '' then v_phone else phone end,
         updated_at = now()
   where lower(email) = v_email;
  if found then
    return new;
  end if;

  insert into public.profiles (user_id, email, login, role, full_name, phone)
  values (
    new.id,
    v_email,
    nullif(v_login, ''),
    case when v_email = 'parvizbozor.tj@gmail.com' then 'super_admin' else 'pending' end,
    v_full,
    v_phone
  );

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============ 3. Помощники прав ============

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.user_id = auth.uid() and p.role = 'super_admin'
  )
$$;

create or replace function public.can_manage_store(p_store_id int)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.user_id = auth.uid()
       and (p.role = 'super_admin' or (p.store_id is not null and p.store_id = p_store_id))
  )
$$;

-- ============ 4. RPC регистрации (только service_role) ============
-- Вызывается из Edge Function «register-user» после создания auth-аккаунта.

create or replace function public.service_register_account(
  p_user_id uuid,
  p_login text,
  p_role text,
  p_full_name text default '',
  p_phone text default '',
  p_store_name text default '',
  p_city text default 'Душанбе'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_role text := lower(btrim(coalesce(p_role, 'buyer')));
  v_email text;
  v_full text := btrim(coalesce(p_full_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_store_name text := btrim(coalesce(p_store_name, ''));
  v_city text := coalesce(nullif(btrim(coalesce(p_city, '')), ''), 'Душанбе');
  v_store_id int;
  v_profile_id uuid;
begin
  if p_user_id is null then
    raise exception 'user_id_required';
  end if;
  if v_role not in ('buyer', 'seller') then
    raise exception 'bad_role';
  end if;
  if v_login = '' then
    raise exception 'login_required';
  end if;

  select lower(coalesce(email, '')) into v_email from auth.users where id = p_user_id;
  if v_email is null or v_email = '' then
    v_email := v_login || '@bozortj.local';
  end if;

  -- продавец: новый магазин с пробным доступом
  if v_role = 'seller' and v_store_name <> '' then
    insert into public.stores
      (name, type, city, phone, owner, emoji, color, access_status, plan_code, owner_user_id, joined)
    values
      (v_store_name, 'shop', v_city, v_phone, v_full, '🏪', '#2563eb', 'trial', 'trial', p_user_id,
       to_char(now(), 'DD.MM.YYYY'))
    returning id into v_store_id;
  end if;

  -- ищем профиль: сначала по auth-пользователю, потом по email
  select id into v_profile_id from public.profiles where user_id = p_user_id;
  if v_profile_id is null then
    select id into v_profile_id from public.profiles where lower(email) = v_email limit 1;
  end if;

  -- убираем возможные «осиротевшие» профили с тем же email
  delete from public.profiles
   where user_id is null
     and lower(email) = v_email
     and id <> coalesce(v_profile_id, '00000000-0000-0000-0000-000000000000'::uuid);

  if v_profile_id is null then
    insert into public.profiles (user_id, email, login, role, full_name, phone, store_id)
    values (p_user_id, v_email, v_login, v_role, v_full, v_phone, v_store_id)
    returning id into v_profile_id;
  else
    -- не оставляем вторую строку с тем же user_id
    delete from public.profiles where user_id = p_user_id and id <> v_profile_id;
    update public.profiles
       set user_id = p_user_id,
           email = v_email,
           login = v_login,
           role = v_role,
           full_name = v_full,
           phone = v_phone,
           store_id = coalesce(v_store_id, store_id),
           updated_at = now()
     where id = v_profile_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'profile_id', v_profile_id,
    'login', v_login,
    'email', v_email,
    'role', v_role,
    'store_id', v_store_id,
    'store_name', case when v_store_id is null then null else v_store_name end
  );
end;
$$;

revoke all on function public.service_register_account(uuid, text, text, text, text, text, text) from public;
revoke all on function public.service_register_account(uuid, text, text, text, text, text, text) from anon, authenticated;
grant execute on function public.service_register_account(uuid, text, text, text, text, text, text) to service_role;

-- Проверка «логин занят?» — нужна форме регистрации
create or replace function public.check_login_exists(p_login text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'ok', true,
    'exists', exists (
      select 1 from public.profiles
       where lower(login) = lower(btrim(coalesce(p_login, '')))
    )
  )
$$;

grant execute on function public.check_login_exists(text) to anon, authenticated;

-- ============ 5. Закрываем дыры в правах ============

-- 5.1 Сброс пароля по логину. Старое RPC было доступно АНОНИМУ — любой мог
--     сменить пароль любому логину. Теперь только Edge Function «admin-users».
-- 5.2 Проверка пароля по логину (старый способ входа) — тоже наружу не нужна:
--     вход теперь штатный, через Supabase Auth (signInWithPassword).
-- 5.3 Список всех профилей (email/логины) — не для клиента.
--     Функции могут отсутствовать, если прежние миграции не применялись,
--     поэтому права меняем безопасно (динамический SQL).
do $$
begin
  begin
    execute 'revoke all on function public.admin_reset_login_password(text, text) from public, anon, authenticated';
    execute 'grant execute on function public.admin_reset_login_password(text, text) to service_role';
  exception when undefined_function then null;
  end;

  begin
    execute 'revoke all on function public.login_by_login(text, text) from public, anon, authenticated';
    execute 'grant execute on function public.login_by_login(text, text) to service_role';
  exception when undefined_function then null;
  end;

  begin
    execute 'revoke all on function public.get_all_profiles() from public, anon, authenticated';
    execute 'grant execute on function public.get_all_profiles() to service_role';
  exception when undefined_function then null;
  end;
end;
$$;

-- 5.4 Выдача доступа продавцу — только Парвиз (и заодно исправлен возврат).
create or replace function public.admin_assign_seller_by_login(
  p_login text,
  p_store_id int,
  p_role text default 'seller'
)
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
   where lower(login) = lower(btrim(p_login))
   returning jsonb_build_object('ok', true, 'login', login, 'role', role, 'store_id', store_id)
    into v_result;

  if v_result is null then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
  return v_result;
end;
$$;

-- 5.5 Все заказы и все чеки — только Парвиз (было доступно гостю).
create or replace function public.get_all_orders()
returns setof public.orders
language sql
security definer
set search_path = public
as $$
  select * from public.orders
   where public.is_super_admin()
   order by id desc
$$;

create or replace function public.get_all_payments()
returns setof public.payment_submissions
language sql
security definer
set search_path = public
as $$
  select ps.* from public.payment_submissions ps
    join public.orders o on o.id = ps.order_id
   where public.is_super_admin()
   order by ps.id desc
$$;

-- 5.6 Решение по чеку — только Парвиз.
create or replace function public.review_payment(
  p_submission_id int,
  p_action text,
  p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.payment_submissions;
begin
  if not public.is_super_admin() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  select * into v_sub from public.payment_submissions where id = p_submission_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'submission_not_found');
  end if;

  if p_action = 'approve' then
    update public.payment_submissions
       set status = 'approved', review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now()
     where id = p_submission_id;
    update public.orders set payment_status = 'paid' where id = v_sub.order_id;
    return jsonb_build_object('ok', true, 'action', 'approve');
  elsif p_action = 'reject' then
    update public.payment_submissions
       set status = 'rejected', review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now()
     where id = p_submission_id;
    update public.orders set payment_status = 'unpaid' where id = v_sub.order_id;
    return jsonb_build_object('ok', true, 'action', 'reject');
  elsif p_action = 'wait' then
    update public.payment_submissions set status = 'pending', review_note = p_note where id = p_submission_id;
    return jsonb_build_object('ok', true, 'action', 'wait');
  end if;

  return jsonb_build_object('ok', false, 'error', 'unknown_action');
end;
$$;

-- 5.7 Товары — только свой магазин (или Парвиз). Раньше ЛЮБОЙ мог менять
--     и удалять товары всех магазинов.
create or replace function public.upsert_product(
  p_id int, p_store_id int, p_name text, p_brand text, p_sku text, p_category text,
  p_price numeric, p_discount numeric, p_discount_end text, p_stock int,
  p_image text, p_images jsonb, p_rating numeric, p_reviews int, p_sales int,
  p_description text, p_specs jsonb, p_active boolean, p_is_new boolean
)
returns public.products
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product public.products;
begin
  if not public.can_manage_store(p_store_id) then
    raise exception 'forbidden';
  end if;

  if p_id = 0 or p_id is null then
    insert into public.products
      (store_id, name, brand, sku, category, price, discount, discount_end, stock, image, images,
       rating, reviews, sales, description, specs, active, is_new)
    values
      (p_store_id, p_name, p_brand, p_sku, p_category, p_price, p_discount, p_discount_end, p_stock, p_image, p_images,
       p_rating, p_reviews, p_sales, p_description, p_specs, p_active, p_is_new)
    returning * into v_product;
  else
    update public.products set
      store_id = p_store_id, name = p_name, brand = p_brand, sku = p_sku, category = p_category,
      price = p_price, discount = p_discount, discount_end = p_discount_end, stock = p_stock,
      image = p_image, images = p_images, rating = p_rating, reviews = p_reviews, sales = p_sales,
      description = p_description, specs = p_specs, active = p_active, is_new = p_is_new
    where id = p_id
    returning * into v_product;
  end if;

  return v_product;
end;
$$;

create or replace function public.delete_product(p_id int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store_id int;
begin
  select store_id into v_store_id from public.products where id = p_id;
  if v_store_id is null then
    return false;
  end if;
  if not public.can_manage_store(v_store_id) then
    raise exception 'forbidden';
  end if;
  delete from public.products where id = p_id;
  return true;
end;
$$;

create or replace function public.toggle_product(p_id int, p_active boolean)
returns public.products
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product public.products;
begin
  if not exists (
    select 1 from public.products pr
     where pr.id = p_id and public.can_manage_store(pr.store_id)
  ) then
    raise exception 'forbidden';
  end if;
  update public.products set active = p_active where id = p_id returning * into v_product;
  return v_product;
end;
$$;

create or replace function public.stock_delta(p_id int, p_delta int)
returns public.products
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product public.products;
begin
  if not exists (
    select 1 from public.products pr
     where pr.id = p_id and public.can_manage_store(pr.store_id)
  ) then
    raise exception 'forbidden';
  end if;
  update public.products set stock = greatest(0, stock + p_delta) where id = p_id returning * into v_product;
  return v_product;
end;
$$;

-- 5.8 Заказы магазина — только владельцу магазина (или Парвизу).
create or replace function public.get_store_orders(p_store_id int)
returns setof public.orders
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.can_manage_store(p_store_id) then
    return;
  end if;
  return query select * from public.orders where store_id = p_store_id order by id desc;
end;
$$;

-- ============ 6. Итоговые проверки ============
-- Если ниже вернулось false — миграция применилась не полностью.
select
  exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'service_register_account') as has_service_register_account,
  exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'is_super_admin') as has_is_super_admin,
  exists(select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles' and column_name = 'login') as has_profiles_login;
