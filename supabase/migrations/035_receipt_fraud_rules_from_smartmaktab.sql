-- 035: правила проверки чека перенесены из SmartMaktab (github.com/smartmaktabtj/smartmaktab).
-- Применено в базе несколькими шагами (035–039): уточнялись правило недоплаты,
-- отказ от эвристики «похожая оплата за час» и статус заказа «pending».
--
-- Что взято оттуда напрямую:
--   1) Дубликат ловится ТРЕМЯ способами одновременно:
--        • отпечаток файла (receipt_hash / receipt_key);
--        • номер операции банка (transaction_id) — уникальные индексы;
--        • точное совпадение «дата-время перевода + банк + сумма».
--   2) Автозачёт только если одновременно: статус «успешный», есть номер операции,
--      счёт получателя совпадает с реквизитами магазина, сумма не меньше заказа.
--   3) Чек, оплаченный задолго до оформления заказа (более 12 часов), не засчитывается.
--   4) Всё остальное — не отказ, а ручная проверка продавцом (status = pending).
--
-- Наш дополнительный уровень: если сервер не смог распознать текст (нет OCR),
-- фото всё равно принимается, но только по уникальному отпечатку и при совпадении
-- получателя и суммы; иначе — ручная проверка.

alter table public.payment_submissions add column if not exists transaction_id text;

-- Номер операции банка — уникален в паре с банком и в паре с получателем (как в SmartMaktab).
create unique index if not exists payment_submissions_provider_tx_uidx
  on public.payment_submissions (provider_code, transaction_id)
  where transaction_id is not null and btrim(transaction_id) <> '';

create unique index if not exists payment_submissions_tx_recipient_uidx
  on public.payment_submissions (transaction_id, recipient_account)
  where transaction_id is not null and btrim(transaction_id) <> ''
    and recipient_account is not null and btrim(recipient_account) <> '';

create index if not exists payment_submissions_paid_at_idx
  on public.payment_submissions (provider_code, receipt_at, amount_declared)
  where receipt_at is not null;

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
  v_provider text;
  v_recip text;
  v_has_photo boolean;
  v_ocr boolean;
  v_dup public.payment_submissions;
  v_dup_order public.orders;
  v_rec_ok boolean := false;
  v_confirmed boolean := false;
  v_store public.stores;
  v_card text;
  v_wallet text;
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

  v_provider := lower(coalesce(nullif(btrim(p_provider), ''), 'dcity'));
  v_has_photo := coalesce(btrim(p_receipt_hash), '') <> '';
  v_ocr := coalesce((p_payload->>'source'), '') = 'ocr_space';
  v_confirmed := coalesce(p_status_confirmed, false);

  -- Номер операции: только буквы/цифры, верхний регистр (как в SmartMaktab).
  v_number := nullif(regexp_replace(upper(btrim(coalesce(p_payload->>'receipt_number', ''))), '[^A-Z0-9-]', '', 'g'), '');

  begin
    v_at := nullif(btrim(coalesce(p_payload->>'receipt_at', '')), '')::timestamptz;
  exception when others then
    v_at := null;
  end;
  if v_at is not null and (v_at > now() + interval '15 minutes' or v_at < now() - interval '180 days') then
    v_at := null;
  end if;

  -- Счёт получателя в формате как в чеке: 9 цифр → 992XXXXXXXXX.
  v_recip := regexp_replace(coalesce(p_recipient_account, ''), '\D', '', 'g');
  if length(v_recip) = 9 then
    v_recip := '992' || v_recip;
  end if;

  v_expected := coalesce(v_order.total, 0);
  v_amount := coalesce(nullif(p_amount, 0), v_expected);

  -- Ключ чека: номер операции → время+сумма+получатель → фото → текст → ссылка.
  v_key := case
    when v_number is not null then 'op:' || v_number
    when v_at is not null then 'time:' || to_char(v_at, 'YYYYMMDDHH24MI') || ':' ||
      replace(v_amount::text, '.', '_') || ':' || right(v_recip, 9)
    when v_has_photo then 'photo:' || md5(lower(btrim(p_receipt_hash)))
    when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text)))
    else 'url:' || md5(coalesce(p_receipt_url, ''))
  end;

  -- Проверка дубликата: отпечаток / номер операции / точное время+банк+сумма.
  select * into v_dup
    from public.payment_submissions s
   where (
        s.receipt_key = v_key
        or (v_number is not null and s.transaction_id is not null and upper(btrim(s.transaction_id)) = v_number)
        or (v_at is not null and s.receipt_at is not null and s.receipt_at = v_at
            and s.provider_code = v_provider
            and coalesce(s.amount_declared, -1) = coalesce(v_amount, -2))
      )
     and s.status <> 'rejected'
   order by s.id asc
   limit 1;

  if v_dup.id is not null then
    if v_dup.order_id = v_order.id then
      return jsonb_build_object('ok', true,
        'status', case v_dup.status when 'approved' then 'paid' else v_dup.status end,
        'duplicate', true, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_dup.id);
    end if;
    select * into v_dup_order from public.orders where id = v_dup.order_id;
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used',
                              'used_for_order', v_dup_order.number, 'used_at', v_dup.created_at);
  end if;

  -- Совпадает ли счёт получателя из чека с реквизитами магазина.
  select * into v_store from public.stores where id = v_order.store_id;
  if length(regexp_replace(v_recip, '\D', '', 'g')) >= 9 then
    v_card := regexp_replace(coalesce(v_store.pay_card, ''), '\D', '', 'g');
    v_wallet := case
      when length(regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')) = 9
        then '992' || regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')
      else regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')
    end;
    v_rec_ok := v_recip = v_card or v_recip = v_wallet
      or right(v_recip, 9) = right(v_card, 9) or right(v_recip, 9) = right(v_wallet, 9);
  end if;

  -- 1. Сумма меньше заказа — сразу недоплата (без допуска: 1 сомони — это не «почти»).
  -- 2. Полный автозачёт: распознан текст, есть номер операции, статус успешный,
  --    получатель наш, сумма не меньше заказа.
  if v_amount > 0 and v_amount < v_expected then
    v_status := 'underpaid';
  elsif v_ocr and v_confirmed and v_number is not null and v_rec_ok and v_amount >= v_expected then
    v_status := 'approved';
  -- 3. Фото без OCR: засчитываем по уникальному отпечатку, если получатель наш,
  --    сумма сходится и чек свежий.
  elsif v_has_photo and v_rec_ok and v_amount >= v_expected
        and (v_at is null or v_at > now() - interval '48 hours') then
    v_status := 'approved';
  else
    v_status := 'pending';
  end if;

  -- Пояснения для продавца.
  if v_status = 'pending' then
    if not v_rec_ok and length(regexp_replace(v_recip, '\D', '', 'g')) >= 9 then
      v_note := 'Перевод ушёл на другой номер: ' || v_recip || '. Реквизиты магазина: ' ||
                coalesce(nullif(v_card, ''), '—') || ' / ' || coalesce(nullif(v_wallet, ''), '—');
    elsif v_number is null then
      v_note := 'Номер операции не распознан — продавец сверит чек вручную';
    elsif not v_confirmed then
      v_note := 'В чеке нет подтверждённого статуса «успешный» — продавец проверит';
    else
      v_note := 'Нужна проверка продавца';
    end if;
  end if;

  -- Чек оплачен задолго до оформления заказа (как «до открытия аккаунта» в SmartMaktab).
  if v_status = 'approved' and v_at is not null and v_at < v_order.created_at - interval '12 hours' then
    v_status := 'pending';
    v_note := 'Чек от ' || to_char(v_at, 'DD.MM.YYYY HH24:MI') || ' — оплачен раньше заказа, нужна проверка';
  end if;

  begin
    insert into public.payment_submissions
      (order_id, receipt_hash, receipt_key, receipt_number, transaction_id, receipt_at, amount_declared,
       ocr_text, ocr_payload, provider_code, recipient_account, status_confirmed, expected_amount,
       shortfall_amount, overpaid_amount, status, receipt_url, review_note)
    values
      (v_order.id, md5(v_key), v_key, v_number, v_number, v_at, v_amount,
       coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), v_provider, v_recip, v_confirmed, v_expected,
       greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0),
       v_status, coalesce(p_receipt_url, ''), coalesce(v_note, ''))
    returning id into v_sub_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used',
                              'order_id', v_order.id, 'number', v_order.number);
  end;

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

  update public.orders set payment_status = 'pending' where id = v_order.id;
  return jsonb_build_object('ok', true, 'status', 'pending', 'amount', v_amount, 'expected', v_expected,
                            'note', v_note, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text) to anon, authenticated;
