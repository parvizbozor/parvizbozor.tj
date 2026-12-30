-- 053: чек за тариф проверяем так же, как чек за заказ.
--
-- Раньше продавец мог прислать чек на любую сумму/с чужой карты, и Парвиз видел только
-- «сумма сходится» из браузера (браузеру верить нельзя). Теперь проверки делает сервер:
--   1) сумма чека точно равна цене тарифа;
--   2) карта получателя (последние 4 цифры) — из реквизитов Парвиза (payment_cards);
--   3) тот же чек уже присылал другой магазин — не принимаем;
--   4) номер операции — «один чек = одна оплата» (как раньше);
--   5) вердикт пишется в auto_check и показывается Парвизу в очереди чеков.

create or replace function public.seller_submit_payment(
  p_store_id integer,
  p_plan_code text,
  p_receipt_url text default '',
  p_receipt_text text default '',
  p_note text default '',
  p_card_id bigint default null,
  p_auto_check jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_plan public.subscription_plans; v_hash text; v_id bigint; v_auto numeric; v_status text;
  v_url text := coalesce(btrim(p_receipt_url), ''); v_text text := coalesce(btrim(p_receipt_text), '');
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_auto_check->>'receipt_number', ''))), '[^A-Z0-9-]', '', 'g'), '');
  v_used jsonb;
  v_check jsonb := coalesce(p_auto_check, '{}'::jsonb);
  v_last4 text; v_card_ok boolean := false; v_amount_ok boolean := true; v_verdict text; v_price numeric;
begin
  if p_store_id is null or not public.in_my_chain(p_store_id) then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if v_url = '' and v_text = '' then return jsonb_build_object('ok', false, 'error', 'receipt_required'); end if;
  select * into v_plan from public.subscription_plans where code = p_plan_code;
  if not found then return jsonb_build_object('ok', false, 'error', 'plan_not_found'); end if;
  if coalesce(v_plan.is_trial, false) and coalesce(v_plan.price, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'trial_free', 'amount', coalesce(v_plan.price, 0), 'days', greatest(1, coalesce(v_plan.days, 15)));
  end if;
  v_price := coalesce(v_plan.price, 0);

  v_used := public.receipt_used_anywhere(v_tx, null);
  if coalesce((v_used->>'found')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'used_for_order', v_used->'order_number',
      'used_kind', v_used->>'kind', 'used_store_id', v_used->'store_id', 'used_at', v_used->>'used_at');
  end if;

  v_hash := md5(v_url || '|' || md5(v_text) || '|' || p_plan_code);

  if exists (select 1 from public.seller_payments sp where sp.receipt_hash = v_hash and sp.store_id <> p_store_id and sp.status <> 'rejected') then
    return jsonb_build_object('ok', false, 'error', 'receipt_already_used', 'used_kind', 'plan');
  end if;
  if exists (select 1 from public.seller_payments sp where sp.store_id = p_store_id and sp.receipt_hash = v_hash and sp.created_at > now() - interval '1 day') then
    return jsonb_build_object('ok', false, 'error', 'duplicate_receipt');
  end if;

  begin v_auto := nullif(btrim(coalesce(p_auto_check->>'amount', '')), '')::numeric; exception when others then v_auto := null; end;
  v_amount_ok := v_auto is not null and abs(v_auto - v_price) <= 0.01;
  v_last4 := right(regexp_replace(coalesce(v_check->>'card_last4', ''), '\D', '', 'g'), 4);
  if length(v_last4) = 4 then
    v_card_ok := exists (
      select 1 from public.payment_cards c
       where c.active
         and (right(regexp_replace(coalesce(c.card_number, ''), '\D', '', 'g'), 4) = v_last4
              or right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 4) = v_last4)
    );
  end if;
  v_status := left(coalesce(nullif(btrim(p_auto_check->>'status'), ''), ''), 40);
  v_verdict := case
    when v_auto is null then 'Сумма в чеке не распознана — проверьте вручную'
    when not v_amount_ok then 'Сумма чека ' || v_auto::text || ' с. не равна тарифу ' || v_price::text || ' с.'
    when length(v_last4) = 4 and not v_card_ok then 'Карта получателя **** ' || v_last4 || ' не из реквизитов Парвиза'
    when length(v_last4) = 4 and v_card_ok then 'Сумма и карта получателя совпали — ждём подтверждения Парвиза'
    else 'Сумма сходится — ждём подтверждения Парвиза' end;

  v_check := v_check || jsonb_build_object('amount_ok', v_amount_ok, 'card_ok', v_card_ok, 'verdict', v_verdict);

  insert into public.seller_payments (store_id, plan_code, amount, days, receipt_url, receipt_text, note, status, receipt_hash, card_id, auto_check, auto_amount, auto_status, transaction_id)
  values (p_store_id, v_plan.code, v_price, greatest(1, coalesce(v_plan.days, 30)), v_url, v_text, coalesce(btrim(p_note), ''), 'pending', v_hash, p_card_id, v_check, v_auto, v_status, v_tx)
  returning id into v_id;

  perform public.push_admin_notification('payment_new', 'Новый чек за тариф',
    (select s.name || ' · ' || coalesce(v_plan.name, v_plan.code) || ' · ' || v_price || ' с.' from public.stores s where s.id = p_store_id),
    jsonb_build_object('payment_id', v_id, 'store_id', p_store_id, 'plan_code', v_plan.code));

  return jsonb_build_object('ok', true, 'id', v_id, 'amount', v_price, 'days', greatest(1, coalesce(v_plan.days, 30)), 'verdict', v_verdict);
end;
$$;