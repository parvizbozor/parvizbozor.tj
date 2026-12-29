-- 031: один чек = одна оплата, и повторная отправка не плодит записи.
--
-- Проблема: покупатель мог оплатить заказ, остаться на экране оплаты и нажать ещё раз —
-- или приложить тот же чек к другому заказу. Деньги при этом одни.
--
-- Как в SmartMaktab:
--   * у чека есть отпечаток (hash фото или текста перевода);
--   * один отпечаток применяется один раз — на второй раз понятная ошибка;
--   * у оплаченного заказа повторная отправка чека ничего не меняет (status=paid, already_paid);
--   * защита в базе, а не только в интерфейсе — обойти из браузера нельзя.

alter table public.payment_submissions add column if not exists receipt_key text;

-- Уже сохранённые чеки получают ключ по своим данным.
update public.payment_submissions
   set receipt_key = case
     when coalesce(receipt_url, '') <> '' then 'url:' || md5(receipt_url)
     when coalesce(btrim(ocr_text), '') <> '' then 'text:' || md5(lower(btrim(ocr_text)))
     else null
   end
 where receipt_key is null;

create unique index if not exists payment_submissions_receipt_key_uniq
  on public.payment_submissions (receipt_key)
  where receipt_key is not null;

drop function if exists public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text);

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
  v_prev public.payment_submissions;
  v_prev_order public.orders;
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

  -- Уже оплачен: повторный чек ничего не меняет.
  if v_order.payment_status = 'paid' then
    return jsonb_build_object('ok', true, 'status', 'paid', 'already_paid', true,
                              'order_id', v_order.id, 'number', v_order.number);
  end if;

  if coalesce(btrim(p_receipt_url), '') = '' and coalesce(btrim(p_ocr_text), '') = '' and coalesce(btrim(p_receipt_hash), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'receipt_required');
  end if;

  -- Отпечаток чека: фото (hash из браузера) → текст перевода → ссылка на файл.
  v_key := case
    when coalesce(btrim(p_receipt_hash), '') <> '' then 'photo:' || md5(lower(btrim(p_receipt_hash)))
    when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text)))
    else 'url:' || md5(coalesce(p_receipt_url, ''))
  end;

  select * into v_prev from public.payment_submissions where receipt_key = v_key limit 1;
  if v_prev.id is not null then
    if v_prev.order_id = v_order.id then
      -- Тот же чек по тому же заказу — просто отдаём результат, второй записи нет.
      return jsonb_build_object('ok', true, 'status', case v_prev.status when 'approved' then 'paid' else v_prev.status end,
                                'duplicate', true, 'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_prev.id);
    end if;
    select * into v_prev_order from public.orders where id = v_prev.order_id;
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used',
                              'used_for_order', v_prev_order.number,
                              'used_at', v_prev.created_at);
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

  begin
    insert into public.payment_submissions
      (order_id, receipt_hash, receipt_key, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account,
       status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note)
    values
      (v_order.id, md5(v_key), v_key, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), coalesce(p_provider, 'dcity'),
       coalesce(p_recipient_account, ''), coalesce(p_status_confirmed, false), v_expected,
       greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0),
       case when v_mismatch then 'pending' else v_status end,
       coalesce(p_receipt_url, ''), coalesce(v_note, ''))
    returning id into v_sub_id;
  exception when unique_violation then
    -- Одновременная отправка двух одинаковых чеков: второй не применяем.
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
                            'order_id', v_order.id, 'number', v_order.number, 'submission_id', v_sub_id);
end;
$$;

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text, text) to anon, authenticated;
