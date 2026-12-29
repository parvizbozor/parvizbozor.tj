-- 040: номер операции сравниваем без разделителей.
-- Раньше номер из OCR чистился от дефисов/пробелов, а в базе оставался как есть,
-- поэтому чек с номером «TEST-TX-99999» повторно проходил как новый.

create or replace function public.receipt_used_anywhere(p_tx text, p_hash text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9]', '', 'g'), '');
  v_hash text := nullif(lower(btrim(coalesce(p_hash, ''))), '');
  v_row record;
begin
  if v_tx is not null then
    select s.order_id, o.number, regexp_replace(coalesce(o.phone, ''), '\D', '', 'g') as phone,
           s.created_at, s.status
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
     where s.transaction_id is not null
       and regexp_replace(upper(btrim(s.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
       and s.status <> 'rejected'
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'order', 'order_number', v_row.number,
        'order_phone', v_row.phone, 'used_at', v_row.created_at, 'status', v_row.status
      );
    end if;

    select sp.store_id, sp.created_at, sp.status
      into v_row
      from public.seller_payments sp
     where sp.transaction_id is not null
       and regexp_replace(upper(btrim(sp.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
     order by sp.id asc
     limit 1;

    if v_row.store_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'plan', 'store_id', v_row.store_id,
        'used_at', v_row.created_at, 'status', v_row.status
      );
    end if;
  end if;

  -- Тот же файл чека (отпечаток SHA-256 или старый md5) уже прикладывали к другому заказу.
  if v_hash is not null then
    select s.order_id, o.number, s.created_at, s.status
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
     where lower(btrim(s.receipt_hash)) = v_hash
       and s.status <> 'rejected'
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'order', 'order_number', v_row.number,
        'used_at', v_row.created_at, 'status', v_row.status
      );
    end if;

    select sp.store_id, sp.created_at, sp.status
      into v_row
      from public.seller_payments sp
     where lower(btrim(sp.receipt_hash)) = v_hash
     order by sp.id asc
     limit 1;

    if v_row.store_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'plan', 'store_id', v_row.store_id,
        'used_at', v_row.created_at, 'status', v_row.status
      );
    end if;
  end if;

  return jsonb_build_object('found', false);
end;
$$;

grant execute on function public.receipt_used_anywhere(text, text) to anon, authenticated, service_role;
