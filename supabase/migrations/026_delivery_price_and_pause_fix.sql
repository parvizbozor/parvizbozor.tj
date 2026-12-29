-- 026: сумма доставки у товара и магазина + пауза/блок больше не падают.
--
-- 1) «Не могу поставить магазин на паузу — пишет store_update_failed».
--    Причина: админка отправляла дату в формате 31.12.2026 (или «—»), а функция
--    ждала тип date → исключение → клиент показывал сырое store_update_failed.
--    Теперь дата принимается текстом и разбирается безопасно.
-- 2) Доставка: у магазина есть «стоимость по умолчанию», у товара — своя сумма.
--    Покупатель видит сумму доставки при оформлении (0 = доставка по городу).

-- ---------- безопасный разбор даты ----------
create or replace function public.safe_date(p text)
returns date
language plpgsql
immutable
as $$
declare
  t text := btrim(coalesce(p, ''));
begin
  if t = '' or t in ('—', '-', 'null', 'NULL') then return null; end if;
  if t ~ '^\d{4}-\d{2}-\d{2}$' then return t::date; end if;
  if t ~ '^\d{1,2}\.\d{1,2}\.\d{4}$' then return to_date(t, 'DD.MM.YYYY'); end if;
  if t ~ '^\d{1,2}/\d{1,2}/\d{4}$' then return to_date(t, 'DD/MM/YYYY'); end if;
  return t::date;
exception when others then
  return null;
end;
$$;

-- ---------- admin_update_store: дата приходит текстом ----------
drop function if exists public.admin_update_store(integer, text, text, text, text, text, text, text, text, numeric, text, text, date, numeric, numeric);

create or replace function public.admin_update_store(
  p_id integer,
  p_name text,
  p_type text,
  p_city text,
  p_address text,
  p_phone text,
  p_owner text,
  p_emoji text,
  p_color text,
  p_commission numeric,
  p_plan_code text,
  p_access text,
  p_paid_until text,
  p_platform_income numeric,
  p_sales_month numeric
) returns public.stores
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_out public.stores;
  v_super boolean := public.is_super_admin();
  v_date date := public.safe_date(p_paid_until);
  v_access text := nullif(btrim(coalesce(p_access, '')), '');
begin
  if not public.can_manage_store(p_id) then raise exception 'forbidden'; end if;
  if v_access is not null and v_access not in ('pending', 'trial', 'active', 'paused', 'blocked') then
    v_access := null; -- неизвестный статус не ломает сохранение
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
    access_status = case when v_super then coalesce(v_access, access_status) else access_status end,
    paid_until = case when v_super then coalesce(v_date, paid_until) else paid_until end,
    platform_income = case when v_super then coalesce(p_platform_income, platform_income) else platform_income end,
    sales_month = case when v_super then coalesce(p_sales_month, sales_month) else sales_month end
  where id = p_id
  returning * into v_out;

  return v_out;
end;
$$;

grant execute on function public.admin_update_store(integer, text, text, text, text, text, text, text, text, numeric, text, text, text, numeric, numeric) to authenticated;

-- ---------- доставка: магазин и товар ----------
alter table public.stores add column if not exists delivery_price numeric not null default 0;
alter table public.products add column if not exists delivery_price numeric not null default 0;

comment on column public.stores.delivery_price is 'Стоимость доставки по умолчанию для новых товаров магазина, сомони';
comment on column public.products.delivery_price is 'Своя стоимость доставки товара, сомони (0 = по городу/по умолчанию магазина)';

-- Продавец задаёт сумму доставки по умолчанию для своего магазина.
create or replace function public.seller_set_delivery_price(p_store_id integer, p_price numeric)
returns public.stores
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_out public.stores;
begin
  if not public.can_manage_store(p_store_id) then raise exception 'forbidden'; end if;
  update public.stores
     set delivery_price = greatest(0, coalesce(p_price, 0))
   where id = p_store_id
   returning * into v_out;
  return v_out;
end;
$$;

grant execute on function public.seller_set_delivery_price(integer, numeric) to authenticated;

-- ---------- upsert_product: + своя сумма доставки ----------
drop function if exists public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean);

create or replace function public.upsert_product(
  p_id integer default 0,
  p_store_id integer default null,
  p_name text default '',
  p_brand text default '',
  p_sku text default '',
  p_category text default '',
  p_price numeric default 0,
  p_discount numeric default 0,
  p_discount_end text default null,
  p_stock integer default 0,
  p_image text default '',
  p_images jsonb default '[]'::jsonb,
  p_rating numeric default 5,
  p_reviews integer default 0,
  p_sales integer default 0,
  p_description text default '',
  p_specs jsonb default '{}'::jsonb,
  p_active boolean default true,
  p_is_new boolean default false,
  p_delivery_price numeric default 0
) returns public.products
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_product public.products;
  v_store int := coalesce(p_store_id, public.my_store_id());
  v_name text := btrim(coalesce(p_name, ''));
  v_sku text := btrim(coalesce(p_sku, ''));
  v_image text := coalesce(p_image, '');
  v_images jsonb := coalesce(p_images, '[]'::jsonb);
  v_delivery numeric := greatest(0, coalesce(p_delivery_price, 0));
begin
  if v_store is null then raise exception 'store_required'; end if;
  if not public.can_manage_store(v_store) then raise exception 'forbidden'; end if;
  if length(v_name) < 1 then raise exception 'name_required'; end if;
  if coalesce(p_price, 0) < 0 then raise exception 'bad_price'; end if;

  if v_image <> '' and not (v_images ? v_image) then
    v_images := jsonb_build_array(v_image) || v_images;
  end if;

  if coalesce(p_id, 0) = 0 then
    insert into public.products
      (store_id, name, brand, sku, category, price, discount, discount_end, stock, image, images,
       rating, reviews, sales, description, specs, active, is_new, delivery_price)
    values
      (v_store, v_name, coalesce(p_brand, ''), v_sku, coalesce(p_category, ''), coalesce(p_price, 0),
       coalesce(p_discount, 0), p_discount_end, coalesce(p_stock, 0), v_image, v_images,
       coalesce(p_rating, 5), coalesce(p_reviews, 0), coalesce(p_sales, 0), coalesce(p_description, ''),
       coalesce(p_specs, '{}'::jsonb), coalesce(p_active, true), coalesce(p_is_new, false), v_delivery)
    returning * into v_product;

    if v_sku = '' then
      update public.products set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id returning * into v_product;
    end if;
  else
    update public.products set
      store_id = v_store, name = v_name, brand = coalesce(p_brand, ''), category = coalesce(p_category, ''),
      price = coalesce(p_price, 0), discount = coalesce(p_discount, 0), discount_end = p_discount_end,
      stock = coalesce(p_stock, 0), image = v_image, images = v_images,
      rating = coalesce(p_rating, 5), reviews = coalesce(p_reviews, 0), sales = coalesce(p_sales, 0),
      description = coalesce(p_description, ''), specs = coalesce(p_specs, '{}'::jsonb),
      active = coalesce(p_active, true), is_new = coalesce(p_is_new, false),
      delivery_price = case when p_delivery_price is null then delivery_price else v_delivery end
    where id = p_id returning * into v_product;

    if v_product.id is null then raise exception 'not_found'; end if;

    if v_sku <> '' and v_sku is distinct from v_product.sku then
      update public.products set sku = v_sku where id = v_product.id returning * into v_product;
    elsif v_product.sku = '' then
      update public.products set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id returning * into v_product;
    end if;
  end if;

  return v_product;
end;
$$;

grant execute on function public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean, numeric) to authenticated;

-- ---------- владелец платформы управляет любым магазином ----------
-- Раньше can_manage_store смотрел только профиль: у аккаунта Парвиза роль в профиле
-- была 'seller' со своим магазином, и нажатие «Пауза» на чужом магазине падало
-- с ошибкой forbidden → в панели это выглядело как «store_update_failed».
create or replace function public.can_manage_store(p_store_id integer)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select public.is_platform_owner() or exists (
    select 1 from public.profiles p
     where p.user_id = auth.uid()
       and ((p.store_id is not null and p.store_id = p_store_id)
         or (p.store_id is not null and exists (select 1 from public.stores s where s.id = p_store_id and s.parent_id = p.store_id)))
  );
$$;

create or replace function public.in_my_chain(p_store_id integer)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select public.is_platform_owner() or exists (
    select 1 from public.profiles p
     where p.user_id = auth.uid() and p.store_id is not null
       and (p.store_id = p_store_id
         or exists (select 1 from public.stores s where s.id = p_store_id and s.parent_id = p.store_id))
  );
$$;

-- Профиль владельца должен быть super_admin, иначе панели путают его с продавцом.
update public.profiles set role = 'super_admin'
 where login = 'parviz' and role <> 'super_admin';
