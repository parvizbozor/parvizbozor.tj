-- BozorTJ · 017 · Филиалы продавца, склад, фото товаров.
--
-- Что появляется:
--   1. can_manage_store() теперь учитывает сеть: головной магазин управляет своими
--      филиалами (филиал — только собой).
--   2. get_my_chain() — моя сеть: головной магазин + его филиалы.
--   3. set_branch_stock() / stock_delta_branch() — остаток в конкретном филиале;
--      products.stock всегда пересчитывается как сумма по всем филиалам,
--      каждое изменение пишется в stock_moves (кто и когда).
--   4. get_chain_stock() — матрица «товар × филиал» для экрана «Склад».
--   5. seller_set_store_flags() — включить «показывать филиалы покупателям»
--      и «принимать заказы из филиала».
--   6. service_create_branch() — создание филиала (вызывает Edge Function
--      «branch-user» сервисным ключом, после создания аккаунта в Auth).
--   7. Хранилище фото товаров: публичный бакет product-images и политики
--      «загружать можно только в папку своего магазина».
--
-- Миграция идемпотентна.

-- ============ 1. Права на сеть магазинов ============

create or replace function public.can_manage_store(p_store_id int)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.profiles p
     where p.user_id = auth.uid()
       and (
         p.role = 'super_admin'
         or (p.store_id is not null and p.store_id = p_store_id)
         -- головной магазин управляет своими филиалами
         or (
           p.store_id is not null
           and exists (
             select 1 from public.stores s
              where s.id = p_store_id and s.parent_id = p.store_id
           )
         )
       )
  );
$$;

create or replace function public.get_my_chain()
returns setof public.stores
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (
    select p.store_id from public.profiles p where p.user_id = auth.uid() limit 1
  ),
  head as (
    select coalesce(s.parent_id, s.id) as id
      from public.stores s
     where s.id = (select store_id from me)
  )
  select s.*
    from public.stores s
   where s.id = (select id from head)
      or s.parent_id = (select id from head)
      or s.id = (select store_id from me)
   order by (s.parent_id is not null), s.name;
$$;

-- ============ 2. Склад по филиалам ============

create or replace function public.recalc_product_stock(p_product_id int)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total int;
begin
  select coalesce(sum(stock), 0) into v_total
    from public.product_stock where product_id = p_product_id;
  update public.products
     set stock = v_total, updated_at = now()
   where id = p_product_id;
  return v_total;
$$;

create or replace function public.set_branch_stock(
  p_product_id int,
  p_store_id int,
  p_stock int,
  p_reason text default 'правка остатка'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_new int := greatest(0, coalesce(p_stock, 0));
  v_old int;
  v_total int;
begin
  if not public.can_manage_store(p_store_id) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if not exists (select 1 from public.products where id = p_product_id and store_id = p_store_id) then
    -- товар может принадлежать головному магазину, а остаток ставиться в филиал
    if not exists (select 1 from public.products where id = p_product_id) then
      return jsonb_build_object('ok', false, 'error', 'product_not_found');
    end if;
  end if;

  select stock into v_old
    from public.product_stock
   where product_id = p_product_id and store_id = p_store_id;

  insert into public.product_stock (product_id, store_id, stock, updated_at)
  values (p_product_id, p_store_id, v_new, now())
  on conflict (product_id, store_id)
  do update set stock = excluded.stock, updated_at = now();

  insert into public.stock_moves (product_id, store_id, delta, stock_after, reason, user_id)
  values (p_product_id, p_store_id, v_new - coalesce(v_old, 0), v_new, coalesce(nullif(btrim(p_reason), ''), 'правка остатка'), auth.uid());

  v_total := public.recalc_product_stock(p_product_id);
  return jsonb_build_object('ok', true, 'stock', v_new, 'total', v_total);
end;
$$;

create or replace function public.stock_delta_branch(
  p_product_id int,
  p_store_id int,
  p_delta int,
  p_reason text default 'движение склада'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old int;
begin
  if not public.can_manage_store(p_store_id) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select coalesce(stock, 0) into v_old
    from public.product_stock
   where product_id = p_product_id and store_id = p_store_id;
  return public.set_branch_stock(p_product_id, p_store_id, coalesce(v_old, 0) + coalesce(p_delta, 0), p_reason);
end;
$$;

create or replace function public.get_chain_stock()
returns table (product_id int, store_id int, stock int, updated_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ps.product_id, ps.store_id, ps.stock, ps.updated_at
    from public.product_stock ps
   where public.can_manage_store(ps.store_id)
   order by ps.product_id, ps.store_id;
$$;

-- ============ 3. Флаги сети (показывать филиалы покупателям) ============

create or replace function public.seller_set_store_flags(
  p_store_id int,
  p_show_branches boolean default null,
  p_accept_branch_orders boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_manage_store(p_store_id) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.stores
     set show_branches = coalesce(p_show_branches, show_branches),
         accept_branch_orders = coalesce(p_accept_branch_orders, accept_branch_orders),
         updated_at = now()
   where id = p_store_id;
  return jsonb_build_object('ok', true);
end;
$$;

-- ============ 4. Создание филиала (только service_role) ============
-- Вызывается из Edge Function «branch-user» ПОСЛЕ создания аккаунта в Auth.

create or replace function public.service_create_branch(
  p_user_id uuid,
  p_head_store_id int,
  p_login text,
  p_name text,
  p_phone text default '',
  p_city text default '',
  p_address text default '',
  p_region text default '',
  p_district text default '',
  p_settlement text default '',
  p_lat numeric default null,
  p_lon numeric default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_head public.stores;
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_store_id int;
  v_email text;
begin
  if p_user_id is null then
    raise exception 'user_id_required';
  end if;
  if v_login = '' then
    raise exception 'login_required';
  end if;
  if v_name = '' then
    raise exception 'store_name_required';
  end if;

  select * into v_head from public.stores where id = p_head_store_id;
  if v_head.id is null then
    raise exception 'store_not_found';
  end if;
  -- филиал создаём только у головного магазина
  p_head_store_id := coalesce(v_head.parent_id, v_head.id);
  if p_head_store_id <> v_head.id then
    select * into v_head from public.stores where id = p_head_store_id;
  end if;

  select lower(coalesce(email, '')) into v_email from auth.users where id = p_user_id;

  insert into public.stores (
    name, type, main_category, city, address, phone, owner, owner_user_id,
    emoji, color, rating, commission_percent, plan_code, access_status,
    paid_until, joined, platform_income, sales_month,
    parent_id, is_branch, lat, lon, region, district, settlement,
    show_branches, accept_branch_orders
  ) values (
    v_name,
    v_head.type,
    v_head.main_category,
    coalesce(nullif(btrim(p_city), ''), v_head.city),
    coalesce(nullif(btrim(p_address), ''), v_head.address),
    coalesce(nullif(btrim(p_phone), ''), v_head.phone),
    v_head.owner,
    p_user_id,
    coalesce(nullif(v_head.emoji, ''), '🏬'),
    coalesce(nullif(v_head.color, ''), '#2563eb'),
    '0',
    v_head.commission_percent,
    v_head.plan_code,
    v_head.access_status,
    v_head.paid_until,
    to_char(now(), 'DD.MM.YYYY'),
    0,
    0,
    v_head.id,
    true,
    p_lat,
    p_lon,
    nullif(btrim(p_region), ''),
    nullif(btrim(p_district), ''),
    nullif(btrim(p_settlement), ''),
    v_head.show_branches,
    v_head.accept_branch_orders
  ) returning id into v_store_id;

  insert into public.profiles (user_id, email, display_name, full_name, phone, login, role, store_id, city)
  values (
    p_user_id,
    coalesce(nullif(v_email, ''), v_login || '@bozortj.local'),
    btrim(coalesce(p_name, '')),
    btrim(coalesce(p_name, '')),
    btrim(coalesce(p_phone, '')),
    v_login,
    'seller',
    v_store_id,
    coalesce(nullif(btrim(p_city), ''), v_head.city)
  )
  on conflict (user_id) do update
    set login = excluded.login,
        role = 'seller',
        store_id = excluded.store_id,
        full_name = excluded.full_name,
        phone = excluded.phone,
        city = excluded.city,
        updated_at = now();

  return jsonb_build_object('ok', true, 'store_id', v_store_id, 'head_store_id', v_head.id, 'login', v_login);
end;
$$;

revoke all on function public.service_create_branch(uuid, int, text, text, text, text, text, text, text, text, numeric, numeric) from public;
grant execute on function public.service_create_branch(uuid, int, text, text, text, text, text, text, text, text, numeric, numeric) to service_role;

revoke all on function public.recalc_product_stock(int) from public;
grant execute on function public.recalc_product_stock(int) to service_role;

grant execute on function public.get_my_chain() to authenticated;
grant execute on function public.set_branch_stock(int, int, int, text) to authenticated;
grant execute on function public.stock_delta_branch(int, int, int, text) to authenticated;
grant execute on function public.get_chain_stock() to authenticated;
grant execute on function public.seller_set_store_flags(int, boolean, boolean) to authenticated;

-- ============ 5. Фото товаров ============

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- «12/1712345-nike.jpg» → 12 (id магазина из пути файла). null, если путь не наш.
create or replace function public.path_store_id(p_name text)
returns int
language sql
immutable
as $$
  select case
    when p_name ~ '^[0-9]{1,9}/' then split_part(p_name, '/', 1)::int
    else null
  end
$$;

drop policy if exists "product images read" on storage.objects;
create policy "product images read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'product-images');

drop policy if exists "product images insert" on storage.objects;
create policy "product images insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and (public.my_role() = 'super_admin' or public.can_manage_store(public.path_store_id(name)))
  );

drop policy if exists "product images update" on storage.objects;
create policy "product images update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'product-images'
    and (public.my_role() = 'super_admin' or public.can_manage_store(public.path_store_id(name)))
  );

drop policy if exists "product images delete" on storage.objects;
create policy "product images delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'product-images'
    and (public.my_role() = 'super_admin' or public.can_manage_store(public.path_store_id(name)))
  );
