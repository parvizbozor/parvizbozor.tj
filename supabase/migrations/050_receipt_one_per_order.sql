-- 050: один чек на заказ, пока продавец не решил; продавец видит, если чек уже использован.
--
-- Что случилось (30.12.2026): покупатель прислал фото чека, которым уже был оплачен
-- заказ №1001. Распознавание не сработало (в базе пустой ocr_text), поэтому проверка
-- «один чек = одна оплата» его не узнала: чек лёг «на проверку», а продавцу показалось
-- «Номер операции не распознан — продавец сверит чек вручную». Такой же чек можно
-- было прислать ещё раз — и ещё, и ещё (спам).
--
-- Что меняем:
--   1) Пока по заказу есть чек на проверке (pending), второй чек не принимаем:
--      «Чек уже отправлен на проверку продавцу» — один заказ = один чек в работе.
--   2) get_order_receipt отдаёт ещё used_for_order / used_for_at — продавец сразу видит,
--      если этот чек уже использован для оплаты другого заказа.

create or replace function public._submit_payment_receipt_v2_core(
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
  v_order public.orders; v_expected numeric; v_amount numeric; v_status text; v_sub_id bigint; v_key text;
  v_number text; v_at timestamptz; v_provider text; v_recip text; v_has_photo boolean; v_ocr boolean;
  v_dup public.payment_submissions; v_dup_order public.orders; v_rec_ok boolean := false; v_confirmed boolean := false;
  v_store public.stores; v_card text; v_wallet text; v_note text := '';
  v_pending public.payment_submissions;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'order_not_found'); end if;
  if v_order.payment_status = 'paid' then return jsonb_build_object('ok', true, 'status', 'paid', 'already_paid', true, 'order_id', v_order.id, 'number', v_order.number); end if;
  if coalesce(btrim(p_receipt_url), '') = '' and coalesce(btrim(p_ocr_text), '') = '' and coalesce(btrim(p_receipt_hash), '') = '' then return jsonb_build_object('ok', false, 'error', 'receipt_required'); end if;
  v_provider := lower(coalesce(nullif(btrim(p_provider), ''), 'dcity'));
  v_has_photo := coalesce(btrim(p_receipt_hash), '') <> '';
  v_ocr := coalesce((p_payload->>'source'), '') = 'ocr_space';
  v_confirmed := coalesce(p_status_confirmed, false);
  v_number := nullif(regexp_replace(upper(btrim(coalesce(p_payload->>'receipt_number', ''))), '[^A-Z0-9-]', '', 'g'), '');
  begin v_at := nullif(btrim(coalesce(p_payload->>'receipt_at', '')), '')::timestamptz; exception when others then v_at := null; end;
  if v_at is not null and (v_at > now() + interval '15 minutes' or v_at < now() - interval '180 days') then v_at := null; end if;
  v_recip := regexp_replace(coalesce(p_recipient_account, ''), '\D', '', 'g');
  if length(v_recip) = 9 then v_recip := '992' || v_recip; end if;
  v_expected := coalesce(v_order.total, 0);
  v_amount := coalesce(nullif(p_amount, 0), v_expected);
  v_key := case when v_number is not null then 'op:' || v_number when v_at is not null then 'time:' || to_char(v_at, 'YYYYMMDDHH24MI') || ':' || replace(v_amount::text, '.', '_') || ':' || right(v_recip, 9) when v_has_photo then 'photo:' || md5(lower(btrim(p_receipt_hash))) when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text))) else 'url:' || md5(coalesce(p_receipt_url, '')) end;
  select * into v_dup from public.payment_submissions s where (s.receipt_key = v_key or (v_number is not null and s.transaction_id is not null and upper(btrim(s.transaction_id)) = v_number) or (v_at is not null and s.receipt_at is not null and s.receipt_at = v_at and s.provider_code = v_provider and coalesce(s.amount_declared, -1) = coalesce(v_amount, -2))) and s.status <> 'rejected' order by s.id asc limit 1;
  if v_dup.id is not null then
    if v_dup.order_id = v_order.id then return jsonb_build_object('ok', true, 'status', case v_dup.status when 'approved' then 'paid' else v_dup.status end, 'duplicate', true, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_dup.id); end if;
    select * into v_dup_order from public.orders where id = v_dup.order_id;
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'used_for_order', v_dup_order.number, 'used_at', v_dup.created_at);
  end if;
  -- 050: пока по заказу ждёт ответа уже отправленный чек — второй не принимаем.
  --      Иначе тот же чек можно присылать бесконечно, и продавец тонет в одинаковых фото.
  select * into v_pending from public.payment_submissions s
   where s.order_id = v_order.id and s.status = 'pending'
   order by s.id desc limit 1;
  if v_pending.id is not null then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_sent', 'submission_id', v_pending.id,
      'note', 'Чек уже отправлен на проверку продавцу. Если нужен другой чек — дождитесь ответа продавца.');
  end if;
  select * into v_store from public.stores where id = v_order.store_id;
  if length(regexp_replace(v_recip, '\D', '', 'g')) >= 9 then
    v_card := regexp_replace(coalesce(v_store.pay_card, ''), '\D', '', 'g');
    v_wallet := case when length(regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')) = 9 then '992' || regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g') else regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g') end;
    v_rec_ok := v_recip = v_card or v_recip = v_wallet or right(v_recip, 9) = right(v_card, 9) or right(v_recip, 9) = right(v_wallet, 9);
  end if;
  if v_amount > 0 and v_amount < v_expected then v_status := 'underpaid';
  elsif v_ocr and v_confirmed and v_number is not null and v_rec_ok and v_amount >= v_expected then v_status := 'approved';
  elsif v_has_photo and v_rec_ok and v_amount >= v_expected and (v_at is null or v_at > now() - interval '48 hours') then v_status := 'approved';
  else v_status := 'pending'; end if;
  if v_status = 'pending' then
    if not v_rec_ok and length(regexp_replace(v_recip, '\D', '', 'g')) >= 9 then v_note := 'Перевод ушёл на другой номер: ' || v_recip || '. Реквизиты магазина: ' || coalesce(nullif(v_card, ''), '—') || ' / ' || coalesce(nullif(v_wallet, ''), '—');
    elsif v_number is null then v_note := 'Номер операции не распознан — продавец сверит чек вручную';
    elsif not v_confirmed then v_note := 'В чеке нет подтверждённого статуса «успешный» — продавец проверит';
    else v_note := 'Нужна проверка продавца'; end if;
  end if;
  if v_status = 'approved' and v_at is not null and v_at < v_order.created_at - interval '12 hours' then v_status := 'pending'; v_note := 'Чек от ' || to_char(v_at, 'DD.MM.YYYY HH24:MI') || ' — оплачен раньше заказа, нужна проверка'; end if;
  begin
    insert into public.payment_submissions (order_id, receipt_hash, receipt_key, receipt_number, transaction_id, receipt_at, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account, status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note) values (v_order.id, md5(v_key), v_key, v_number, v_number, v_at, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), v_provider, v_recip, v_confirmed, v_expected, greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0), v_status, coalesce(p_receipt_url, ''), coalesce(v_note, '')) returning id into v_sub_id;
  exception when unique_violation then return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'order_id', v_order.id, 'number', v_order.number); end;
  if v_status = 'approved' then
    update public.orders set payment_status = 'paid', payment_method = case when payment_method = 'cash' then payment_method else 'online_pending' end where id = v_order.id;
    return jsonb_build_object('ok', true, 'status', 'paid', 'amount', v_amount, 'expected', v_expected, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
  elsif v_status = 'underpaid' then
    update public.orders set payment_status = 'underpaid' where id = v_order.id;
    return jsonb_build_object('ok', true, 'status', 'underpaid', 'paid', v_amount, 'remaining', greatest(v_expected - v_amount, 0), 'expected', v_expected, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
  end if;
  update public.orders set payment_status = 'pending' where id = v_order.id;
  return jsonb_build_object('ok', true, 'status', 'pending', 'amount', v_amount, 'expected', v_expected, 'note', v_note, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

-- 050: продавец сразу видит, если этот же чек уже использован для другого заказа.
create or replace function public.get_order_receipt(p_order_id integer)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders; v_out jsonb; v_sub public.payment_submissions;
  v_used_num integer; v_used_at timestamptz;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return '{}'::jsonb; end if;
  if not (public.is_super_admin() or public.in_my_chain(v_order.store_id)) then return '{}'::jsonb; end if;
  select * into v_sub from public.payment_submissions s where s.order_id = v_order.id order by s.id desc limit 1;
  if v_sub.id is null then return '{}'::jsonb; end if;
  -- Этот же чек уже применяли в другом заказе? (тот же ключ, номер операции или отпечаток)
  select o.number, s2.created_at into v_used_num, v_used_at
    from public.payment_submissions s2
    join public.orders o on o.id = s2.order_id
   where s2.id <> v_sub.id
     and s2.status <> 'rejected'
     and (s2.receipt_key = v_sub.receipt_key
          or (v_sub.receipt_number is not null and s2.transaction_id is not null
              and upper(btrim(s2.transaction_id)) = upper(btrim(v_sub.receipt_number)))
          or (v_sub.receipt_hash is not null and s2.receipt_hash = v_sub.receipt_hash))
   order by s2.id asc
   limit 1;
  select jsonb_build_object(
    'id', v_sub.id, 'amount', v_sub.amount_declared, 'status', v_sub.status,
    'receipt_url', v_sub.receipt_url, 'provider', v_sub.provider_code,
    'created_at', v_sub.created_at, 'status_confirmed', v_sub.status_confirmed,
    'note', v_sub.review_note, 'recipient', v_sub.recipient_account,
    'receipt_number', v_sub.receipt_number, 'receipt_at', v_sub.receipt_at,
    'ocr_text', left(coalesce(v_sub.ocr_text, ''), 2000),
    'ocr_missing', coalesce(v_sub.receipt_number, '') = '',
    'used_for_order', v_used_num, 'used_for_at', v_used_at
  ) into v_out;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;

revoke all on function public.get_order_receipt(integer) from public;
grant execute on function public.get_order_receipt(integer) to authenticated, service_role;