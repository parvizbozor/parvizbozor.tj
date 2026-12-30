-- 044: история движений склада для панели магазина.
-- В базе эта функция уже была создана вручную (через SQL Editor), в репозитории её не было —
-- теперь она зафиксирована миграцией и доступна только вошедшим продавцам (не PUBLIC).
--
-- Возвращает последние движения остатков по магазинам, которыми управляет продавец
-- (свой магазин + его филиалы, для Парвиза — все).

create or replace function public.get_chain_stock_moves(p_limit integer default 40)
returns table (
  product_id integer,
  store_id integer,
  delta integer,
  stock_after integer,
  reason text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.product_id, m.store_id, m.delta, m.stock_after, m.reason, m.created_at
    from public.stock_moves m
   where public.can_manage_store(m.store_id)
   order by m.created_at desc
   limit greatest(1, least(coalesce(p_limit, 40), 200));
$$;

revoke all on function public.get_chain_stock_moves(integer) from public;
grant execute on function public.get_chain_stock_moves(integer) to authenticated, service_role;