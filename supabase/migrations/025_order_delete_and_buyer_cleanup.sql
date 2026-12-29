-- 025. Удаление отменённых заказов.
--   1) Продавец отменяет заказ: раньше функция падала на несуществующей таблице
--      order_payments — теперь удаляем чеки из payment_submissions и сам заказ.
--   2) Покупатель может удалить свой отменённый заказ из списка (и из базы).

create or replace function public.seller_cancel_order(p_order_id integer)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
begin
  select o.store_id into v_store from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  delete from public.payment_submissions where order_id = p_order_id;
  delete from public.orders where id = p_order_id;

  return jsonb_build_object('ok', true, 'deleted', true);
end;
$$;

revoke all on function public.seller_cancel_order(integer) from public;
grant execute on function public.seller_cancel_order(integer) to authenticated, service_role;

-- Покупатель: «получено», «отменить» (пока не принят) и «удалить» (свой отменённый).
create or replace function public.buyer_order_action(
  p_order_id integer,
  p_action text,
  p_email text default ''
)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_order public.orders;
  v_email text := lower(coalesce(btrim(p_email), ''));
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if coalesce(v_order.buyer_email, '') <> '' and v_email <> '' and lower(v_order.buyer_email) <> v_email then
    return jsonb_build_object('ok', false, 'error', 'not_your_order');
  end if;

  if p_action = 'cancel' then
    if v_order.status <> 'new' then
      return jsonb_build_object('ok', false, 'error', 'already_accepted');
    end if;
    update public.orders
       set status = 'cancelled', cancelled_at = now(), cancelled_by = 'buyer'
     where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'cancelled');
  end if;

  if p_action = 'received' then
    if v_order.status = 'cancelled' then
      return jsonb_build_object('ok', false, 'error', 'order_cancelled');
    end if;
    update public.orders
       set status = 'delivered',
           delivered_at = now(),
           payment_status = case when payment_method = 'cash' then 'paid' else payment_status end
     where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'delivered');
  end if;

  -- Удалить из своего списка можно только отменённый заказ.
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

revoke all on function public.buyer_order_action(integer, text, text) from public;
grant execute on function public.buyer_order_action(integer, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
