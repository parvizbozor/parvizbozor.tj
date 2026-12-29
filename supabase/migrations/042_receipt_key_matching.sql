-- 042: повтор чека ищем по ключу, который пишет submit_payment_receipt_v2.
-- В payment_submissions.receipt_key один из ключей:
--   'op:<номер операции>', 'photo:<md5(sha-отпечаток фото)>', 'text:<md5(текст OCR)>',
--   'time:<дата+сумма+получатель>', 'url:<md5(url)>'.
-- Раньше мы сравнивали отпечаток с колонкой receipt_hash, где лежит md5(ключа),
-- поэтому повтор по фото не находился и покупатель видел «заказ не найден».

drop function if exists public.receipt_used_anywhere(text, text, text);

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

  -- 1) Ключ чека: номер операции / отпечаток фото / текст распознавания.
  if array_length(v_keys, 1) is not null then
    select s.order_id, o.number, regexp_replace(coalesce(o.phone, ''), '\D', '', 'g') as phone,
           s.created_at, s.status
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
     where s.status <> 'rejected'
       and s.receipt_key = any (v_keys)
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object('found', true, 'kind', 'order', 'order_number', v_row.number,
        'order_phone', v_row.phone, 'used_at', v_row.created_at, 'status', v_row.status);
    end if;
  end if;

  -- 2) Номер операции, записанный в отдельную колонку (без разделителей).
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
      return jsonb_build_object('found', true, 'kind', 'order', 'order_number', v_row.number,
        'order_phone', v_row.phone, 'used_at', v_row.created_at, 'status', v_row.status);
    end if;
  end if;

  -- 3) Тот же чек уже оплачивал тариф продавца.
  if array_length(v_keys, 1) is not null then
    select sp.store_id, sp.created_at, sp.status
      into v_row
      from public.seller_payments sp
     where sp.transaction_id is not null
       and v_tx is not null
       and regexp_replace(upper(btrim(sp.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
     order by sp.id asc
     limit 1;

    if v_row.store_id is not null then
      return jsonb_build_object('found', true, 'kind', 'plan', 'store_id', v_row.store_id,
        'used_at', v_row.created_at, 'status', v_row.status);
    end if;
  end if;

  return jsonb_build_object('found', false);
end;
$$;

grant execute on function public.receipt_used_anywhere(text, text, text) to anon, authenticated, service_role;
