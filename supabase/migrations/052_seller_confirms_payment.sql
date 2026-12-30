-- 052: оплату подтверждает только продавец — чек сам никогда не становится «оплачено».
--
-- Что случилось: раньше сервер сам ставил заказу «оплачен», если чек сходился
-- по сумме и получателю. Поддельный (перерисованный/ИИ) скриншот проходил бы сразу.
-- Теперь решение всегда за продавцом: он видит цифры из чека (без фото) и жмёт
-- «деньги пришли» или «денег нет».
--
-- Что меняем:
--   1) _submit_payment_receipt_v2_core больше не ставит 'approved' сам:
--      любой чек встаёт 'pending' (или 'underpaid', если сумма меньше заказа);
--   2) seller_confirm_receipt(p_order_id) — продавец подтверждает зачисление:
--      чек → approved, заказ → оплачен;
--   3) get_order_receipt отдаёт банк, отправителя, комиссию, итог и вердикт;
--   4) при новом чеке продавцу (и его филиалам) пишется уведомление.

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
  v_dup public.payment_submissions; v_dup_order public.orders; v_confirmed boolean := false;
  v_store public.stores; v_card text; v_wallet text; v_note text := '';
  v_pending public.payment_submissions;
  v_bank text; v_bank_want text; v_bank_ok boolean := true; v_rec_ok boolean := false;
  v_sender text; v_fee numeric; v_total numeric; v_arith_ok boolean := true;
  v_num_ok boolean := true; v_in_window boolean := true; v_verdict text;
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
  if v_at is not null and (v_at > now() + interval '15 minutes' or v_at < now() - interval '180 days') then v_at := null; end;
  v_recip := regexp_replace(coalesce(p_recipient_account, ''), '\D', '', 'g');
  if length(v_recip) = 9 then v_recip := '992' || v_recip; end;
  v_expected := coalesce(v_order.total, 0);
  v_amount := coalesce(nullif(p_amount, 0), v_expected);
  v_bank := lower(coalesce(nullif(btrim(p_payload->>'bank'), ''), v_provider));
  v_sender := coalesce(nullif(btrim(p_payload->>'sender'), ''), '');
  begin v_fee := nullif(p_payload->>'fee', '')::numeric; exception when others then v_fee := null; end;
  begin v_total := nullif(p_payload->>'total', '')::numeric; exception when others then v_total := null; end;

  -- Ключ чека: номер операции → время+сумма+получатель → отпечаток фото → текст → ссылка.
  v_key := case when v_number is not null then 'op:' || v_number when v_at is not null then 'time:' || to_char(v_at, 'YYYYMMDDHH24MI') || ':' || replace(v_amount::text, '.', '_') || ':' || right(v_recip, 9) when v_has_photo then 'photo:' || md5(lower(btrim(p_receipt_hash))) when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text))) else 'url:' || md5(coalesce(p_receipt_url, '')) end;

  select * into v_dup from public.payment_submissions s
   where (s.receipt_key = v_key
          or (v_number is not null and s.transaction_id is not null and upper(btrim(s.transaction_id)) = v_number)
          or (v_at is not null and s.receipt_at is not null and s.receipt_at = v_at and s.provider_code = v_provider and coalesce(s.amount_declared, -1) = coalesce(v_amount, -2)))
     and s.status <> 'rejected'
   order by s.id asc limit 1;
  if v_dup.id is not null then
    if v_dup.order_id = v_order.id then
      return jsonb_build_object('ok', true, 'status', v_dup.status, 'duplicate', true, 'order_id', v_order.id,
        'number', v_order.number, 'submission_id', v_dup.id, 'note', 'Этот чек уже отправлен по этому заказу — ждём продавца.');
    end if;
    select * into v_dup_order from public.orders where id = v_dup.order_id;
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'used_for_order', v_dup_order.number, 'used_at', v_dup.created_at);
  end if;

  -- Один чек на заказ: пока ждём продавца, второй не принимаем.
  select * into v_pending from public.payment_submissions s
   where s.order_id = v_order.id and s.status in ('pending', 'underpaid')
   order by s.id desc limit 1;
  if v_pending.id is not null then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_sent', 'submission_id', v_pending.id,
      'note', 'Чек уже отправлен — ждём ответа продавца. Если нужен другой чек, продавец сначала отклонит этот.');
  end if;

  select * into v_store from public.stores where id = v_order.store_id;
  v_card := regexp_replace(coalesce(v_store.pay_card, ''), '\D', '', 'g');
  v_wallet := case when length(regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')) = 9
                   then '992' || regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g')
                   else regexp_replace(coalesce(v_store.pay_phone, ''), '\D', '', 'g') end;

  -- 1) Получатель — реквизиты магазина.
  if length(regexp_replace(v_recip, '\D', '', 'g')) >= 9 then
    v_rec_ok := v_recip = v_card or v_recip = v_wallet or right(v_recip, 9) = right(v_card, 9) or right(v_recip, 9) = right(v_wallet, 9);
  end if;

  -- 2) Банк чека — банк магазина (если магазин его указал).
  v_bank_want := case
    when coalesce(v_store.pay_bank, '') ~* 'душанбе|city' then 'dcity'
    when coalesce(v_store.pay_bank, '') ~* 'амонат' then 'amonat'
    when coalesce(v_store.pay_bank, '') ~* 'алиф|alif' then 'alif'
    when coalesce(v_store.pay_bank, '') ~* 'эсхата|eskhata' then 'eskhata'
    else '' end;
  v_bank_ok := v_bank_want = '' or v_bank = v_bank_want;

  -- 3) Номер операции: у Амоната 9 цифр, у DC City 10.
  if v_number is null then v_num_ok := false;
  elsif v_bank = 'amonat' and v_number !~ '^[0-9]{9}$' then v_num_ok := false;
  elsif v_bank = 'dcity' and v_number !~ '^[0-9]{10}$' then v_num_ok := false;
  end if;

  -- 4) Арифметика чека: сумма + комиссия = итого.
  if v_total is not null and v_amount is not null and v_fee is not null then
    v_arith_ok := abs(coalesce(v_total, 0) - (v_amount + v_fee)) <= 0.01;
  end if;

  -- 5) Перевод в окне заказа: не раньше чем за час до заказа и не позже «сейчас + 15 минут».
  if v_at is not null then
    if v_at < v_order.created_at - interval '60 minutes' or v_at > now() + interval '15 minutes' then v_in_window := false; end if;
  end if;

  v_verdict := case
    when not v_rec_ok then 'Перевод ушёл не на реквизиты магазина (получатель ' || coalesce(nullif(v_recip, ''), '—') || ')'
    when not v_bank_ok then 'Банк чека (' || coalesce(v_bank, '?') || ') не совпадает с банком магазина (' || coalesce(v_bank_want, '?') || ')'
    when not v_num_ok then 'Номер операции не распознан или не подходит формату банка'
    when not v_arith_ok then 'Сумма + комиссия не сходится с итогом'
    when not v_in_window then 'Перевод вне окна заказа (раньше заказа или позже 15 минут)'
    when v_amount < v_expected then 'Сумма меньше заказа: на чеке ' || v_amount::text || ' с., нужно ' || v_expected::text || ' с.'
    when not v_confirmed then 'В чеке нет подтверждённого статуса «успешный»'
    else 'Чек сходится по всем полям — ждём подтверждения продавца' end;

  -- 052: решение всегда за продавцом — авто-оплаты нет.
  v_status := case when v_amount > 0 and v_amount < v_expected then 'underpaid' else 'pending' end;
  v_note := v_verdict;

  begin
    insert into public.payment_submissions (order_id, receipt_hash, receipt_key, receipt_number, transaction_id, receipt_at, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account, status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note)
    values (v_order.id, md5(v_key), v_key, v_number, v_number, v_at, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), v_provider, v_recip, v_confirmed, v_expected, greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0), v_status, coalesce(p_receipt_url, ''), coalesce(v_note, '')) returning id into v_sub_id;
  exception when unique_violation then return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'order_id', v_order.id, 'number', v_order.number); end;

  -- Уведомление продавцу (и филиалам): пришёл чек, нужно подтвердить деньги.
  with recursive chain as (
    select v_order.store_id as id
    union
    select s.id from public.stores s join chain c on s.parent_id = c.id
  )
  insert into public.notifications (user_id, store_id, kind, title, body, payload)
  select p.user_id, p.store_id, 'receipt',
         '🧾 Покупатель прислал чек по заказу №' || v_order.number,
         'Чек: ' || coalesce(v_bank, v_provider) || ', ' || v_amount::text || ' с. · ' || coalesce(v_verdict, ''),
         jsonb_build_object('order_id', v_order.id, 'order_number', v_order.number, 'amount', v_amount, 'bank', v_bank,
                            'sender', v_sender, 'operation', v_number, 'verdict', v_verdict, 'at', v_at, 'submission_id', v_sub_id)
    from public.profiles p
   where p.role = 'seller' and p.store_id in (select id from chain);

  update public.orders set payment_status = v_status where id = v_order.id;
  return jsonb_build_object('ok', true, 'status', v_status, 'amount', v_amount, 'expected', v_expected, 'note', v_note,
    'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

-- 052: продавец подтверждает, что деньги реально пришли на счёт.
create or replace function public.seller_confirm_receipt(p_order_id integer, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders; v_sub public.payment_submissions; v_note text;
begin
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'order_not_found'); end if;
  if not (public.is_super_admin() or public.in_my_chain(v_order.store_id)) then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if v_order.payment_status = 'paid' then
    return jsonb_build_object('ok', true, 'status', 'paid', 'already_paid', true, 'order_id', v_order.id, 'number', v_order.number);
  end if;
  select * into v_sub from public.payment_submissions s
   where s.order_id = v_order.id and s.status in ('pending', 'underpaid')
   order by s.id desc limit 1;
  if v_sub.id is null then return jsonb_build_object('ok', false, 'error', 'no_receipt'); end if;
  v_note := coalesce(nullif(btrim(p_note), ''), 'Деньги пришли — подтвердил продавец');
  update public.payment_submissions
     set status = 'approved', review_note = v_note, reviewed_at = now(), reviewed_by = auth.uid()
   where id = v_sub.id;
  update public.orders
     set payment_status = 'paid',
         payment_method = case when payment_method = 'cash' then payment_method else 'online_pending' end
   where id = v_order.id;
  return jsonb_build_object('ok', true, 'status', 'paid', 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub.id);
end;
$$;

-- 052: get_order_receipt отдаёт банк, отправителя, комиссию, итог и вердикт — продавцу.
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
    'bank', coalesce(v_sub.ocr_payload->>'bank', v_sub.provider_code),
    'bank_label', v_sub.ocr_payload->>'bank_label',
    'sender', v_sub.ocr_payload->>'sender',
    'fee', v_sub.ocr_payload->>'fee',
    'total', v_sub.ocr_payload->>'total',
    'ocr_text', left(coalesce(v_sub.ocr_text, ''), 2000),
    'ocr_missing', coalesce(v_sub.receipt_number, '') = '',
    'used_for_order', v_used_num, 'used_for_at', v_used_at
  ) into v_out;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;

revoke all on function public.get_order_receipt(integer) from public;
grant execute on function public.get_order_receipt(integer) to authenticated, service_role;
revoke all on function public.seller_confirm_receipt(integer, text) from public;
grant execute on function public.seller_confirm_receipt(integer, text) to authenticated, service_role;