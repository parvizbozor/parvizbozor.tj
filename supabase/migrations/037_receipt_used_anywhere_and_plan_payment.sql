-- 037: «этот чек уже использован» говорят даже когда заказ не найден,
-- и тариф продавца проверяется тем же номером операции (как в SmartMaktab).
--
-- Причина: покупатель повторно отправлял чек, а заказ к этому моменту ещё не был
-- создан в базе → он видел «Заказ №1003 не найден», хотя должен был видеть
-- «этот чек уже использован для заказа №1001». Теперь чек ищется по всей базе.

alter table public.seller_payments add column if not exists transaction_id text;

create unique index if not exists seller_payments_tx_uidx
  on public.seller_payments (transaction_id)
  where transaction_id is not null and btrim(transaction_id) <> '';

/**
 * Где уже применяли этот чек: по номеру операции или по отпечатку.
 * Возвращает null, если чек новый.
 */
create or replace function public.receipt_used_anywhere(p_tx text, p_hash text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9-]', '', 'g'), '');
  v_row record;
begin
  if v_tx is not null then
    select s.order_id, o.number, regexp_replace(coalesce(o.phone, ''), '\D', '', 'g') as phone,
           s.created_at, s.status
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
     where s.transaction_id is not null
       and upper(btrim(s.transaction_id)) = v_tx
       and s.status <> 'rejected'
     order by s.id asc
     limit 1;

    if v_row.order_id is not null then
      return jsonb_build_object(
        'found', true,
        'kind', 'order',
        'order_number', v_row.number,
        'order_phone', v_row.phone,
        'used_at', v_row.created_at,
        'status', v_row.status
      );
    end if;

    select sp.store_id, sp.created_at, sp.status
      into v_row
      from public.seller_payments sp
     where sp.transaction_id is not null
       and upper(btrim(sp.transaction_id)) = v_tx
     order by sp.id asc
     limit 1;

    if v_row.store_id is not null then
      return jsonb_build_object(
        'found', true,
        'kind', 'plan',
        'store_id', v_row.store_id,
        'used_at', v_row.created_at,
        'status', v_row.status
      );
    end if;
  end if;

  return jsonb_build_object('found', false);
end;
$$;

grant execute on function public.receipt_used_anywhere(text, text) to anon, authenticated, service_role;

/**
 * Тариф продавца: цена берётся из базы (сколько владелец поставил — столько и спишется),
 * а чек проверяется на повтор по номеру операции — один чек нельзя применить дважды.
 */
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

  -- Тот же чек уже применяли (заказ покупателя или тариф другого магазина)?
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

grant execute on function public.seller_submit_payment(integer, text, text, text, text, bigint, jsonb) to anon, authenticated, service_role;
