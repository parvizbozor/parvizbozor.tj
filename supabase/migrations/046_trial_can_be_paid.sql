-- 046: «Пробный» тариф больше не всегда бесплатный.
-- Владелец поставил цену 1 сомони — значит за него можно платить, как за любой другой тариф.
-- Если цена тарифа 0 (или is_trial и цена 0) — чек по-прежнему не принимаем (trial_free).
-- Текст в интерфейсе («бесплатно» / сумма) тоже поправлен: показываем цену из тарифа,
-- а «бесплатно» пишем только когда цена ровно 0.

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
set search_path = public
as $$
declare
  v_plan public.subscription_plans;
  v_hash text;
  v_id bigint;
  v_auto numeric;
  v_status text;
  v_url text := coalesce(btrim(p_receipt_url), '');
  v_text text := coalesce(btrim(p_receipt_text), '');
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_auto_check->>'receipt_number', ''))), '[^A-Z0-9-]', '', 'g'), '');
  v_used jsonb;
begin
  if p_store_id is null or not public.in_my_chain(p_store_id) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  if v_url = '' and v_text = '' then
    return jsonb_build_object('ok', false, 'error', 'receipt_required');
  end if;

  select * into v_plan from public.subscription_plans where code = p_plan_code;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'plan_not_found');
  end if;

  -- Бесплатный пробный (цена 0) оплачивать не нужно и нельзя; платный пробный — платим.
  if coalesce(v_plan.is_trial, false) and coalesce(v_plan.price, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'trial_free', 'amount', coalesce(v_plan.price, 0), 'days', greatest(1, coalesce(v_plan.days, 15)));
  end if;

  v_used := public.receipt_used_anywhere(v_tx, null);
  if coalesce((v_used->>'found')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'error', 'receipt_already_used',
      'used_for_order', v_used->'order_number',
      'used_kind', v_used->>'kind',
      'used_store_id', v_used->'store_id',
      'used_at', v_used->'used_at'
    );
  end if;

  v_hash := md5(v_url || '|' || md5(v_text) || '|' || p_plan_code);
  if exists (
    select 1 from public.seller_payments sp
     where sp.store_id = p_store_id
       and sp.receipt_hash = v_hash
       and sp.created_at > now() - interval '1 day'
  ) then
    return jsonb_build_object('ok', false, 'error', 'duplicate_receipt');
  end if;

  begin
    v_auto := nullif(btrim(coalesce(p_auto_check->>'amount', '')), '')::numeric;
  exception when others then
    v_auto := null;
  end;
  v_status := left(coalesce(nullif(btrim(p_auto_check->>'status'), ''), ''), 40);

  insert into public.seller_payments (
    store_id, plan_code, amount, days, receipt_url, receipt_text, note, status,
    receipt_hash, card_id, auto_check, auto_amount, auto_status, transaction_id
  ) values (
    p_store_id, v_plan.code, coalesce(v_plan.price, 0), greatest(1, coalesce(v_plan.days, 30)),
    v_url, v_text, coalesce(btrim(p_note), ''), 'pending',
    v_hash, p_card_id, coalesce(p_auto_check, '{}'::jsonb), v_auto, v_status, v_tx
  ) returning id into v_id;

  perform public.push_admin_notification(
    'payment_new',
    'Новый чек за тариф',
    (select s.name || ' · ' || coalesce(v_plan.name, v_plan.code) || ' · ' || coalesce(v_plan.price, 0) || ' с.'
       from public.stores s where s.id = p_store_id),
    jsonb_build_object('payment_id', v_id, 'store_id', p_store_id, 'plan_code', v_plan.code)
  );

  return jsonb_build_object('ok', true, 'id', v_id, 'amount', coalesce(v_plan.price, 0), 'days', greatest(1, coalesce(v_plan.days, 30)));
end;
$$;

revoke all on function public.seller_submit_payment(integer, text, text, text, text, bigint, jsonb) from public;
grant execute on function public.seller_submit_payment(integer, text, text, text, text, bigint, jsonb) to anon, authenticated, service_role;