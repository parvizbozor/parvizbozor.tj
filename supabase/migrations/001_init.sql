-- BozorTJ — начальная схема (Supabase / PostgreSQL)
-- Запуск: Supabase → SQL Editor → вставить весь файл и выполнить.
-- Все идентификаторы — целые (bigserial), чтобы соответствовать модели клиента.
-- Файл можно запускать повторно: таблицы — `if not exists`, триггеры и
-- политики сначала удаляются (`drop trigger/policy if exists`).

create extension if not exists "pgcrypto";

-- ============ Справочники (каталог для покупателя) ============

create table if not exists public.categories (
  id serial primary key,
  slug text not null unique,
  name text not null,
  icon text not null default '',
  active boolean not null default true,
  sort int not null default 0
);

create table if not exists public.zones (
  id serial primary key,
  city text not null unique,
  cost numeric(10,2) not null default 0,
  free_from numeric(10,2),
  days text not null default ''
);

create table if not exists public.promos (
  id serial primary key,
  code text not null unique,
  percent numeric(5,2) not null default 0,
  description text not null default '',
  expires text not null default '',
  used int not null default 0,
  active boolean not null default true
);

create table if not exists public.subscription_plans (
  id serial primary key,
  code text not null unique,
  name text not null,
  price numeric(10,2) not null default 0,
  period text not null default '',
  is_trial boolean not null default false,
  sort int not null default 0
);

-- ============ Магазины (продавцы/филиалы) ============

create table if not exists public.stores (
  id serial primary key,
  name text not null,
  type text not null default 'shop',           -- shop | service
  main_category text not null default '',
  city text not null default '',
  address text not null default '',
  phone text not null default '',
  owner text not null default '',
  owner_user_id uuid,                           -- ссылка на auth.users (продавец)
  emoji text not null default '🏪',
  color text not null default '#2563eb',
  rating numeric(3,2) not null default 0,
  commission_percent numeric(5,2) not null default 5,
  plan_code text not null default 'trial',
  access_status text not null default 'pending', -- active | trial | pending | paused | blocked
  paid_until date,
  last_payment date,
  joined text not null default '',
  platform_income numeric(12,2) not null default 0,
  sales_month numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.seller_payment_cards (
  id serial primary key,
  store_id int not null references public.stores(id) on delete cascade,
  bank_code text not null default 'manual',
  card_number text not null,                    -- номер карты (храним как есть; для проверки)
  recipient_name text not null default '',
  phone text not null default '',
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ============ Товары ============

create table if not exists public.products (
  id serial primary key,
  store_id int not null references public.stores(id) on delete cascade,
  name text not null,
  brand text not null default '',
  sku text not null default '',
  category text not null default '',
  price numeric(12,2) not null default 0,
  discount numeric(5,2) not null default 0,
  discount_end text,
  stock int not null default 0,
  image text not null default '',
  images jsonb not null default '[]'::jsonb,
  rating numeric(3,2) not null default 0,
  reviews int not null default 0,
  sales int not null default 0,
  description text not null default '',
  specs jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  is_new boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ Заказы ============

create table if not exists public.orders (
  id serial primary key,
  number int not null unique,
  store_id int not null references public.stores(id) on delete cascade,
  customer_name text not null default '',
  phone text not null default '',
  city text not null default '',
  address text not null default '',
  items jsonb not null default '[]'::jsonb,
  subtotal numeric(12,2) not null default 0,
  delivery numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  promo text,
  total numeric(12,2) not null default 0,
  payment_method text not null default 'cash',  -- cash | online
  payment_status text not null default 'unpaid', -- unpaid | pending | paid | underpaid | refunded
  payment_code text,                           -- уникальный код оплаты
  status text not null default 'new',          -- new|accepted|assembling|delivering|delivered|cancelled
  comment text not null default '',
  buyer_email text not null default '',
  delivery_info jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ Оплаты (чеки) ============

create table if not exists public.payment_submissions (
  id serial primary key,
  order_id int not null references public.orders(id) on delete cascade,
  receipt_hash text not null,
  amount_declared numeric(12,2),
  currency text not null default 'TJS',
  ocr_text text not null default '',
  ocr_payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',      -- pending|approved|rejected|underpaid
  review_note text not null default '',
  reviewed_by uuid,
  reviewed_at timestamptz,
  provider_code text not null default 'manual',
  recipient_account text,
  status_confirmed boolean not null default false,
  expected_amount numeric(12,2),
  shortfall_amount numeric(12,2) not null default 0,
  overpaid_amount numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

-- ============ Пользователи/роли ============

create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default '',
  role text not null default 'pending',        -- super_admin | seller | admin | pending
  store_id int references public.stores(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ Триггер: профиль при регистрации ============

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, email, role)
  values (new.id, coalesce(new.email, ''), 'pending')
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============ Обновление updated_at ============

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_stores_updated on public.stores;
create trigger trg_stores_updated before update on public.stores
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_products_updated on public.products;
create trigger trg_products_updated before update on public.products
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_orders_updated on public.orders;
create trigger trg_orders_updated before update on public.orders
  for each row execute function public.touch_updated_at();

-- ============ RLS ============

alter table public.categories enable row level security;
alter table public.zones enable row level security;
alter table public.promos enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.stores enable row level security;
alter table public.seller_payment_cards enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.payment_submissions enable row level security;
alter table public.profiles enable row level security;

-- Публичный каталог читает любой
drop policy if exists "catalog read" on public.categories;
create policy "catalog read" on public.categories for select using (true);
drop policy if exists "catalog read" on public.zones;
create policy "catalog read" on public.zones for select using (true);
drop policy if exists "promos read" on public.promos;
create policy "promos read" on public.promos for select using (true);
drop policy if exists "plans read" on public.subscription_plans;
create policy "plans read" on public.subscription_plans for select using (true);

-- Магазины: покупателю видны только активные/пробные; Парвизу — все
drop policy if exists "stores read public" on public.stores;
create policy "stores read public" on public.stores for select
  using (access_status in ('active','trial'));
drop policy if exists "stores read auth" on public.stores;
create policy "stores read auth" on public.stores for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.role in ('super_admin','seller','admin')
  ));

-- Товары: видны если магазин активен/пробный
drop policy if exists "products read public" on public.products;
create policy "products read public" on public.products for select
  using (exists (select 1 from public.stores s where s.id = products.store_id and s.access_status in ('active','trial')));
drop policy if exists "products read auth" on public.products;
create policy "products read auth" on public.products for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.stores s, public.profiles p
    where s.id = products.store_id and p.user_id = auth.uid() and p.role in ('super_admin','seller','admin')
  ));

-- Заказы: покупатель — свои; продавец — своего магазина; супер — все
drop policy if exists "orders read buyer" on public.orders;
create policy "orders read buyer" on public.orders for select
  using (auth.role() = 'service_role' or buyer_email = coalesce(auth.jwt() ->> 'email',''));
drop policy if exists "orders read seller" on public.orders;
create policy "orders read seller" on public.orders for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.profiles p where p.user_id = auth.uid() and p.store_id = orders.store_id
  ));
drop policy if exists "orders read super" on public.orders;
create policy "orders read super" on public.orders for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin'
  ));

-- Чек/оплаты: видны тем, кто связан с заказом/магазином/супер
drop policy if exists "payments read" on public.payment_submissions;
create policy "payments read" on public.payment_submissions for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.orders o
    where o.id = payment_submissions.order_id and (
      o.buyer_email = coalesce(auth.jwt() ->> 'email','')
      or exists (select 1 from public.profiles p where p.user_id = auth.uid() and (p.store_id = o.store_id or p.role = 'super_admin'))
    )
  ));

-- Профили: свой или супер
drop policy if exists "profiles self" on public.profiles;
create policy "profiles self" on public.profiles for select
  using (auth.role() = 'service_role' or user_id = auth.uid() or email = coalesce(auth.jwt() ->> 'email',''));
drop policy if exists "profiles super" on public.profiles;
create policy "profiles super" on public.profiles for select
  using (auth.role() = 'service_role' or exists (
    select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin'
  ));

-- ============ RPC (SECURITY DEFINER — запись через функции) ============

-- Каталог для покупателя
create or replace function public.get_catalog()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('slug',c.slug,'name',c.name,'icon',c.icon,'active',c.active) order by c.sort) from public.categories c where c.active), '[]'::jsonb),
    'zones', coalesce((select jsonb_agg(jsonb_build_object('city',z.city,'cost',z.cost,'free_from',z.free_from,'days',z.days)) from public.zones z), '[]'::jsonb),
    'promos', coalesce((select jsonb_agg(jsonb_build_object('code',p.code,'percent',p.percent,'description',p.description,'expires',p.expires,'used',p.used,'active',p.active)) from public.promos p where p.active), '[]'::jsonb)
  )
$$;

-- Каталог товаров (только активные магазины)
create or replace function public.get_products(p_category text default '', p_store int default 0)
returns setof public.products
language sql
security definer
set search_path = public
as $$
  select * from public.products
  where active
    and ($1::text = '' or category = $1)
    and ($2::int = 0 or store_id = $2)
    and exists (select 1 from public.stores s where s.id = products.store_id and s.access_status in ('active','trial'))
  order by sales desc, id desc
$$;

-- Магазины (покупателю — активные; для админа all)
create or replace function public.get_stores(p_all boolean default false)
returns setof public.stores
language sql
security definer
set search_path = public
as $$
  select * from public.stores
  where ($1 or access_status in ('active','trial'))
  order by id
$$;

-- Продавец: свои магазины
create or replace function public.get_my_stores()
returns setof public.stores
language sql
security definer
set search_path = public
as $$
  select s.* from public.stores s
  join public.profiles p on p.store_id = s.id
  where p.user_id = auth.uid()
  order by s.id
$$;

-- Один магазин
create or replace function public.get_store(p_id int)
returns public.stores
language sql
security definer
set search_path = public
as $$
  select * from public.stores where id = $1
$$;

-- Доступ продавца к магазину (проверка)
create or replace function public.get_seller_access(p_store_id int)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'allowed', exists (select 1 from public.profiles p where p.user_id = auth.uid() and (p.store_id = $1 or p.role = 'super_admin')),
    'store', coalesce((select jsonb_build_object('id',s.id,'name',s.name) from public.stores s where s.id = $1), 'null'::jsonb)
  )
$$;

-- Продавец: товары своего магазина
create or replace function public.get_store_products(p_store_id int)
returns setof public.products
language sql
security definer
set search_path = public
as $$
  select * from public.products where store_id = $1 order by id desc
$$;

-- Продавец: заказы своего магазина
create or replace function public.get_store_orders(p_store_id int)
returns setof public.orders
language sql
security definer
set search_path = public
as $$
  select * from public.orders where store_id = $1 order by id desc
$$;

-- Заказы покупателя
create or replace function public.get_buyer_orders(p_email text)
returns setof public.orders
language sql
security definer
set search_path = public
as $$
  select * from public.orders where buyer_email = $1 order by id desc
$$;

-- Все заказы (супер)
create or replace function public.get_all_orders()
returns setof public.orders
language sql
security definer
set search_path = public
as $$
  select * from public.orders order by id desc
$$;

-- Создать заказ
create or replace function public.create_order(
  p_store_id int, p_customer text, p_phone text, p_city text, p_address text,
  p_items jsonb, p_subtotal numeric, p_delivery numeric, p_discount numeric,
  p_promo text, p_total numeric, p_payment_method text, p_buyer_email text, p_comment text
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_num int;
  v_code text;
  v_order public.orders;
begin
  select coalesce(max(number), 1000) + 1 into v_num from public.orders;
  v_code := 'PAY-' || lpad(v_num::text, 5, '0') || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 4);
  insert into public.orders
    (number, store_id, customer_name, phone, city, address, items, subtotal, delivery, discount, promo, total,
     payment_method, payment_status, payment_code, status, comment, buyer_email)
  values
    (v_num, p_store_id, p_customer, p_phone, p_city, p_address, p_items, p_subtotal, p_delivery, p_discount, p_promo, p_total,
     p_payment_method, 'unpaid', v_code, 'new', p_comment, p_buyer_email)
  returning * into v_order;
  return v_order;
end;
$$;

-- Проверить доступ к магазину + получить его карты для оплаты
create or replace function public.get_store_payment_info(p_store_id int)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'store', coalesce((select jsonb_build_object('id',s.id,'name',s.name,'phone',s.phone,'address',s.address) from public.stores s where s.id = $1), 'null'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_object('bank_code',c.bank_code,'card_number',c.card_number,'recipient_name',c.recipient_name,'phone',c.phone)) from public.seller_payment_cards c where c.store_id = $1 and c.active), '[]'::jsonb),
    'default_card', coalesce((select c.card_number from public.seller_payment_cards c where c.store_id = $1 and c.is_default and c.active limit 1), '')
  ) from public.stores s where s.id = $1
$$;

-- Обновить статус заказа
create or replace function public.update_order_status(p_order_id int, p_status text, p_payment_status text default null, p_delivery_info jsonb default null)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
begin
  if p_payment_status is not null then
    update public.orders set
      status = coalesce(p_status, status),
      payment_status = p_payment_status,
      delivery_info = coalesce(p_delivery_info, delivery_info)
    where id = p_order_id returning * into v_order;
  else
    update public.orders set
      status = coalesce(p_status, status),
      delivery_info = coalesce(p_delivery_info, delivery_info)
    where id = p_order_id returning * into v_order;
  end if;
  return v_order;
end;
$$;

-- Загрузить чек (после проверки edge-функцией)
create or replace function public.submit_payment_receipt(
  p_order_id int, p_receipt_hash text, p_provider text, p_amount numeric,
  p_ocr_text text, p_ocr_payload jsonb, p_recipient text, p_status_confirmed boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_expected numeric;
  v_shortfall numeric;
  v_overpaid numeric;
  v_sub public.payment_submissions;
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  v_expected := v_order.total;
  v_shortfall := greatest(v_expected - coalesce(p_amount, 0), 0);
  v_overpaid := greatest(coalesce(p_amount, 0) - v_expected, 0);

  insert into public.payment_submissions
    (order_id, receipt_hash, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account,
     status_confirmed, expected_amount, shortfall_amount, overpaid_amount)
  values
    (p_order_id, p_receipt_hash, p_amount, p_ocr_text, p_ocr_payload, p_provider, p_recipient,
     p_status_confirmed, v_expected, v_shortfall, v_overpaid)
  returning * into v_sub;

  -- Авто-принятие, если сумма и карта совпали и статус подтверждён
  if p_status_confirmed and p_amount = v_expected then
    update public.orders set payment_status = 'paid' where id = p_order_id;
    update public.payment_submissions set status = 'approved' where id = v_sub.id;
    return jsonb_build_object('ok', true, 'status', 'paid', 'amount', p_amount, 'submission_id', v_sub.id);
  elsif p_amount < v_expected then
    update public.orders set payment_status = 'underpaid' where id = p_order_id;
    update public.payment_submissions set status = 'underpaid' where id = v_sub.id;
    return jsonb_build_object('ok', true, 'status', 'underpaid', 'paid', p_amount, 'remaining', v_shortfall, 'submission_id', v_sub.id);
  else
    return jsonb_build_object('ok', true, 'status', 'pending', 'amount', p_amount, 'submission_id', v_sub.id);
  end if;
end;
$$;

-- Чек/оплаты по заказу
create or replace function public.get_order_payments(p_order_id int)
returns setof public.payment_submissions
language sql
security definer
set search_path = public
as $$
  select * from public.payment_submissions where order_id = $1 order by id desc
$$;

-- Все чеки/оплаты (супер)
create or replace function public.get_all_payments()
returns setof public.payment_submissions
language sql
security definer
set search_path = public
as $$
  select ps.* from public.payment_submissions ps
  join public.orders o on o.id = ps.order_id
  order by ps.id desc
$$;

-- Решение Парвиза по чеку
create or replace function public.review_payment(p_submission_id int, p_action text, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.payment_submissions;
  v_order public.orders;
begin
  select * into v_sub from public.payment_submissions where id = p_submission_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'submission_not_found');
  end if;
  select * into v_order from public.orders where id = v_sub.order_id;

  if p_action = 'approve' then
    update public.payment_submissions set status = 'approved', review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now() where id = p_submission_id;
    -- принять оплаченную сумму (даже при недоплате — «продать по оплаченной»)
    update public.orders set payment_status = 'paid' where id = v_sub.order_id;
    return jsonb_build_object('ok', true, 'action', 'approve');
  elsif p_action = 'reject' then
    update public.payment_submissions set status = 'rejected', review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now() where id = p_submission_id;
    update public.orders set payment_status = 'unpaid' where id = v_sub.order_id;
    return jsonb_build_object('ok', true, 'action', 'reject');
  elsif p_action = 'wait' then
    update public.payment_submissions set status = 'pending', review_note = p_note where id = p_submission_id;
    return jsonb_build_object('ok', true, 'action', 'wait');
  else
    return jsonb_build_object('ok', false, 'error', 'unknown_action');
  end if;
end;
$$;

-- ============ Управление магазинами/товарами (Парвиз/продавец) ============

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
    where id = p_id returning * into v_product;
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
begin
  delete from public.products where id = p_id;
  return true;
end;
$$;

create or replace function public.toggle_product(p_id int, p_active boolean)
returns public.products
language sql
security definer
set search_path = public
as $$
  update public.products set active = $2 where id = $1 returning *
$$;

create or replace function public.stock_delta(p_id int, p_delta int)
returns public.products
language sql
security definer
set search_path = public
as $$
  update public.products set stock = greatest(0, stock + $2) where id = $1 returning *
$$;

-- Торговые карты
create or replace function public.upsert_payment_card(
  p_id int, p_store_id int, p_bank_code text, p_card_number text, p_recipient_name text, p_phone text, p_is_default boolean
)
returns public.seller_payment_cards
language plpgsql
security definer
set search_path = public
as $$
declare
  v_card public.seller_payment_cards;
begin
  if p_is_default then
    update public.seller_payment_cards set is_default = false where store_id = p_store_id;
  end if;
  if p_id = 0 then
    insert into public.seller_payment_cards (store_id, bank_code, card_number, recipient_name, phone, is_default, active)
    values (p_store_id, p_bank_code, p_card_number, p_recipient_name, p_phone, p_is_default, true)
    returning * into v_card;
  else
    update public.seller_payment_cards
      set bank_code = p_bank_code, card_number = p_card_number, recipient_name = p_recipient_name, phone = p_phone, is_default = p_is_default
    where id = p_id returning * into v_card;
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
begin
  delete from public.seller_payment_cards where id = p_id;
  return true;
end;
$$;

-- Парвиз: обновление магазина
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
begin
  update public.stores set
    name = p_name, type = p_type, city = p_city, address = p_address, phone = p_phone, owner = p_owner,
    emoji = p_emoji, color = p_color, commission_percent = p_commission, plan_code = p_plan_code,
    access_status = p_access, paid_until = p_paid_until, platform_income = p_platform_income, sales_month = p_sales_month
  where id = p_id
  returning *;
end;
$$;

create or replace function public.admin_add_store(
  p_name text, p_type text, p_city text, p_address text, p_phone text, p_owner text, p_emoji text, p_color text, p_main_category text
)
returns public.stores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.stores;
begin
  insert into public.stores (name, type, city, address, phone, owner, emoji, color, main_category, access_status, joined)
  values (p_name, p_type, p_city, p_address, p_phone, p_owner, p_emoji, p_color, p_main_category, 'pending', now()::date)
  returning * into v_store;
  return v_store;
end;
$$;

-- Скрижать категорию в каталоге
create or replace function public.admin_toggle_category(p_slug text, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.categories set active = p_active where slug = p_slug;
  return true;
end;
$$;

-- Промо-коды
create or replace function public.admin_upsert_promo(
  p_id int, p_code text, p_percent numeric, p_description text, p_expires text, p_active boolean
)
returns public.promos
language plpgsql
security definer
set search_path = public
as $$
declare
  v_promo public.promos;
begin
  if p_id = 0 then
    insert into public.promos (code, percent, description, expires, active)
    values (p_code, p_percent, p_description, p_expires, p_active)
    returning * into v_promo;
  else
    update public.promos set code = p_code, percent = p_percent, description = p_description, expires = p_expires, active = p_active
    where id = p_id returning * into v_promo;
  end if;
  return v_promo;
end;
$$;

-- Доставка (зоны)
create or replace function public.admin_upsert_zone(
  p_id int, p_city text, p_cost numeric, p_free_from numeric, p_days text
)
returns public.zones
language plpgsql
security definer
set search_path = public
as $$
declare
  v_zone public.zones;
begin
  if p_id = 0 then
    insert into public.zones (city, cost, free_from, days)
    values (p_city, p_cost, p_free_from, p_days)
    returning * into v_zone;
  else
    update public.zones set city = p_city, cost = p_cost, free_from = p_free_from, days = p_days
    where id = p_id returning * into v_zone;
  end if;
  return v_zone;
end;
$$;

create or replace function public.admin_delete_zone(p_id int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.zones where id = p_id;
  return true;
end;
$$;

-- ============ Профили/роли ============

create or replace function public.get_my_profile()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'profile', coalesce((select jsonb_build_object('id',p.id,'email',p.email,'role',p.role,'store_id',p.store_id,'display_name',p.display_name)
      from public.profiles p where p.user_id = auth.uid()), 'null'::jsonb),
    'email', coalesce(auth.jwt() ->> 'email', '')
  )
$$;

create or replace function public.get_all_profiles()
returns setof public.profiles
language sql
security definer
set search_path = public
as $$
  select * from public.profiles order by created_at desc
$$;

create or replace function public.admin_set_profile_role(p_profile_id uuid, p_role text, p_store_id int)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles set role = p_role, store_id = p_store_id where id = p_profile_id returning *;
end;
$$;

-- Привязать продавца к магазину (выдать доступ)
create or replace function public.admin_assign_seller(p_email text, p_store_id int, p_role text default 'seller')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (email, role, store_id)
  values (p_email, p_role, p_store_id)
  on conflict (email) do update
    set role = excluded.role, store_id = excluded.store_id, updated_at = now()
  returning jsonb_build_object('ok', true, 'email', excluded.email, 'role', excluded.role, 'store_id', excluded.store_id);
end;
$$;

-- Проверка существования пользователя (сброс пароля выполняется клиентом через Supabase Auth)
create or replace function public.admin_reset_password(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exists boolean;
begin
  select exists(select 1 from auth.users where email = lower(p_email)) into v_exists;
  return jsonb_build_object('ok', true, 'exists', v_exists);
end;
$$;

-- ============ Сид-данные ============

insert into public.categories (slug, name, icon, sort) values
  ('all','Все товары','🛍️',0),
  ('elektronika','Электроника','📱',1),
  ('odezhda','Одежда и обувь','👕',2),
  ('produkty','Продукты','🧺',3),
  ('dom','Дом и уют','🏠',4),
  ('krasota','Красота','💄',5),
  ('sport','Спорт и отдых','🚴',6),
  ('deti','Детям','🧸',7),
  ('avto','Авто и мото','🚗',8),
  ('zdorovie','Аптека и здоровье','💊',9),
  ('eda','Еда с доставкой','🍔',10),
  ('uslugi','Услуги','🔧',11),
  ('knigi','Книги','📚',12),
  ('cveti','Цветы и подарки','💐',13)
on conflict (slug) do nothing;

insert into public.zones (city, cost, free_from, days) values
  ('Душанбе',15,1000,'сегодня–завтра'),
  ('Худжанд',25,1500,'1–2 дня'),
  ('Бохтар',30,1500,'2–3 дня'),
  ('Куляб',30,1500,'2–3 дня'),
  ('Турсунзаде',20,1000,'1–2 дня'),
  ('Истаравшан',30,1500,'2–3 дня'),
  ('Пенджикент',35,1500,'2–3 дня'),
  ('Хорог',50,2000,'3–5 дней')
on conflict (city) do nothing;

insert into public.subscription_plans (code, name, price, period, is_trial, sort) values
  ('trial','Пробный',0,'14 дней',true,0),
  ('month','Месяц',149,'каждый месяц',false,1),
  ('quarter','3 месяца',399,'скидка 11%',false,2),
  ('year','Год',1490,'скидка 17%',false,3)
on conflict (code) do nothing;

insert into public.promos (code, percent, description, expires, active) values
  ('SALE10',10,'Скидка 10% на первый заказ','31.12.2026',true),
  ('TECH5',5,'Постоянная скидка 5%','31.12.2026',true)
on conflict (code) do nothing;

-- Главный супер-админ (Парвиз) — после регистрации этого email в Supabase Auth
insert into public.profiles (email, role, display_name)
values ('parvizbozor.tj@gmail.com', 'super_admin', 'Парвиз')
on conflict (email) do nothing;
