-- 034: защита «по номеру операции и времени чека» (как просил владелец).
--
-- Что даёт:
--   * номер операции банка (2341579769) — главный ключ: повтор невозможен;
--   * дата+время перевода + сумма + получатель — второй ключ, если номера не видно;
--     ловит тот же перевод даже в другом фото/скриншоте;
--   * отпечаток фото — третий ключ;
--   * старый чек (старше 48 часов) не засчитывается автоматически — уходит продавцу;
--   * один и тот же покупатель с той же суммой в течение часа не получает второй
--     автозачёт: второй заказ ждёт проверки продавца.

alter table public.payment_submissions add column if not exists receipt_at timestamptz;

create index if not exists payment_submissions_receipt_number_idx
  on public.payment_submissions (receipt_number) where receipt_number is not null;

create or replace function public.submit_payment_receipt_v2(
  p_order_id integer,
  p_amount numeric default null,
  p_provider text default 'dcity',
  p_ocr_text text default '',
  p_receipt_url text default '',
  p_status_confirmed boolean default false,
  p_payload jsonb default '{}'::jsonb,
  p_recipient_account text default '',
  p_receipt_hash text default ''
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
  v_key text;
  v_number text;
  v_at timestamptz;
  v_has_photo boolean;
  v_prev public.payment_submissions;
  v_prev_order public.orders;
  v_recent int;
  v_rec text;
  v_store public.stores;
  v_card text;
  v_wallet text;
  v_mismatch boolean := false;
  v_note text := '';
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if v_order.payment_status = 'paid' then
    return jsonb_build_object('ok', true, 'status', 'paid', 'already_paid', true,
                              'order_id', v_order.id, 'number', v_order.number);
  end if;

  if coalesce(btrim(p_receipt_url), '') = '' and coalesce(btrim(p_ocr_text), '') = ''
     and coalesce(btrim(p_receipt_hash), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'receipt_required');
  end if;

  v_has_photo := coalesce(btrim(p_receipt_hash), '') <> '';

  -- Номер операции банка.
  v_number := nullif(regexp_replace(coalesce(p_payload->>'receipt_number', ''), '\D', '', 'g'), '');

  -- Дата и время перевода (приходят из распознавания, ISO).
  begin
    v_at := nullif(btrim(coalesce(p_payload->>'receipt_at', '')), '')::timestamptz;
  exception when others then
    v_at := null;
  end;
  if v_at is not null and (v_at > now() + interval '15 minutes' or v_at < now() - interval '180 days') then
    v_at := null;
  end if;

  -- Ключ чека: номер операции → время+сумма+получатель → фото → текст → ссылка.
  v_key := case
    when v_number is not null then 'op:' || v_number
    when v_at is not null then 'time:' || to_char(v_at, 'YYYYMMDDHH24MI') || ':' ||
      replace(coalesce(nullif(p_amount, 0), v_order.total, 0)::text, '.', '_') || ':' ||
      right(regexp_replace(coalesce(p_recipient_account, ''), '\D', '', 'g'), 9)
    when v_has_photo then 'photo:' || md5(lower(btrim(p_receipt_hash)))
    when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text)))
    else 'url:' || md5(coalesce(p_receipt_url, ''))
  end;

  select * into v_prev from public.payment_submissions
   where (receipt_key = v_key or (v_number is not null and receipt_number = v_number))
     and status <> 'rejected'
   limit 1;

  if v_prev.id is not null then
    if v_prev.order_id = v_order.id then
      return jsonb_build_object('ok', true,
        'status', case v_prev.status when 'approved' then 'paid' else v_prev.status end,
        'duplicate', true, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_prev.id);
    end if;
    select * into v_prev_order from public.orders where id = v_prev.order_id;
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used',
                              'used_for_order', v_prev_order.number, 'used_at', v_prev.created_at);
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

  -- Автозачёт только при настоящем отпечатке: фото, номер операции или текст с цифрами.
  if v_status = 'approved' and not v_has_photo and v_number is null
     and not (length(btrim(coalesce(p_ocr_text, ''))) >= 12 and coalesce(p_ocr_text, '') ~ '\d') then
    v_status := 'pending';
    v_note := 'Чек без отпечатка — продавец проверит оплату вручную';
  end if;

  -- Старый перевод (старше 48 часов) не засчитываем автоматически.
  if v_status = 'approved' and v_at is not null and v_at < now() - interval '48 hours' then
    v_status := 'pending';
    v_note := 'Чек от ' || to_char(v_at, 'DD.MM.YYYY HH24:MI') || ' — старый, нужна проверка продавца';
  end if;

  -- Тот же покупатель, та же сумма, другой заказ за последний час — на проверку.
  if v_status = 'approved' and coalesce(v_order.phone, '') <> '' then
    select count(*) into v_recent
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
     where o.phone = v_order.phone
       and s.order_id <> v_order.id
       and s.status = 'approved'
       and coalesce(s.amount_declared, 0) = v_amount
       and s.created_at > now() - interval '60 minutes';
    if v_recent > 0 then
      v_status := 'pending';
      v_note := 'Похожая оплата по этому номеру уже прошла за последний час — продавец проверит';
    end if;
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

  begin
    insert into public.payment_submissions
      (order_id, receipt_hash, receipt_key, receipt_number, receipt_at, amount_declared, ocr_text, ocr_payload,
       provider_code, recipient_account, status_confirmed, expected_amount, shortfall_amount, overpaid_amount,
       status, receipt_url, review_note)
    values
      (v_order.id, md5(v_key), v_key, v_number, v_at, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb),
       coalesce(p_provider, 'dcity'), coalesce(p_recipient_account, ''), coalesce(p_status_confirmed, false), v_expected,
       greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0),
       case when v_mismatch then 'pending' else v_status end,
       coalesce(p_receipt_url, ''), coalesce(v_note, ''))
    returning id into v_sub_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'order_id', v_order.id, 'number', v_order.number);
  end;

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
                            'note', v_note, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text) to anon, authenticated;
