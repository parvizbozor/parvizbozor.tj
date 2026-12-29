-- 038: «Пробный» тариф — бесплатно (срок из тарифа), платить за него нельзя.
-- 1) При регистрации продавец получает trial на срок из subscription_plans.days
--    (15 дней), без записи в seller_payments и без списаний.
-- 2) seller_submit_payment не принимает чек за is_trial-тариф (error 'trial_free').

create or replace function public.seller_ensure_store(
  p_name text default '',
  p_city text default null,
  p_plan_code text default 'trial'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile uuid;
  v_role text;
  v_full text;
  v_phone text;
  v_store_id int;
  v_name text := btrim(coalesce(p_name, ''));
  v_city text := coalesce(nullif(btrim(coalesce(p_city, '')), ''), 'Душанбе');
  v_plan text := lower(btrim(coalesce(p_plan_code, 'trial')));
  v_days int;
  v_until date;
  v_plan_now text;
  v_access_now text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select p.id, p.role, p.full_name, p.phone, p.store_id
    into v_profile, v_role, v_full, v_phone, v_store_id
    from public.profiles p
   where p.user_id = v_uid
   limit 1;

  if v_profile is null then
    raise exception 'profile_not_found';
  end if;

  select coalesce(days, 30) into v_days from public.subscription_plans where code = v_plan;
  if v_days is null then
    v_plan := 'trial';
    select coalesce(days, 15) into v_days from public.subscription_plans where code = 'trial';
    v_days := coalesce(v_days, 15);
  end if;

  if v_store_id is not null then
    select plan_code, access_status into v_plan_now, v_access_now
      from public.stores where id = v_store_id;
  end if;

  if v_store_id is not null and v_plan_now is not null then
    if v_access_now = 'trial' and v_plan_now is distinct from v_plan then
      update public.stores
         set plan_code = v_plan,
             paid_until = case
               when v_plan = 'trial' then coalesce(paid_until, current_date + v_days)
               else greatest(coalesce(paid_until, current_date), current_date) + 3
             end,
             updated_at = now()
       where id = v_store_id;
    end if;
    return jsonb_build_object(
      'ok', true, 'created', false, 'store_id', v_store_id,
      'plan_code', v_plan, 'access_status', v_access_now,
      'paid_until', (select paid_until from public.stores where id = v_store_id)
    );
  end if;

  if v_name = '' then
    raise exception 'store_name_required';
  end if;
  if length(v_name) < 2 then
    raise exception 'store_name_too_short';
  end if;

  v_until := current_date + case when v_plan = 'trial' then v_days else 3 end;

  insert into public.stores
    (name, type, main_category, city, address, phone, owner, emoji, color,
     access_status, plan_code, owner_user_id, joined, paid_until)
  values
    (v_name, 'shop', '', v_city, '', coalesce(v_phone, ''), coalesce(v_full, ''),
     '🏪', '#2563eb', 'trial', v_plan, v_uid, to_char(now(), 'DD.MM.YYYY'), v_until)
  returning id into v_store_id;

  update public.profiles
     set store_id = v_store_id,
         role = case when role in ('seller') then role else 'seller' end,
         updated_at = now()
   where id = v_profile;

  return jsonb_build_object(
    'ok', true, 'created', true, 'store_id', v_store_id,
    'plan_code', v_plan, 'access_status', 'trial', 'paid_until', v_until
  );
end;
$$;

grant execute on function public.seller_ensure_store(text, text, text) to anon, authenticated, service_role;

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

  -- «Пробный» выдаётся бесплатно при регистрации: чек за него не принимаем,
  -- чтобы с продавца не списались 1 сомони.
  if coalesce(v_plan.is_trial, false) then
    return jsonb_build_object('ok', false, 'error', 'trial_free', 'amount', coalesce(v_plan.price, 0), 'days', greatest(1, coalesce(v_plan.days, 15)));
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
