-- 024. Оплата и жизненный цикл заказа.
--   1) Способы оплаты магазина: наличными при получении / онлайн-перевод.
--   2) Реквизиты магазина доступны покупателю (pay_* + способы оплаты).
--   3) Время статусов заказа: принят, в доставке (через сколько), доставлен, отменён.
--   4) Продавец: принять, отправить в доставку с временем, отменить (удаление из базы).
--   5) Покупатель: «получено», отмена до принятия продавцом.
--   6) Оплата прошла → заказ автоматически принят.
--   7) Города доставки по умолчанию (таблица zones была пустая — выбор города не работал).

-- ============ 1. Способы оплаты магазина ============
alter table public.stores add column if not exists pay_cash boolean not null default true;
alter table public.stores add column if not exists pay_online boolean not null default true;

comment on column public.stores.pay_cash is 'Магазин принимает оплату при получении';
comment on column public.stores.pay_online is 'Магазин принимает онлайн-перевод (карта/кошелёк)';

create or replace function public.seller_save_payment_methods(
  p_store_id integer default null,
  p_cash boolean default true,
  p_online boolean default true
) returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int := coalesce(p_store_id, public.my_store_id());
begin
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'no_store');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.stores
     set pay_cash = coalesce(p_cash, true),
         pay_online = coalesce(p_online, true)
   where id = v_store;
  return jsonb_build_object('ok', true, 'store_id', v_store);
end;
$$;

grant execute on function public.seller_save_payment_methods(integer, boolean, boolean) to authenticated, service_role;

-- Реквизиты + способы оплаты одним ответом для покупателя.
create or replace function public.get_store_payment(p_store_id integer)
returns jsonb
language sql stable security definer set search_path = 'public' as $$
  select jsonb_build_object(
    'store_id', s.id,
    'name', s.name,
    'city', s.city,
    'address', s.address,
    'phone', s.phone,
    'bank', s.pay_bank,
    'card', s.pay_card,
    'holder', s.pay_holder,
    'pay_phone', s.pay_phone,
    'note', s.pay_note,
    'pay_cash', s.pay_cash,
    'pay_online', s.pay_online
  )
  from public.stores s
  where s.id = p_store_id
$$;

grant execute on function public.get_store_payment(integer) to anon, authenticated, service_role;

-- ============ 2. Время статусов заказа ============
alter table public.orders
  add column if not exists accepted_at timestamptz,
  add column if not exists delivered_at timestamptz,
  add column if not exists eta_at timestamptz,
  add column if not exists eta_minutes integer,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by text not null default '';

comment on column public.orders.eta_at is 'Когда заказ прибудет к покупателю';
comment on column public.orders.delivered_at is 'Когда покупатель подтвердил получение';

-- Оплата прошла → заказ сразу принят продавцом.
create or replace function public.orders_accept_on_paid()
returns trigger
language plpgsql
as $$
begin
  if new.payment_status = 'paid'
     and coalesce(new.status, 'new') = 'new' then
    new.status := 'accepted';
    new.accepted_at := coalesce(new.accepted_at, now());
  end if;
  return new;
end;
$$;

drop trigger if exists trg_orders_accept_on_paid on public.orders;
create trigger trg_orders_accept_on_paid
  before update of payment_status on public.orders
  for each row execute function public.orders_accept_on_paid();

-- ============ 3. Продавец: действия с заказом ============
create or replace function public.seller_accept_order(p_order_id integer)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_status text;
begin
  select o.store_id, o.status into v_store, v_status from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'order_cancelled');
  end if;

  update public.orders
     set status = 'accepted',
         accepted_at = coalesce(accepted_at, now())
   where id = p_order_id;

  return jsonb_build_object('ok', true, 'status', 'accepted');
end;
$$;

create or replace function public.seller_start_delivery(p_order_id integer, p_minutes integer default 60)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_min int := greatest(5, least(coalesce(p_minutes, 60), 1440));
begin
  select o.store_id into v_store from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  update public.orders
     set status = 'delivering',
         eta_minutes = v_min,
         eta_at = now() + make_interval(mins => v_min),
         accepted_at = coalesce(accepted_at, now())
   where id = p_order_id and status <> 'cancelled';

  return jsonb_build_object('ok', true, 'status', 'delivering', 'eta_minutes', v_min);
end;
$$;

-- Продавец отменяет заказ — заказ удаляется из базы полностью.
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

  delete from public.order_payments where order_id = p_order_id;
  delete from public.orders where id = p_order_id;

  return jsonb_build_object('ok', true, 'deleted', true);
end;
$$;

-- ============ 4. Покупатель: получено / отмена ============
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

  -- Чужой заказ трогать нельзя: сверяем почту покупателя (гостевой заказ — почты нет).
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

  return jsonb_build_object('ok', false, 'error', 'unknown_action');
end;
$$;

revoke all on function public.seller_accept_order(integer) from public;
revoke all on function public.seller_start_delivery(integer, integer) from public;
revoke all on function public.seller_cancel_order(integer) from public;
revoke all on function public.buyer_order_action(integer, text, text) from public;

grant execute on function public.seller_accept_order(integer) to authenticated, service_role;
grant execute on function public.seller_start_delivery(integer, integer) to authenticated, service_role;
grant execute on function public.seller_cancel_order(integer) to authenticated, service_role;
grant execute on function public.buyer_order_action(integer, text, text) to authenticated, service_role;

-- ============ 5. Города доставки по умолчанию ============
insert into public.zones (city, cost, free_from, days)
select v.city, v.cost, v.free_from, v.days
from (values
  ('Душанбе', 15, 1000, 'в день заказа'),
  ('Данғара', 25, 1500, '1–2 дня'),
  ('Бохтар', 35, 2000, '1–2 дня'),
  ('Куляб', 35, 2000, '2 дня'),
  ('Худжанд', 45, 2500, '2–3 дня'),
  ('Истаравшан', 45, 2500, '2–3 дня'),
  ('Турсунзаде', 25, 1500, '1–2 дня'),
  ('Вахдат', 20, 1200, '1 день'),
  ('Гиссар', 20, 1200, '1 день')
) as v(city, cost, free_from, days)
where not exists (select 1 from public.zones z where lower(z.city) = lower(v.city));

-- ============ 6. Обновляем кэш схемы PostgREST (иначе новые функции «не находятся») ============
notify pgrst, 'reload schema';
