-- 033: сервер сам сверяет фото с уже присланными чеками.
--
-- Зачем: если у старой записи не было отпечатка (старая версия приложения),
-- то же фото могло пройти второй раз. Теперь edge-функция получает ссылки на
-- ранее присланные чеки магазина, скачивает их и сравнивает отпечатки.

create or replace function public.order_receipt_photos(p_order_id integer, p_days integer default 60)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders;
  v_out jsonb;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(t.obj), '[]'::jsonb) into v_out
    from (
      select jsonb_build_object('url', s.receipt_url, 'number', o.number, 'status', s.status) as obj
        from public.payment_submissions s
        join public.orders o on o.id = s.order_id
       where o.store_id = v_order.store_id
         and s.order_id <> v_order.id
         and coalesce(s.receipt_url, '') <> ''
         and s.status <> 'rejected'
         and s.created_at > now() - (p_days || ' days')::interval
       order by s.id desc
       limit 40
    ) t;

  return coalesce(v_out, '[]'::jsonb);
end;
$$;

grant execute on function public.order_receipt_photos(integer, integer) to anon, authenticated;
