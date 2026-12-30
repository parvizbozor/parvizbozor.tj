-- 051: продавец может отклонить чек, который ждёт проверки.
--
-- Зачем: с 050-й миграции по заказу может быть только один чек «на проверке».
-- Если покупатель прислал не то фото (или чек уже использован для другого заказа),
-- продавец должен уметь его отклонить — тогда заказ снова «не оплачен», и покупатель
-- сможет прислать нормальный чек. Раньше кнопки «отклонить» не было: заказ висел
-- в «Ожидании», пока продавец вручную не поставил другой статус оплаты.

create or replace function public.seller_reject_receipt(p_order_id integer, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'order_not_found'); end if;
  if not (public.is_super_admin() or public.in_my_chain(v_order.store_id)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.payment_submissions
     set status = 'rejected',
         review_note = coalesce(nullif(btrim(p_note), ''), 'Отклонено продавцом — чек не подошёл'),
         reviewed_at = now()
   where order_id = v_order.id and status = 'pending';
  update public.orders set payment_status = 'unpaid' where id = v_order.id and payment_status <> 'paid';
  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'number', v_order.number);
end;
$$;

revoke all on function public.seller_reject_receipt(integer, text) from public;
grant execute on function public.seller_reject_receipt(integer, text) to authenticated, service_role;