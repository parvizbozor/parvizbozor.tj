-- 027: удаление магазина и покупателя из панели Парвиза + доставка «по умолчанию» для всех товаров.
--
-- 1) Парвиз может полностью удалить магазин: товары, остатки, заказы, чеки, подписки,
--    карты продавца, уведомления, филиалы — всё уходит из базы (каскадом по FK).
-- 2) Парвиз может полностью удалить покупателя: аккаунт входа, профиль, уведомления,
--    его заказы и чеки.
-- 3) «Доставка по умолчанию» у магазина теперь применяется и к уже созданным товарам,
--    у которых своя сумма не задана (0) — поэтому покупатель сразу видит новую цену.

-- ---------- удаление магазина ----------
create or replace function public.admin_delete_store(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_products int := 0;
  v_orders int := 0;
begin
  if not public.is_platform_owner() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if not exists (select 1 from public.stores where id = p_id) then
    return jsonb_build_object('ok', false, 'error', 'store_not_found');
  end if;

  select count(*) into v_products from public.products where store_id = p_id;
  select count(*) into v_orders from public.orders where store_id = p_id;

  -- Профили продавцов остаются, но без магазина: аккаунт не ломаем.
  update public.profiles set store_id = null where store_id = p_id;

  -- Дальше каскад: products (product_stock, stock_moves), orders (payment_submissions),
  -- seller_payments, store_subscriptions, seller_payment_cards, store_categories,
  -- notifications(store_id), филиалы (parent_id).
  delete from public.stores where id = p_id;

  return jsonb_build_object('ok', true, 'products_deleted', v_products, 'orders_deleted', v_orders);
end;
$$;

grant execute on function public.admin_delete_store(integer) to authenticated;

-- ---------- покупатели: список ----------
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
  created_at timestamp with time zone
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select p.user_id,
         coalesce(nullif(p.login, ''), split_part(coalesce(p.email, ''), '@', 1)) as login,
         coalesce(nullif(p.contact_email, ''), p.email) as email,
         p.phone,
         coalesce(nullif(p.full_name, ''), p.display_name) as full_name,
         p.city,
         (select count(*)::int from public.orders o
           where o.buyer_email in (p.email, p.contact_email)
              or (p.phone is not null and o.phone = p.phone)),
         (select coalesce(sum(o.total), 0) from public.orders o
           where o.buyer_email in (p.email, p.contact_email)
              or (p.phone is not null and o.phone = p.phone)),
         p.created_at
    from public.profiles p
   where coalesce(p.role, 'buyer') = 'buyer'
   order by p.created_at desc nulls last;
$$;

grant execute on function public.admin_buyers() to authenticated;

-- ---------- удаление покупателя (полностью) ----------
create or replace function public.admin_delete_buyer(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_profile public.profiles;
  v_orders int := 0;
begin
  if not public.is_platform_owner() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  select * into v_profile from public.profiles where user_id = p_user_id limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'buyer_not_found');
  end if;
  if coalesce(v_profile.role, 'buyer') <> 'buyer' then
    return jsonb_build_object('ok', false, 'error', 'not_a_buyer');
  end if;
  if p_user_id = auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'cannot_delete_self');
  end if;

  -- Заказы покупателя: чеки уходят каскадом.
  select count(*) into v_orders from public.orders o
   where o.buyer_email in (v_profile.email, v_profile.contact_email)
      or (v_profile.phone is not null and o.phone = v_profile.phone);
  delete from public.orders o
   where o.buyer_email in (v_profile.email, v_profile.contact_email)
      or (v_profile.phone is not null and o.phone = v_profile.phone);

  -- Уведомления и профиль: каскад от auth.users.
  delete from public.notifications where user_id = p_user_id;
  delete from public.profiles where user_id = p_user_id;
  delete from auth.users where id = p_user_id;

  return jsonb_build_object('ok', true, 'orders_deleted', v_orders);
end;
$$;

grant execute on function public.admin_delete_buyer(uuid) to authenticated;

-- ---------- доставка по умолчанию применяется к товарам без своей суммы ----------
create or replace function public.seller_set_delivery_price(p_store_id integer, p_price numeric)
returns public.stores
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_out public.stores;
  v_price numeric := greatest(0, coalesce(p_price, 0));
begin
  if not public.can_manage_store(p_store_id) then raise exception 'forbidden'; end if;

  update public.stores set delivery_price = v_price where id = p_store_id returning * into v_out;

  -- Товары, где продавец не задал свою сумму, получают новую цену доставки магазина.
  update public.products
     set delivery_price = v_price
   where store_id = p_store_id and coalesce(delivery_price, 0) = 0 and v_price > 0;

  return v_out;
end;
$$;

grant execute on function public.seller_set_delivery_price(integer, numeric) to authenticated;
