-- 030: оплата находит заказ и по id, и по номеру.
--
-- Причина «Чек не прошёл проверку»: клиент отправлял в оплату НОМЕР заказа (1001),
-- а функция искала заказ по id (16) → order_not_found → красная ошибка при уже
-- переведённых деньгах. Клиент теперь отправляет id, а база на всякий случай
-- принимает и номер — чтобы старые версии приложения тоже работали.

create or replace function public.order_by_id_or_number(p_value integer)
returns public.orders
language sql
stable
security definer
set search_path to 'public'
as $$
  select o.* from public.orders o
   where o.id = p_value or o.number = p_value
   order by (o.id = p_value) desc
   limit 1;
$$;

grant execute on function public.order_by_id_or_number(integer) to anon, authenticated;

create or replace function public.submit_payment_receipt_v2(
  p_order_id integer,
  p_amount numeric default null,
  p_provider text default 'dcity',
  p_ocr_text text default '',
  p_receipt_url text default '',
  p_status_confirmed boolean default false,
  p_payload jsonb default '{}'::jsonb,
  p_recipient_account text default ''
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders;
  v_expected numeric;
  v_amount numeric;
  v_status text;
  v_sub_id bigint;
  v_hash text;
  v_rec text;
  v_store public.stores;
  v_card text;
  v_wallet text;
  v_mismatch boolean := false;
  v_note text := '';
begin
  -- Ищем и по id, и по номеру заказа: покупатель мог прийти со старой версией приложения.
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if coalesce(btrim(p_receipt_url), '') = '' and coalesce(btrim(p_ocr_text), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'receipt_required');
  end if;

  v_expected := coalesce(v_order.total, 0);
  v_amount := coalesce(nullif(p_amount, 0), v_expected);

  if v_amount >= v_expected - 1 then
    v_status := 'approved';
  elsif v_amount > 0 then
    v_status := 'underpaid';
  else
    v_status := 'pending';
  end if;

  v_rec := right(regexp_replace(coalesce(p_recipient_account, ''), '\D', '', 'g'), 9);
  if length(v_rec) = 9 then
    select * into v_store from public.stores where id = v_order.store_id;
    v_card := right(regexp_replace(coalesce(v_store.pay_card, ''), '\D', '', 'g'), 9);
    v_wallet := right(regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g'), 9);
    if not (v_rec = v_card or v_rec = v_wallet) then
      v_mismatch := true;
      v_note := 'Перевод ушёл на другой номер: ' || v_rec || '. Реквизиты магазина: ' || coalesce(nullif(v_card, ''), '—') || ' / ' || coalesce(nullif(v_wallet, ''), '—');
    end if;
  end if;

  v_hash := md5(v_order.id::text || '|' || coalesce(p_receipt_url, '') || '|' || coalesce(p_ocr_text, '') || '|' || now()::text);

  insert into public.payment_submissions
    (order_id, receipt_hash, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account,
     status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note)
  values
    (v_order.id, v_hash, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), coalesce(p_provider, 'dcity'),
     coalesce(p_recipient_account, ''), coalesce(p_status_confirmed, false), v_expected,
     greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0),
     case when v_mismatch then 'pending' else v_status end,
     coalesce(p_receipt_url, ''), coalesce(v_note, ''))
  returning id into v_sub_id;

  if v_mismatch then
    update public.orders set payment_status = 'unpaid' where id = v_order.id;
    return jsonb_build_object('ok', true, 'status', 'pending', 'recipient_mismatch', true,
                              'note', v_note, 'amount', v_amount, 'expected', v_expected,
                              'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
  end if;

  if v_status = 'approved' then
    update public.orders
       set payment_status = 'paid',
           payment_method = case when payment_method = 'cash' then payment_method else 'online_pending' end
     where id = v_order.id;
    return jsonb_build_object('ok', true, 'status', 'paid', 'amount', v_amount, 'expected', v_expected,
                              'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
  elsif v_status = 'underpaid' then
    update public.orders set payment_status = 'underpaid' where id = v_order.id;
    return jsonb_build_object('ok', true, 'status', 'underpaid', 'paid', v_amount,
                              'remaining', greatest(v_expected - v_amount, 0), 'expected', v_expected,
                              'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
  end if;

  update public.orders set payment_status = 'unpaid' where id = v_order.id;
  return jsonb_build_object('ok', true, 'status', 'pending', 'amount', v_amount, 'expected', v_expected,
                            'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text) to anon, authenticated;

-- Чек для продавца — тоже по id или номеру заказа.
create or replace function public.get_order_receipt(p_order_id integer)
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
  if v_order.id is null then return '{}'::jsonb; end if;
  select jsonb_build_object(
      'id', s.id, 'amount', s.amount_declared, 'status', s.status, 'receipt_url', s.receipt_url,
      'provider', s.provider_code, 'created_at', s.created_at, 'status_confirmed', s.status_confirmed,
      'note', s.review_note, 'recipient', s.recipient_account)
    into v_out
    from public.payment_submissions s
   where s.order_id = v_order.id
   order by s.id desc limit 1;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;

grant execute on function public.get_order_receipt(integer) to anon, authenticated;
