-- 048: чеки и заказы видны только своим
--
-- Что закрываем (проверено на живой базе 30.12.2026):
--   • order_receipt_photos(id, days) была доступна гостям (anon) и возвращала
--     ссылки на фото чеков ВСЕХ заказов магазина — любой, кто знал номер
--     заказа, мог открыть чужие чеки. Теперь функция отвечает только
--     служебному ключу (её вызывает verify-payment-receipt).
--   • get_buyer_orders(email) и get_order_payments(order_id) сравнивали почту
--     вызывающего с buyer_email заказа. У гостевых заказов buyer_email = '',
--     а у гостя (anon) почта в токене тоже пустая → «пусто = пусто» — и любой
--     гость читал чужие гостевые заказы и их чеки. Теперь пустая почта ничего
--     не даёт: сравнивать можно только с реальной почтой.
--   • order_phone_by_number(number) отдавал телефон любого заказа — только
--     служебному ключу.
--   • receipt_used_anywhere отдавал сумму, дату и магазин чужого заказа —
--     теперь без этих полей для всех, кроме Парвиза, служебного ключа и
--     продавца этого магазина.
--   • Убираем право anon у функций, которые нужны только вошедшим
--     (admin_*, seller_*, запись товаров/склада, чтение своей сети).
--   • Удаление фото чеков — только Парвиз или продавец этого магазина.

-- 1) order_receipt_photos: только служебный ключ ------------------------------
create or replace function public.order_receipt_photos(p_order_id integer, p_days integer default 60)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_out jsonb;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    return '[]'::jsonb;
  end if;
  v_order := public.order_by_id_or_number(p_order_id);
  if v_order.id is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(t.obj), '[]'::jsonb) into v_out
    from (
      select jsonb_build_object('url', s.receipt_url, 'number', o.number, 'status', s.status) as obj
        from public.payment_submissions s
        join public.orders o on o.id = s.order_id
       where o.store_id = v_order.store_id
         and s.order_id <> v_order.id
         and coalesce(s.receipt_url, '') <> ''
         and s.status <> 'rejected'
         and s.created_at > now() - (p_days || ' days')::interval
       order by s.id desc
       limit 40
    ) t;
  return coalesce(v_out, '[]'::jsonb);
end;
$function$;

revoke all on function public.order_receipt_photos(integer, integer) from public;
revoke execute on function public.order_receipt_photos(integer, integer) from anon, authenticated;
-- служебный ключ (Edge Function) продолжает пользоваться функцией
grant execute on function public.order_receipt_photos(integer, integer) to service_role;

-- 2) get_buyer_orders: пустая почта больше не совпадает с гостевыми -----------
create or replace function public.get_buyer_orders(p_email text)
returns setof orders
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.is_super_admin() and (v_me = '' or v_email <> v_me) then return; end if;
  return query select * from public.orders where lower(coalesce(buyer_email, '')) = v_email order by id desc;
end;
$function$;

revoke execute on function public.get_buyer_orders(text) from anon;

-- 3) get_order_payments: то же правило для чеков по заказу -------------------
create or replace function public.get_order_payments(p_order_id integer)
returns setof payment_submissions
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then return; end if;
  if not public.is_super_admin()
     and not public.can_manage_store(v_order.store_id)
     and (v_me = '' or lower(coalesce(v_order.buyer_email, '')) <> v_me) then
    return;
  end if;
  return query select * from public.payment_submissions where order_id = p_order_id order by id desc;
end;
$function$;

revoke execute on function public.get_order_payments(integer) from anon;

-- 4) order_phone_by_number: только служебный ключ ---------------------------
revoke execute on function public.order_phone_by_number(integer) from public;

-- 5) receipt_used_anywhere: без суммы, даты и магазина для чужих ------------
create or replace function public.receipt_used_anywhere(p_tx text, p_hash text default null::text, p_ocr_text text default null::text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_res jsonb;
  v_priv boolean;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check('receipt:' || coalesce(nullif(btrim(coalesce(p_tx, '')), ''), md5(coalesce(p_hash, '') || coalesce(p_ocr_text, '') || 'x')), 3, 60) then
      return jsonb_build_object('found', false, 'error', 'too_many_attempts');
    end if;
  end if;
  v_res := public._receipt_used_anywhere_core(p_tx, p_hash, p_ocr_text);
  v_priv := public.is_super_admin()
    or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    or (coalesce((v_res ->> 'store_id')::int, 0) > 0 and public.in_my_chain((v_res ->> 'store_id')::int));
  if not v_priv then
    v_res := v_res - 'order_total' - 'order_date' - 'store_name';
  end if;
  return v_res;
end;
$function$;

-- 6) Лишние права anon у функций, которые нужны только вошедшим -----------
revoke execute on function public.admin_delete_buyer(uuid) from anon;
revoke execute on function public.admin_delete_store(integer) from anon;
revoke execute on function public.admin_update_store(integer, text, text, text, text, text, text, text, text, numeric, text, text, text, numeric, numeric) from anon;
revoke execute on function public.delete_files_by_urls(text[]) from anon;
revoke execute on function public.get_my_chain() from public;
grant execute on function public.get_my_chain() to authenticated, service_role;
revoke execute on function public.get_my_profile() from anon;
revoke execute on function public.get_my_stores() from anon;
revoke execute on function public.get_seller_access(integer) from anon;
revoke execute on function public.get_chain_stock() from public;
grant execute on function public.get_chain_stock() to authenticated, service_role;
revoke execute on function public.get_chain_orders(integer) from anon;
revoke execute on function public.whoami() from public;
grant execute on function public.whoami() to authenticated, service_role;
revoke execute on function public.seller_ensure_store(text, text, text) from anon;
revoke execute on function public.seller_save_payment_details(integer, text, text, text, text, text) from anon;
revoke execute on function public.seller_save_payment_methods(integer, boolean, boolean) from anon;
revoke execute on function public.seller_set_delivery_price(integer, numeric) from anon;
revoke execute on function public.seller_set_store_flags(integer, boolean, boolean) from anon;
revoke execute on function public.seller_submit_payment(integer, text, text, text, text, bigint, jsonb) from anon;
revoke execute on function public.set_branch_stock(integer, integer, integer, text) from anon;
revoke execute on function public.stock_delta_branch(integer, integer, integer, text) from anon;
revoke execute on function public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean, numeric) from anon;
revoke execute on function public.record_receipt_strike(text, integer, text, text, text) from anon;
revoke execute on function public.receipt_strike_count(text) from anon;

-- 7) Хранилище: удалять фото чеков может только Парвиз или свой магазин ---
drop policy if exists "payment receipts delete" on storage.objects;
create policy "payment receipts delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'payment-receipts' and (public.is_super_admin() or public.in_my_chain(public.path_store_id(name))));

-- 8) Чтение списка чеков (Storage API) — тоже только своим ----------------
drop policy if exists "payment receipts read" on storage.objects;
create policy "payment receipts read" on storage.objects
  for select to authenticated
  using (bucket_id = 'payment-receipts' and (public.is_super_admin() or public.in_my_chain(public.path_store_id(name))));
-- 9) Гость управляет своим заказом только по коду оплаты ---------------------
-- Раньше гостевой заказ (buyer_email = '') можно было отменить/удалить любому
-- вошедшему — проверка почты «пусто = пусто» пропускала всех. Теперь для
-- гостевого заказа нужен его payment_code, а для заказа с почтой — своя почта.
create or replace function public.buyer_order_action(
  p_order_id integer,
  p_action text,
  p_email text default ''::text,
  p_code text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_email text := lower(coalesce(btrim(p_email), ''));
  v_code text := upper(coalesce(btrim(p_code), ''));
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if coalesce(v_order.buyer_email, '') = '' then
    if v_code = '' or v_code <> upper(coalesce(v_order.payment_code, '')) then
      return jsonb_build_object('ok', false, 'error', 'not_your_order');
    end if;
  elsif v_email = '' or v_email <> lower(coalesce(v_order.buyer_email, '')) then
    return jsonb_build_object('ok', false, 'error', 'not_your_order');
  end if;

  if p_action = 'cancel' then
    if v_order.status <> 'new' then
      return jsonb_build_object('ok', false, 'error', 'already_accepted');
    end if;
    update public.orders set status = 'cancelled', cancelled_at = now(), cancelled_by = 'buyer' where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'cancelled');
  end if;

  if p_action = 'received' then
    if v_order.status = 'cancelled' then
      return jsonb_build_object('ok', false, 'error', 'order_cancelled');
    end if;
    update public.orders
       set status = 'delivered', delivered_at = now(),
           payment_status = case when payment_method = 'cash' then 'paid' else payment_status end
     where id = p_order_id;
    return jsonb_build_object('ok', true, 'status', 'delivered');
  end if;

  if p_action = 'delete' then
    if v_order.status <> 'cancelled' then
      return jsonb_build_object('ok', false, 'error', 'cancel_first');
    end if;
    delete from public.payment_submissions where order_id = p_order_id;
    delete from public.orders where id = p_order_id;
    return jsonb_build_object('ok', true, 'deleted', true);
  end if;

  return jsonb_build_object('ok', false, 'error', 'unknown_action');
end;
$function$;

revoke execute on function public.buyer_order_action(integer, text, text, text) from public;
grant execute on function public.buyer_order_action(integer, text, text, text) to anon, authenticated, service_role;

-- 10) Статус заказа гостя: только номер + код оплаты ------------------------
create or replace function public.get_guest_order(p_number integer, p_code text default ''::text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_code text := upper(coalesce(btrim(p_code), ''));
  v_me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.rate_limit_check('guest:' || coalesce(p_number::text, ''), 10, 60) then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  select * into v_order from public.orders where number = p_number order by id desc limit 1;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if coalesce(v_order.buyer_email, '') = '' then
    if v_code = '' or v_code <> upper(coalesce(v_order.payment_code, '')) then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
  elsif v_me = '' or v_me <> lower(coalesce(v_order.buyer_email, '')) then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'status', v_order.status, 'payment_status', v_order.payment_status, 'number', v_order.number);
end;
$function$;

revoke execute on function public.get_guest_order(integer, text) from public;
grant execute on function public.get_guest_order(integer, text) to anon, authenticated, service_role;
