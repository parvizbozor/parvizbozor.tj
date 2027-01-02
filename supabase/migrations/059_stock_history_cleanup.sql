-- 059: история склада — только настоящие изменения, и недолго.
--
-- Правило владельца: «неудачные продажи не хранятся; успешные можно, но через
-- две недели стирать автоматически».
--   1) Отмена заказа (покупателем или продавцом) возвращает остатки на склад и
--      удаляет движения этого заказа — в истории остаются только реальные списания.
--   2) get_chain_stock_moves пересоздана как VOLATILE: перед чтением сама удаляет
--      движения старше 14 дней (STABLE-функции не могут писать).
--   3) Индекс stock_moves(created_at) — чтобы очистка не сканировала всю таблицу.

-- ============ 1) Отмена = остатки возвращаются, движения заказа стираются ============

create or replace function public.buyer_order_action(
  p_order_id integer,
  p_action text,
  p_email text default ''::text,
  p_code text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_order public.orders;
  v_email text := lower(coalesce(btrim(p_email), ''));
  v_code text := upper(coalesce(btrim(p_code), ''));
  v_item jsonb;
  v_pid int;
  v_qty int;
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if coalesce(v_order.buyer_email, '') = '' then
    if v_code = '' or v_code <> upper(coalesce(v_order.payment_code, '')) then
      return jsonb_build_object('ok', false, 'error', 'not_your_order');
    end if;
  elsif v_email = '' or v_email <> lower(coalesce(v_order.buyer_email, '')) then
    return jsonb_build_object('ok', false, 'error', 'not_your_order');
  end if;

  if p_action = 'cancel' then
    if v_order.status <> 'new' then
      return jsonb_build_object('ok', false, 'error', 'already_accepted');
    end if;
    update public.orders set status = 'cancelled', cancelled_at = now(), cancelled_by = 'buyer' where id = p_order_id;
    -- Неудачная продажа: остатки возвращаем, движения этого заказа из истории стираем.
    for v_item in select * from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb)) loop
      v_pid := coalesce(nullif(v_item ->> 'productId', '')::int, nullif(v_item ->> 'product_id', '')::int);
      v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
      if v_pid is not null then
        update public.product_stock
           set stock = stock + v_qty, updated_at = now()
         where product_id = v_pid and store_id = v_order.store_id;
      end if;
    end loop;
    delete from public.stock_moves
     where store_id = v_order.store_id
       and reason like 'Заказ №' || v_order.number || ' %';
    return jsonb_build_object('ok', true, 'status', 'cancelled');
  end if;

  if p_action = 'received' then
    if v_order.status = 'cancelled' then
      return jsonb_build_object('ok', false, 'error', 'order_cancelled');
    end if;
    update public.orders
       set status = 'delivered', delivered_at = now(),
           payment_status = case when payment_method = 'cash' then 'paid' else payment_status end
     where id = p_order_id;
    -- Продажа засчитывается один раз — при первом подтверждении получения.
    if v_order.status <> 'delivered' then
      for v_item in select * from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb)) loop
        v_pid := coalesce(nullif(v_item ->> 'productId', '')::int, nullif(v_item ->> 'product_id', '')::int);
        v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
        if v_pid is not null then
          update public.products
             set sales = coalesce(sales, 0) + v_qty
           where id = v_pid;
        end if;
      end loop;
    end if;
    return jsonb_build_object('ok', true, 'status', 'delivered');
  end if;

  if p_action = 'delete' then
    if v_order.status <> 'cancelled' then
      return jsonb_build_object('ok', false, 'error', 'cancel_first');
    end if;
    delete from public.payment_submissions where order_id = p_order_id;
    delete from public.orders where id = p_order_id;
    return jsonb_build_object('ok', true, 'deleted', true);
  end if;

  return jsonb_build_object('ok', false, 'error', 'unknown_action');
end;
$$;

revoke execute on function public.buyer_order_action(integer, text, text, text) from public;
grant execute on function public.buyer_order_action(integer, text, text, text) to anon, authenticated, service_role;

-- Продавец отменяет заказ: заказ удаляется, остатки возвращаются, движения стираются.
create or replace function public.seller_cancel_order(p_order_id integer)
returns jsonb
language plpgsql security definer set search_path = 'public', 'pg_temp' as $$
declare
  v_order public.orders;
  v_item jsonb;
  v_pid int;
  v_qty int;
begin
  select * into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_order.store_id) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  -- Успешная продажа не отменяется: завершённый заказ удалять нельзя.
  if v_order.status = 'delivered' then
    return jsonb_build_object('ok', false, 'error', 'already_delivered');
  end if;

  -- Неудачная продажа: возвращаем остатки и стираем движения заказа из истории.
  for v_item in select * from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb)) loop
    v_pid := coalesce(nullif(v_item ->> 'productId', '')::int, nullif(v_item ->> 'product_id', '')::int);
    v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
    if v_pid is not null then
      update public.product_stock
         set stock = stock + v_qty, updated_at = now()
       where product_id = v_pid and store_id = v_order.store_id;
    end if;
  end loop;
  delete from public.stock_moves
   where store_id = v_order.store_id
     and reason like 'Заказ №' || v_order.number || ' %';

  delete from public.payment_submissions where order_id = p_order_id;
  delete from public.orders where id = p_order_id;

  return jsonb_build_object('ok', true, 'deleted', true);
end;
$$;

revoke all on function public.seller_cancel_order(integer) from public;
grant execute on function public.seller_cancel_order(integer) to authenticated, service_role;

-- ============ 2) История: читаем и тут же стираем старше 14 дней ============

create or replace function public.get_chain_stock_moves(p_limit integer default 40)
returns table (
  product_id integer,
  store_id integer,
  delta integer,
  stock_after integer,
  reason text,
  created_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  -- База не растёт: движения старше двух недель не нужны.
  delete from public.stock_moves
   where stock_moves.created_at < now() - interval '14 days';

  return query
    select m.product_id, m.store_id, m.delta, m.stock_after, m.reason, m.created_at
      from public.stock_moves m
     where public.can_manage_store(m.store_id)
     order by m.created_at desc
     limit greatest(1, least(coalesce(p_limit, 40), 200));
end;
$$;

revoke all on function public.get_chain_stock_moves(integer) from public;
grant execute on function public.get_chain_stock_moves(integer) to authenticated, service_role;

-- Индекс под автоочистку.
create index if not exists stock_moves_created_idx on public.stock_moves (created_at);
