-- BozorTJ · 018 · Филиалы на стороне покупателя.
--
-- Что появляется:
--   1. nearest_branches() — головной магазин показывается всегда, а филиал —
--      только если продавец включил «показывать филиалы покупателям» и
--      «принимать заказы из филиала».
--   2. create_branch_order() — заказ покупателя приходит в конкретный филиал:
--      сервер сам проверяет, что товар из этой сети и что остатка в этом
--      филиале хватает, списывает остаток и пишет движение в stock_moves.
--   3. in_my_chain() + политика «orders read seller» — головной магазин видит
--      заказы своих филиалов (и только своей сети).
--   4. get_chain_orders() — заказы всей сети для панели магазина
--      (у головного — и свои, и филиальные; у филиала — только свои).
--
-- Миграция идемпотентна.

-- ============ 1. Ближайшие филиалы: главный магазин виден всегда ============

create or replace function public.nearest_branches(
  p_product_id integer,
  p_lat numeric,
  p_lon numeric,
  p_limit integer default 8
) returns table (
  store_id integer,
  store_name text,
  address text,
  phone text,
  stock integer,
  distance_km numeric
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    s.id,
    s.name,
    coalesce(nullif(s.address, ''), nullif(s.settlement, ''), s.city),
    s.phone,
    ps.stock,
    public.distance_km(p_lat, p_lon, s.lat, s.lon)
  from public.product_stock ps
  join public.stores s on s.id = ps.store_id
  where ps.product_id = p_product_id
    and ps.stock > 0
    and p_product_id is not null
    -- головной магазин — это «главный филиал», он виден всегда;
    -- филиал — только если в головном включены «показывать филиалы покупателям»
    -- и «принимать заказы из филиала», а сам филиал не закрыт для заказов
    and (
      s.parent_id is null
      or (
        s.accept_branch_orders = true
        and exists (
          select 1 from public.stores h
           where h.id = s.parent_id
             and h.show_branches = true
             and h.accept_branch_orders = true
        )
      )
    )
  order by
    (s.lat is null) asc,
    public.distance_km(p_lat, p_lon, s.lat, s.lon) asc nulls last,
    s.id asc
  limit greatest(1, least(coalesce(p_limit, 8), 50))
$$;

revoke all on function public.nearest_branches(integer, numeric, numeric, integer) from public;
grant execute on function public.nearest_branches(integer, numeric, numeric, integer) to anon, authenticated, service_role;

-- ============ 2. Заказ в филиал ============
-- Отличия от create_order(): проверка «товар из этой сети», проверка остатка
-- именно в выбранном филиале, списание остатка и запись движения склада.
-- Если остатка не хватает — заказ не создаётся (а не «продаём в минус»).

create or replace function public.create_branch_order(
  p_store_id int,
  p_customer text,
  p_phone text,
  p_city text,
  p_address text,
  p_items jsonb,
  p_subtotal numeric,
  p_delivery numeric,
  p_discount numeric,
  p_promo text,
  p_total numeric,
  p_payment_method text,
  p_buyer_email text,
  p_comment text
) returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_head int;
  v_store_name text;
  v_num int;
  v_code text;
  v_order public.orders;
  v_item jsonb;
  v_pid int;
  v_qty int;
  v_name text;
  v_avail int;
begin
  select coalesce(s.parent_id, s.id), s.name
    into v_head, v_store_name
    from public.stores s
   where s.id = p_store_id;

  if v_head is null then
    raise exception 'store_not_found' using errcode = 'P0002';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'no_items' using errcode = 'P0001';
  end if;

  -- Филиал может временно не принимать заказы — тогда покупатель выбирает другой.
  if exists (
    select 1 from public.stores s
     where s.id = p_store_id and s.parent_id is not null and s.accept_branch_orders = false
  ) then
    raise exception 'branch_orders_disabled' using errcode = 'P0001';
  end if;

  -- Проверка товаров и остатка в выбранном филиале.
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_pid := coalesce(
      nullif(v_item ->> 'productId', '')::int,
      nullif(v_item ->> 'product_id', '')::int
    );
    v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
    if v_pid is null then
      raise exception 'bad_item' using errcode = 'P0001';
    end if;
    select p.name into v_name
      from public.products p
     where p.id = v_pid and p.store_id = v_head and p.active;
    if v_name is null then
      raise exception 'product_not_from_store:%', v_pid using errcode = 'P0001';
    end if;
    select coalesce(stock, 0) into v_avail
      from public.product_stock
     where product_id = v_pid and store_id = p_store_id;
    if coalesce(v_avail, 0) < v_qty then
      raise exception 'not_enough_stock:%:%', v_name, coalesce(v_avail, 0) using errcode = 'P0001';
    end if;
  end loop;

  select coalesce(max(number), 1000) + 1 into v_num from public.orders;
  v_code := 'PAY-' || lpad(v_num::text, 5, '0') || '-' ||
            substr(md5(random()::text || clock_timestamp()::text), 1, 4);

  insert into public.orders
    (number, store_id, customer_name, phone, city, address, items, subtotal, delivery, discount, promo, total,
     payment_method, payment_status, payment_code, status, comment, buyer_email)
  values
    (v_num, p_store_id, p_customer, p_phone, p_city, p_address, p_items, p_subtotal, p_delivery, p_discount,
     p_promo, p_total, p_payment_method, 'unpaid', v_code, 'new', p_comment, p_buyer_email)
  returning * into v_order;

  -- Списываем остаток именно у того филиала, куда пришёл заказ.
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_pid := coalesce(
      nullif(v_item ->> 'productId', '')::int,
      nullif(v_item ->> 'product_id', '')::int
    );
    v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));

    update public.product_stock
       set stock = greatest(0, stock - v_qty), updated_at = now()
     where product_id = v_pid and store_id = p_store_id;

    insert into public.stock_moves (product_id, store_id, delta, stock_after, reason, user_id)
    values (
      v_pid,
      p_store_id,
      -v_qty,
      (select stock from public.product_stock where product_id = v_pid and store_id = p_store_id),
      'Заказ №' || v_num || ' · ' || coalesce(nullif(btrim(p_customer), ''), 'покупатель'),
      auth.uid()
    );

    perform public.recalc_product_stock(v_pid);
    update public.products
       set sales = coalesce(sales, 0) + v_qty
     where id = v_pid;
  end loop;

  return v_order;
end;
$$;

revoke all on function public.create_branch_order(
  int, text, text, text, text, jsonb, numeric, numeric, numeric, text, numeric, text, text, text
) from public;
grant execute on function public.create_branch_order(
  int, text, text, text, text, jsonb, numeric, numeric, numeric, text, numeric, text, text, text
) to anon, authenticated, service_role;

-- ============ 3. Заказы своей сети ============

create or replace function public.in_my_chain(p_store_id int)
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
       and p.store_id is not null
       and (
         p.role = 'super_admin'
         or p.store_id = p_store_id
         or exists (
           select 1 from public.stores s
            where s.id = p_store_id and s.parent_id = p.store_id
         )
       )
  );
$$;

comment on function public.in_my_chain(int) is
  'Заказ/магазин относится к моей сети: мой магазин, его филиал или я супер-админ.';

grant execute on function public.in_my_chain(int) to authenticated, anon, service_role;

drop policy if exists orders read seller on public.orders;
create policy orders read seller on public.orders
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or public.in_my_chain(orders.store_id)
  );

create or replace function public.get_chain_orders(p_store_id int)
returns setof public.orders
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_head int;
  v_is_branch boolean;
  v_super boolean;
begin
  v_super := public.my_role() = 'super_admin';
  if not (v_super or public.can_manage_store(p_store_id)) then
    return;
  end if;
  select coalesce(s.parent_id, s.id), (s.parent_id is not null)
    into v_head, v_is_branch
    from public.stores s
   where s.id = p_store_id;
  if v_head is null then
    return;
  end if;
  -- Филиал видит только свои заказы, головной магазин — заказы всей сети.
  if v_is_branch and not v_super then
    return query
      select o.* from public.orders o
       where o.store_id = p_store_id
       order by o.id desc;
    return;
  end if;
  return query
    select o.*
      from public.orders o
     where o.store_id = v_head
        or exists (select 1 from public.stores s where s.id = o.store_id and s.parent_id = v_head)
     order by o.id desc;
end;
$$;

revoke all on function public.get_chain_orders(int) from public;
grant execute on function public.get_chain_orders(int) to authenticated, anon, service_role;
