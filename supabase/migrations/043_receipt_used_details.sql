-- 043: тот же поиск чека, но с деталями: какой заказ, на какую сумму, когда и в каком магазине.
-- Нужно, чтобы покупателю честно написать: «с этим чеком уже куплен заказ №1001 от 29.12 на 2.00 с.»

create or replace function public.receipt_used_anywhere(p_tx text, p_hash text default null, p_ocr_text text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9]', '', 'g'), '');
  v_tx_key text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9-]', '', 'g'), '');
  v_hash text := nullif(lower(btrim(coalesce(p_hash, ''))), '');
  v_ocr text := nullif(btrim(coalesce(p_ocr_text, '')), '');
  v_keys text[] := '{}';
  v_row record;
begin
  if v_tx_key is not null then
    v_keys := v_keys || ('op:' || v_tx_key);
  end if;
  if v_tx is not null and v_tx is distinct from v_tx_key then
    v_keys := v_keys || ('op:' || v_tx);
  end if;
  if v_hash is not null then
    v_keys := v_keys || ('photo:' || md5(v_hash));
  end if;
  if v_ocr is not null then
    v_keys := v_keys || ('text:' || md5(lower(v_ocr)));
  end if;

  -- 1) По ключу чека: номер операции / фото / текст распознавания.
  if array_length(v_keys, 1) is not null then
    select s.order_id, o.number, o.total, o.created_at as order_created, s.created_at, s.status, st.name as store_name
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
      left join public.stores st on st.id = o.store_id
     where s.status <> 'rejected'
       and s.receipt_key = any (v_keys)
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'order', 'order_id', v_row.order_id, 'order_number', v_row.number,
        'order_total', v_row.total, 'order_date', v_row.order_created,
        'used_at', v_row.created_at, 'status', v_row.status, 'store_name', v_row.store_name
      );
    end if;
  end if;

  -- 2) Номер операции в отдельной колонке (без дефисов и пробелов).
  if v_tx is not null then
    select s.order_id, o.number, o.total, o.created_at as order_created, s.created_at, s.status, st.name as store_name
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
      left join public.stores st on st.id = o.store_id
     where s.transaction_id is not null
       and regexp_replace(upper(btrim(s.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
       and s.status <> 'rejected'
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'order', 'order_id', v_row.order_id, 'order_number', v_row.number,
        'order_total', v_row.total, 'order_date', v_row.order_created,
        'used_at', v_row.created_at, 'status', v_row.status, 'store_name', v_row.store_name
      );
    end if;
  end if;

  -- 3) Этот чек уже оплачивал тариф продавца.
  if v_tx is not null then
    select sp.store_id, sp.created_at, sp.status, st.name as store_name
      into v_row
      from public.seller_payments sp
      left join public.stores st on st.id = sp.store_id
     where sp.transaction_id is not null
       and regexp_replace(upper(btrim(sp.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
     order by sp.id asc
     limit 1;

    if v_row.store_id is not null then
      return jsonb_build_object(
        'found', true, 'kind', 'plan', 'store_id', v_row.store_id, 'store_name', v_row.store_name,
        'used_at', v_row.created_at, 'status', v_row.status
      );
    end if;
  end if;

  return jsonb_build_object('found', false);
end;
$$;

grant execute on function public.receipt_used_anywhere(text, text, text) to anon, authenticated, service_role;
