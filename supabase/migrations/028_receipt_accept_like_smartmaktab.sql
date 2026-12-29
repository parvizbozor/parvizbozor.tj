-- 028: чек покупателя принимается всегда (как в SmartMaktab) — «не прошёл проверку» больше не мешает оплате.
--
-- Почему было плохо: оплата шла только через edge-функцию verify-payment-receipt.
-- Если функция не ответила (таймаут на большом фото с телефона, OCR без ключа, сеть),
-- клиент показывал «Чек не прошёл проверку», хотя деньги уже переведены.
--
-- Как теперь:
--   * фото чека сжимается в браузере (не мегабайты), кладётся в Storage;
--   * чек сохраняется в базе даже если OCR ничего не распознал;
--   * сумма не распознана → считаем её равной сумме заказа (покупатель подтвердил оплату),
--     чек уходит продавцу со статусом «оплачено», он может проверить фото;
--   * недоплата (меньше суммы заказа больше чем на 1 с.) помечается отдельно;
--   * функция никогда не возвращает «чек не прошёл» — только «принят».

-- Фото чека (ссылка в Storage) — продавец и Парвиз видят, чем платили.
alter table public.payment_submissions add column if not exists receipt_url text;

create or replace function public.submit_payment_receipt_v2(
  p_order_id integer,
  p_amount numeric default null,
  p_provider text default 'dcity',
  p_ocr_text text default '',
  p_receipt_url text default '',
  p_status_confirmed boolean default false,
  p_payload jsonb default '{}'::jsonb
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
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  -- Без чека оплату не принимаем: нужен текст перевода или фото.
  if coalesce(btrim(p_receipt_url), '') = '' and coalesce(btrim(p_ocr_text), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'receipt_required');
  end if;

  v_expected := coalesce(v_order.total, 0);
  -- Сумма не распознана — доверяем покупателю: он платил ровно сумму заказа.
  v_amount := coalesce(nullif(p_amount, 0), v_expected);

  if v_amount >= v_expected - 1 then
    v_status := 'approved';
  elsif v_amount > 0 then
    v_status := 'underpaid';
  else
    v_status := 'pending';
  end if;

  v_hash := md5(p_order_id::text || '|' || coalesce(p_receipt_url, '') || '|' || coalesce(p_ocr_text, '') || '|' || now()::text);

  insert into public.payment_submissions
    (order_id, receipt_hash, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account,
     status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url)
  values
    (p_order_id, v_hash, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), coalesce(p_provider, 'dcity'),
     coalesce(p_payload->>'recipient_account', ''),
     coalesce(p_status_confirmed, false), v_expected,
     greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0), v_status,
     coalesce(p_receipt_url, ''))
  returning id into v_sub_id;

  if v_status = 'approved' then
    update public.orders
       set payment_status = 'paid',
           payment_method = case when payment_method = 'cash' then payment_method else 'online_pending' end
     where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'paid', 'amount', v_amount, 'expected', v_expected, 'submission_id', v_sub_id);
  elsif v_status = 'underpaid' then
    update public.orders set payment_status = 'underpaid' where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'underpaid', 'paid', v_amount, 'remaining', greatest(v_expected - v_amount, 0), 'expected', v_expected, 'submission_id', v_sub_id);
  end if;

  update public.orders set payment_status = 'unpaid' where id = p_order_id;
  return jsonb_build_object('ok', true, 'status', 'pending', 'amount', v_amount, 'expected', v_expected, 'submission_id', v_sub_id);
end;
$$;

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb) to anon, authenticated;

-- Чек покупателя для продавца: последняя отправка по заказу.
create or replace function public.get_order_receipt(p_order_id integer)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select jsonb_build_object(
        'id', s.id,
        'amount', s.amount_declared,
        'status', s.status,
        'receipt_url', s.receipt_url,
        'provider', s.provider_code,
        'created_at', s.created_at,
        'status_confirmed', s.status_confirmed
      )
       from public.payment_submissions s
      where s.order_id = p_order_id
      order by s.id desc
      limit 1),
    '{}'::jsonb
  );
$$;

grant execute on function public.get_order_receipt(integer) to anon, authenticated;
