-- 029: реквизиты магазина хранятся цифрами, а чек сверяется с получателем.
--
-- Жалоба владельца: «номер, который я ставил в 💳 Реквизиты без +992 — может, из-за этого ошибка».
-- Номер сохранялся как есть («+992 20 680 06 00», «206800600», «8 20 680 06 00»),
-- а в чеке банка он выглядит как «992206800600». Теперь в базе всегда 9 цифр,
-- а покупателю показываем «+992 20 680 06 00» и копируем «992206800600».

-- 1) Нормализация при любом сохранении: и через RPC, и через прямой update.
create or replace function public.normalize_store_requisites()
returns trigger
language plpgsql
as $$
begin
  new.pay_card := regexp_replace(coalesce(new.pay_card, ''), '\D', '', 'g');
  new.pay_phone := regexp_replace(coalesce(new.pay_phone, ''), '\D', '', 'g');
  if length(new.pay_phone) > 9 and left(new.pay_phone, 3) = '992' then
    new.pay_phone := right(new.pay_phone, 9);
  end if;
  if length(new.pay_phone) > 9 then
    new.pay_phone := right(new.pay_phone, 9);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_normalize_store_requisites on public.stores;
create trigger trg_normalize_store_requisites
  before insert or update of pay_card, pay_phone on public.stores
  for each row execute function public.normalize_store_requisites();

-- Разовая чистка уже сохранённых реквизитов.
update public.stores
   set pay_card = regexp_replace(coalesce(pay_card, ''), '\D', '', 'g'),
       pay_phone = case
         when length(regexp_replace(coalesce(pay_phone, ''), '\D', '', 'g')) > 9
              and left(regexp_replace(coalesce(pay_phone, ''), '\D', '', 'g'), 3) = '992'
           then right(regexp_replace(coalesce(pay_phone, ''), '\D', '', 'g'), 9)
         else right(regexp_replace(coalesce(pay_phone, ''), '\D', '', 'g'), 9)
       end
 where coalesce(pay_card, '') <> regexp_replace(coalesce(pay_card, ''), '\D', '', 'g')
    or coalesce(pay_phone, '') <> regexp_replace(coalesce(pay_phone, ''), '\D', '', 'g');

-- 2) Чек: получатель из чека сверяется с реквизитами магазина.
--    Если деньги ушли на другой номер — не «оплачено», а «на проверке» с пояснением.
drop function if exists public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb);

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
  select * into v_order from public.orders where id = p_order_id;
  if not found then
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

  -- Сверка получателя: последние 9 цифр счёта из чека против карты и кошелька магазина.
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

  v_hash := md5(p_order_id::text || '|' || coalesce(p_receipt_url, '') || '|' || coalesce(p_ocr_text, '') || '|' || now()::text);

  insert into public.payment_submissions
    (order_id, receipt_hash, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account,
     status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note)
  values
    (p_order_id, v_hash, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), coalesce(p_provider, 'dcity'),
     coalesce(p_recipient_account, ''),
     coalesce(p_status_confirmed, false), v_expected,
     greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0),
     case when v_mismatch then 'pending' else v_status end,
     coalesce(p_receipt_url, ''), coalesce(v_note, ''))
  returning id into v_sub_id;

  if v_mismatch then
    -- Оплату не засчитываем: продавец увидит, что номер в чеке не его.
    update public.orders set payment_status = 'unpaid' where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'pending', 'recipient_mismatch', true,
                              'note', v_note, 'amount', v_amount, 'expected', v_expected, 'submission_id', v_sub_id);
  end if;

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

grant execute on function public.submit_payment_receipt_v2(integer, numeric, text, text, text, boolean, jsonb, text) to anon, authenticated;
