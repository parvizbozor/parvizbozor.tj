-- 057: скриншот чека тоже отклоняется; продажи только завершённые; сборка; доставщики.
--
-- Что случилось (31.12.2026, скриншот владельца): покупатель прислал скриншот того же
-- чека, что уже оплатил заказ №1001. Защита «один чек = одна оплата» его не узнала:
--   • отпечаток считался по байтам JPEG (SHA-256) — скриншот даёт другие байты;
--   • в payment_submissions лежали только photo-ключи и пустой ocr_text
--     (номер/время/получатель — NULL), поэтому нормализованный ключ не строился.
--
-- Что меняем:
--   1) Нормализация OCR-текста: receipt_norm_ocr() + receipt_ocr_key() — один и тот же
--      чек (оригинал или скриншот) даёт один ключ независимо от пробелов/регистра.
--   2) Отпечаток изображения receipt_phash (dHash 16x16 из браузера): скриншот того же
--      чека отличается на единицы бит, другой чек — на десятки. Сравнение по Хэммингу
--      (<= 24 бит из 256) + та же сумма — защита даже когда OCR не сработал.
--   3) receipt_used_anywhere_v2(p_tx, p_hash, p_ocr_text, p_phash, p_amount) — проверка
--      по всем ключам сразу; старая receipt_used_anywhere оставлена для совместимости.
--   4) _submit_payment_receipt_v2_core пишет receipt_phash + receipt_ocr_key и ищет
--      дубль по ним же — скриншот отклоняется на записи, а не только на проверке.
--   5) «Продажи» товара считаются только по завершённым заказам (покупатель подтвердил
--      получение): create_branch_order больше не накручивает sales, накрутка — в
--      buyer_order_action('received'); старые счётчики пересчитаны.
--   6) Продавец: seller_start_assembly — статус «Сборка» между «Принят» и «В доставку»
--      (та же шкала, что у покупателя: Новый → Принят → Сборка → Доставка → Готово).
--   7) Доставщики: таблица couriers + RPC; соцсети магазина (WhatsApp/Facebook/Instagram)
--      для чата из карточки товара и заказа. Смена доставчика не меняет цену доставки
--      заказа — доплату требовать нельзя (правило программы).

-- ============ 1) Нормализация OCR и отпечаток изображения ============

alter table public.payment_submissions
  add column if not exists receipt_phash text,
  add column if not exists receipt_ocr_key text;

-- Только буквы и цифры в нижнем регистре: пробелы, переносы и пунктуация не влияют.
-- lower() ДО regexp_replace: иначе ПРОПИСНАЯ кириллица (вне диапазона а-я) удаляется.
create or replace function public.receipt_norm_ocr(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(lower(coalesce(p_text, '')), '[^a-zа-яё0-9]', '', 'g')
$$;

create or replace function public.receipt_ocr_key(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when length(public.receipt_norm_ocr(p_text)) >= 20
    then 'ocr:' || md5(public.receipt_norm_ocr(p_text))
    else null
  end
$$;

-- Старые чеки с текстом получают нормализованный ключ задним числом.
update public.payment_submissions
   set receipt_ocr_key = public.receipt_ocr_key(ocr_text)
 where receipt_ocr_key is null
   and length(coalesce(ocr_text, '')) >= 20
   and ocr_text <> 'Фото чека приложено (распознавание недоступно)';

create index if not exists payment_submissions_phash_idx
  on public.payment_submissions (receipt_phash) where receipt_phash is not null;
create index if not exists payment_submissions_ocrkey_idx
  on public.payment_submissions (receipt_ocr_key) where receipt_ocr_key is not null;

-- Расстояние Хэмминга между двумя dHash (hex-строки): 0 = одинаковые картинки.
create or replace function public.phash_distance(a text, b text)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
  ha text := lower(btrim(coalesce(a, '')));
  hb text := lower(btrim(coalesce(b, '')));
  i integer; d integer := 0; x integer; a1 integer; b1 integer;
begin
  if ha = '' or hb = '' or length(ha) <> length(hb) then return 999; end if;
  for i in 1..length(ha) loop
    a1 := strpos('0123456789abcdef', substr(ha, i, 1)) - 1;
    b1 := strpos('0123456789abcdef', substr(hb, i, 1)) - 1;
    if a1 < 0 or b1 < 0 then return 999; end if;
    x := a1 # b1;
    d := d + (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
  end loop;
  return d;
end;
$$;

-- ============ 2) Проверка «этот чек уже использовали» — v2 ============

create or replace function public._receipt_used_anywhere_core_v2(
  p_tx text, p_hash text default null, p_ocr_text text default null,
  p_phash text default null, p_amount numeric default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_tx text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9]', '', 'g'), '');
  v_tx_key text := nullif(regexp_replace(upper(btrim(coalesce(p_tx, ''))), '[^A-Z0-9-]', '', 'g'), '');
  v_hash text := nullif(lower(btrim(coalesce(p_hash, ''))), '');
  v_ocr text := nullif(btrim(coalesce(p_ocr_text, '')), '');
  v_ocr_key text := public.receipt_ocr_key(p_ocr_text);
  v_phash text := nullif(lower(btrim(coalesce(p_phash, ''))), '');
  v_keys text[] := '{}';
  v_row record;
begin
  if v_tx_key is not null then v_keys := v_keys || ('op:' || v_tx_key); end if;
  if v_tx is not null and v_tx is distinct from v_tx_key then v_keys := v_keys || ('op:' || v_tx); end if;
  if v_hash is not null then v_keys := v_keys || ('photo:' || md5(v_hash)); end if;
  if v_ocr is not null then v_keys := v_keys || ('text:' || md5(lower(v_ocr))); end if;
  if v_ocr_key is not null then v_keys := v_keys || v_ocr_key; end if;

  -- 1) По ключу чека: номер операции / фото / текст / нормализованный OCR-ключ.
  if array_length(v_keys, 1) is not null then
    select s.order_id, o.number, o.total, o.created_at as order_created, s.created_at, s.status, st.name as store_name
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
      left join public.stores st on st.id = o.store_id
     where s.status <> 'rejected'
       and (s.receipt_key = any (v_keys) or (v_ocr_key is not null and s.receipt_ocr_key = v_ocr_key))
     order by s.id asc
     limit 1;
    if v_row.order_id is not null then
      return jsonb_build_object('found', true, 'kind', 'order', 'order_id', v_row.order_id, 'order_number', v_row.number,
        'order_total', v_row.total, 'order_date', v_row.order_created, 'used_at', v_row.created_at,
        'status', v_row.status, 'store_name', v_row.store_name);
    end if;
  end if;

  -- 2) Номер операции в отдельной колонке (без дефисов и пробелов).
  if v_tx is not null then
    select s.order_id, o.number, o.total, o.created_at as order_created, s.created_at, s.status, st.name as store_name
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
      left join public.stores st on st.id = o.store_id
     where s.transaction_id is not null
       and regexp_replace(upper(btrim(s.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
       and s.status <> 'rejected'
     order by s.id asc
     limit 1;
    if v_row.order_id is not null then
      return jsonb_build_object('found', true, 'kind', 'order', 'order_id', v_row.order_id, 'order_number', v_row.number,
        'order_total', v_row.total, 'order_date', v_row.order_created, 'used_at', v_row.created_at,
        'status', v_row.status, 'store_name', v_row.store_name);
    end if;
  end if;

  -- 3) Скриншот того же чека: отпечаток изображения близкий + та же сумма.
  --    Сумма обязательна, если её прислали: без неё похожие по вёрстке чеки
  --    разных оплат могли бы дать ложное срабатывание.
  if v_phash is not null and length(v_phash) >= 32 then
    select s.order_id, o.number, o.total, o.created_at as order_created, s.created_at, s.status, st.name as store_name
      into v_row
      from public.payment_submissions s
      join public.orders o on o.id = s.order_id
      left join public.stores st on st.id = o.store_id
     where s.status <> 'rejected'
       and s.receipt_phash is not null
       and public.phash_distance(s.receipt_phash, v_phash) <= 24
       and (p_amount is null or coalesce(s.amount_declared, -1) = coalesce(p_amount, -2))
     order by s.id asc
     limit 1;
    if v_row.order_id is not null then
      return jsonb_build_object('found', true, 'kind', 'order', 'order_id', v_row.order_id, 'order_number', v_row.number,
        'order_total', v_row.total, 'order_date', v_row.order_created, 'used_at', v_row.created_at,
        'status', v_row.status, 'store_name', v_row.store_name, 'by', 'screenshot');
    end if;
  end if;

  -- 4) Этот чек уже оплачивал тариф продавца.
  if v_tx is not null then
    select sp.store_id, sp.created_at, sp.status, st.name as store_name
      into v_row
      from public.seller_payments sp
      left join public.stores st on st.id = sp.store_id
     where sp.transaction_id is not null
       and regexp_replace(upper(btrim(sp.transaction_id)), '[^A-Z0-9]', '', 'g') = v_tx
     order by sp.id asc
     limit 1;
    if v_row.store_id is not null then
      return jsonb_build_object('found', true, 'kind', 'plan', 'store_id', v_row.store_id, 'store_name', v_row.store_name,
        'used_at', v_row.created_at, 'status', v_row.status);
    end if;
  end if;

  return jsonb_build_object('found', false);
end;
$$;

revoke all on function public._receipt_used_anywhere_core_v2(text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public._receipt_used_anywhere_core_v2(text, text, text, text, numeric) to postgres, service_role;

-- Старое ядро теперь тоже видит нормализованный OCR-ключ (вызовы без отпечатка).
-- Сигнатура с defaults как в 042/045: иначе Postgres отклонит replace («cannot remove parameter defaults»).
create or replace function public._receipt_used_anywhere_core(p_tx text, p_hash text default null, p_ocr_text text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  return public._receipt_used_anywhere_core_v2(p_tx, p_hash, p_ocr_text, null, null);
end;
$$;

create or replace function public.receipt_used_anywhere_v2(
  p_tx text, p_hash text default null, p_ocr_text text default null,
  p_phash text default null, p_amount numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_res jsonb;
  v_priv boolean;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'postgres') in ('anon', 'authenticated') then
    if not public.rate_limit_check(
      'receipt:' || coalesce(nullif(btrim(coalesce(p_tx, '')), ''), md5(coalesce(p_hash, '') || coalesce(p_ocr_text, '') || coalesce(p_phash, '') || 'x')),
      3, 60
    ) then
      return jsonb_build_object('found', false, 'error', 'too_many_attempts');
    end if;
  end if;
  v_res := public._receipt_used_anywhere_core_v2(p_tx, p_hash, p_ocr_text, p_phash, p_amount);
  v_priv := public.is_super_admin()
    or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    or (coalesce((v_res ->> 'store_id')::int, 0) > 0 and public.in_my_chain((v_res ->> 'store_id')::int));
  if not v_priv then
    v_res := v_res - 'order_total' - 'order_date' - 'store_name';
  end if;
  return v_res;
end;
$$;

revoke all on function public.receipt_used_anywhere_v2(text, text, text, text, numeric) from public;
grant execute on function public.receipt_used_anywhere_v2(text, text, text, text, numeric) to anon, authenticated, service_role;

-- ============ 3) Запись чека: отпечаток + OCR-ключ ============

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
  v_phash text; v_ocr_key text;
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
  v_bank := lower(coalesce(nullif(btrim(p_payload->>'bank'), ''), v_provider));
  v_sender := coalesce(nullif(btrim(p_payload->>'sender'), ''), '');
  begin v_fee := nullif(p_payload->>'fee', '')::numeric; exception when others then v_fee := null; end;
  begin v_total := nullif(p_payload->>'total', '')::numeric; exception when others then v_total := null; end;

  -- Отпечаток изображения (dHash из браузера) и нормализованный OCR-ключ.
  v_phash := nullif(lower(btrim(coalesce(p_payload->>'receipt_phash', ''))), '');
  if v_phash is not null and (length(v_phash) < 32 or v_phash !~ '^[0-9a-f]+$') then v_phash := null; end if;
  v_ocr_key := public.receipt_ocr_key(p_ocr_text);

  -- Ключ чека: номер операции → время+сумма+получатель → отпечаток фото → текст → ссылка.
  v_key := case when v_number is not null then 'op:' || v_number when v_at is not null then 'time:' || to_char(v_at, 'YYYYMMDDHH24MI') || ':' || replace(v_amount::text, '.', '_') || ':' || right(v_recip, 9) when v_has_photo then 'photo:' || md5(lower(btrim(p_receipt_hash))) when coalesce(btrim(p_ocr_text), '') <> '' then 'text:' || md5(lower(btrim(p_ocr_text))) else 'url:' || md5(coalesce(p_receipt_url, '')) end;

  select * into v_dup from public.payment_submissions s
   where (s.receipt_key = v_key
          or (v_number is not null and s.transaction_id is not null and upper(btrim(s.transaction_id)) = v_number)
          or (v_at is not null and s.receipt_at is not null and s.receipt_at = v_at and s.provider_code = v_provider and coalesce(s.amount_declared, -1) = coalesce(v_amount, -2))
          or (v_ocr_key is not null and s.receipt_ocr_key = v_ocr_key)
          or (v_phash is not null and s.receipt_phash is not null
              and public.phash_distance(s.receipt_phash, v_phash) <= 24
              and coalesce(s.amount_declared, -1) = coalesce(v_amount, -2)))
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
    insert into public.payment_submissions (order_id, receipt_hash, receipt_key, receipt_number, transaction_id, receipt_at, amount_declared, ocr_text, ocr_payload, provider_code, recipient_account, status_confirmed, expected_amount, shortfall_amount, overpaid_amount, status, receipt_url, review_note, receipt_phash, receipt_ocr_key)
    values (v_order.id, md5(v_key), v_key, v_number, v_number, v_at, v_amount, coalesce(p_ocr_text, ''), coalesce(p_payload, '{}'::jsonb), v_provider, v_recip, v_confirmed, v_expected, greatest(v_expected - v_amount, 0), greatest(v_amount - v_expected, 0), v_status, coalesce(p_receipt_url, ''), coalesce(v_note, ''), v_phash, v_ocr_key) returning id into v_sub_id;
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

-- receipt_set_ocr_text тоже пишет нормализованный ключ.
create or replace function public.receipt_set_ocr_text(p_id bigint, p_ocr text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_key text;
begin
  if p_id is null or p_id <= 0 then return false; end if;
  if coalesce(btrim(p_ocr), '') = '' or length(btrim(p_ocr)) < 20 then return false; end if;
  v_key := 'text:' || md5(lower(btrim(p_ocr)));
  update public.payment_submissions s
     set ocr_text = btrim(p_ocr),
         receipt_key = v_key,
         receipt_hash = md5(v_key),
         receipt_ocr_key = public.receipt_ocr_key(p_ocr)
   where s.id = p_id
     and (coalesce(btrim(s.ocr_text), '') = '' or s.ocr_text = 'Фото чека приложено (распознавание недоступно)')
     and not exists (
       select 1 from public.payment_submissions s2
        where s2.id <> s.id and s2.receipt_key = v_key
     );
  return found;
end;
$$;

revoke all on function public.receipt_set_ocr_text(bigint, text) from public, anon, authenticated;
grant execute on function public.receipt_set_ocr_text(bigint, text) to service_role;

-- ============ 4) Продажи только завершённые ============

-- create_branch_order больше не накручивает sales при оформлении заказа.
create or replace function public.create_branch_order(
  p_store_id int,
  p_customer text,
  p_phone text,
  p_city text,
  p_address text,
  p_items jsonb,
  p_subtotal numeric,
  p_delivery numeric,
  p_discount numeric,
  p_promo text,
  p_total numeric,
  p_payment_method text,
  p_buyer_email text,
  p_comment text
) returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_head int;
  v_store_name text;
  v_num int;
  v_code text;
  v_order public.orders;
  v_item jsonb;
  v_pid int;
  v_qty int;
  v_name text;
  v_avail int;
begin
  select coalesce(s.parent_id, s.id), s.name
    into v_head, v_store_name
    from public.stores s
   where s.id = p_store_id;

  if v_head is null then
    raise exception 'store_not_found' using errcode = 'P0002';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'no_items' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.stores s
     where s.id = p_store_id and s.parent_id is not null and s.accept_branch_orders = false
  ) then
    raise exception 'branch_orders_disabled' using errcode = 'P0001';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_pid := coalesce(
      nullif(v_item ->> 'productId', '')::int,
      nullif(v_item ->> 'product_id', '')::int
    );
    v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
    if v_pid is null then
      raise exception 'bad_item' using errcode = 'P0001';
    end if;
    select p.name into v_name
      from public.products p
     where p.id = v_pid and p.store_id = v_head and p.active;
    if v_name is null then
      raise exception 'product_not_from_store:%', v_pid using errcode = 'P0001';
    end if;
    select coalesce(stock, 0) into v_avail
      from public.product_stock
     where product_id = v_pid and store_id = p_store_id;
    if coalesce(v_avail, 0) < v_qty then
      raise exception 'not_enough_stock:%:%', v_name, coalesce(v_avail, 0) using errcode = 'P0001';
    end if;
  end loop;

  select coalesce(max(number), 1000) + 1 into v_num from public.orders;
  v_code := 'PAY-' || lpad(v_num::text, 5, '0') || '-' ||
            substr(md5(random()::text || clock_timestamp()::text), 1, 4);

  insert into public.orders
    (number, store_id, customer_name, phone, city, address, items, subtotal, delivery, discount, promo, total,
     payment_method, payment_status, payment_code, status, comment, buyer_email)
  values
    (v_num, p_store_id, p_customer, p_phone, p_city, p_address, p_items, p_subtotal, p_delivery, p_discount,
     p_promo, p_total, p_payment_method, 'unpaid', v_code, 'new', p_comment, p_buyer_email)
  returning * into v_order;

  -- Списываем остаток именно у того филиала, куда пришёл заказ.
  -- Продажи (products.sales) здесь НЕ трогаем: продажа считается только когда
  -- покупатель подтвердил получение (buyer_order_action 'received').
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_pid := coalesce(
      nullif(v_item ->> 'productId', '')::int,
      nullif(v_item ->> 'product_id', '')::int
    );
    v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));

    update public.product_stock
       set stock = greatest(0, stock - v_qty), updated_at = now()
     where product_id = v_pid and store_id = p_store_id;

    insert into public.stock_moves (product_id, store_id, delta, stock_after, reason, user_id)
    values (
      v_pid,
      p_store_id,
      -v_qty,
      (select stock from public.product_stock where product_id = v_pid and store_id = p_store_id),
      'Заказ №' || v_num || ' · ' || coalesce(nullif(btrim(p_customer), ''), 'покупатель'),
      auth.uid()
    );

    perform public.recalc_product_stock(v_pid);
  end loop;

  return v_order;
end;
$$;

-- Покупатель подтвердил получение — только теперь товар считается проданным.
-- Старую 3-арговую перегрузку (048, без p_code) сносим: PostgREST не должен
-- выбирать из двух функций, а клиент всегда шлёт все четыре аргумента.
drop function if exists public.buyer_order_action(integer, text, text);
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
as $$
declare
  v_order public.orders;
  v_email text := lower(coalesce(btrim(p_email), ''));
  v_code text := upper(coalesce(btrim(p_code), ''));
  v_item jsonb;
  v_pid int;
  v_qty int;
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
    -- Продажа засчитывается один раз — при первом подтверждении получения.
    if v_order.status <> 'delivered' then
      for v_item in select * from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb)) loop
        v_pid := coalesce(
          nullif(v_item ->> 'productId', '')::int,
          nullif(v_item ->> 'product_id', '')::int
        );
        v_qty := greatest(1, coalesce(nullif(v_item ->> 'qty', '')::int, 1));
        if v_pid is not null then
          update public.products
             set sales = coalesce(sales, 0) + v_qty
           where id = v_pid;
        end if;
      end loop;
    end if;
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
$$;

revoke execute on function public.buyer_order_action(integer, text, text, text) from public;
grant execute on function public.buyer_order_action(integer, text, text, text) to anon, authenticated, service_role;

-- Пересчёт старых счётчиков: продажи = только доставленные заказы.
update public.products p
   set sales = coalesce((
     select sum(greatest(1, coalesce(nullif(it ->> 'qty', '')::int, 1)))
       from public.orders o,
            jsonb_array_elements(coalesce(o.items, '[]'::jsonb)) it
      where o.status = 'delivered'
        and coalesce(nullif(it ->> 'productId', '')::int, nullif(it ->> 'product_id', '')::int) = p.id
   ), 0);

-- ============ 5) Статус «Сборка» у продавца ============

-- Доставщик передаётся снимком (jsonb): заказ хранит, кто и за сколько вёз,
-- даже если доставщика позже удалят или изменят. Цена в снимке — не для доплаты.
create or replace function public.seller_start_assembly(p_order_id integer, p_courier jsonb default null)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_status text;
begin
  select o.store_id, o.status into v_store, v_status from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'order_cancelled');
  end if;
  if v_status = 'delivered' then
    return jsonb_build_object('ok', false, 'error', 'order_delivered');
  end if;

  update public.orders
     set status = 'assembling',
         accepted_at = coalesce(accepted_at, now()),
         delivery_info = case
           when p_courier is null then delivery_info
           else jsonb_set(coalesce(delivery_info, '{}'::jsonb), '{courier}', p_courier, true)
         end
   where id = p_order_id;

  return jsonb_build_object('ok', true, 'status', 'assembling');
end;
$$;

revoke all on function public.seller_start_assembly(integer, jsonb) from public, anon, authenticated;
grant execute on function public.seller_start_assembly(integer, jsonb) to authenticated, service_role;

-- Принять заказ можно сразу с доставщиком (по умолчанию) — снимок в delivery_info.
-- Старую одноарговую перегрузку (024) сносим: PostgREST не должен выбирать из двух функций.
drop function if exists public.seller_accept_order(integer);
create or replace function public.seller_accept_order(p_order_id integer, p_courier jsonb default null)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_status text;
begin
  select o.store_id, o.status into v_store, v_status from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'order_cancelled');
  end if;

  update public.orders
     set status = 'accepted',
         accepted_at = coalesce(accepted_at, now()),
         delivery_info = case
           when p_courier is null then delivery_info
           else jsonb_set(coalesce(delivery_info, '{}'::jsonb), '{courier}', p_courier, true)
         end
   where id = p_order_id;

  return jsonb_build_object('ok', true, 'status', 'accepted');
end;
$$;

revoke all on function public.seller_accept_order(integer, jsonb) from public, anon, authenticated;
grant execute on function public.seller_accept_order(integer, jsonb) to authenticated, service_role;

-- Отправить в доставку с доставщиком (может отличаться от принятого при приёме).
-- Старую 2-арговую перегрузку (024) сносим: PostgREST не должен выбирать из двух функций.
drop function if exists public.seller_start_delivery(integer, integer);
create or replace function public.seller_start_delivery(p_order_id integer, p_minutes integer default 60, p_courier jsonb default null)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_min int := greatest(5, least(coalesce(p_minutes, 60), 1440));
begin
  select o.store_id into v_store from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  update public.orders
     set status = 'delivering',
         eta_minutes = v_min,
         eta_at = now() + make_interval(mins => v_min),
         accepted_at = coalesce(accepted_at, now()),
         delivery_info = case
           when p_courier is null then delivery_info
           else jsonb_set(coalesce(delivery_info, '{}'::jsonb), '{courier}', p_courier, true)
         end
   where id = p_order_id and status <> 'cancelled';

  return jsonb_build_object('ok', true, 'status', 'delivering', 'eta_minutes', v_min);
end;
$$;

revoke all on function public.seller_start_delivery(integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.seller_start_delivery(integer, integer, jsonb) to authenticated, service_role;

-- Сменить доставщика на принятом/собираемом/доставляемом заказе.
-- Цену доставки менять нельзя: покупатель не доплачивает (правило программы).
create or replace function public.seller_set_order_courier(p_order_id integer, p_courier jsonb)
returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int;
  v_status text;
begin
  select o.store_id, o.status into v_store, v_status from public.orders o where o.id = p_order_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_status not in ('accepted', 'assembling', 'delivering') then
    return jsonb_build_object('ok', false, 'error', 'wrong_status');
  end if;

  update public.orders
     set delivery_info = jsonb_set(coalesce(delivery_info, '{}'::jsonb), '{courier}', p_courier, true)
   where id = p_order_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.seller_set_order_courier(integer, jsonb) from public;
grant execute on function public.seller_set_order_courier(integer, jsonb) to authenticated, service_role;

-- ============ 6) Доставщики и соцсети магазина ============

alter table public.stores
  add column if not exists whatsapp_phone text not null default '',
  add column if not exists facebook_url text not null default '',
  add column if not exists instagram_url text not null default '';

create table if not exists public.couriers (
  id serial primary key,
  store_id integer not null references public.stores(id) on delete cascade,
  name text not null default '',
  phone text not null default '',
  messenger text not null default 'whatsapp', -- whatsapp | facebook | instagram
  messenger_id text not null default '',      -- номер или @ник/ссылка
  method text not null default 'car',         -- foot | bike | car | taxi
  car text not null default '',
  price numeric(12,2) not null default 0,
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists couriers_store_idx on public.couriers (store_id, active);

alter table public.couriers enable row level security;
revoke all on table public.couriers from anon, authenticated;

-- Список доставщиков магазина (продавец своей сети).
create or replace function public.get_couriers(p_store_id integer)
returns setof public.couriers
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not (public.is_super_admin() or public.can_manage_store(p_store_id)) then
    return;
  end if;
  return query
    select c.* from public.couriers c
     where c.store_id = p_store_id
     order by c.is_default desc, c.id asc;
end;
$$;

revoke all on function public.get_couriers(integer) from public;
grant execute on function public.get_couriers(integer) to authenticated, service_role;

-- Создать или изменить доставщика. is_default — доставчик по умолчанию для новых заказов.
create or replace function public.upsert_courier(
  p_id integer, p_store_id integer, p_name text, p_phone text,
  p_messenger text default 'whatsapp', p_messenger_id text default '',
  p_method text default 'car', p_car text default '', p_price numeric default 0,
  p_is_default boolean default false, p_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_id integer;
  v_messenger text := lower(coalesce(nullif(btrim(p_messenger), ''), 'whatsapp'));
  v_method text := lower(coalesce(nullif(btrim(p_method), ''), 'car'));
begin
  if p_store_id is null or p_store_id <= 0 then
    return jsonb_build_object('ok', false, 'error', 'store_required');
  end if;
  if not (public.is_super_admin() or public.can_manage_store(p_store_id)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if coalesce(btrim(p_name), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'name_required');
  end if;
  if v_messenger not in ('whatsapp', 'facebook', 'instagram') then v_messenger := 'whatsapp'; end if;
  if v_method not in ('foot', 'bike', 'car', 'taxi') then v_method := 'car'; end if;

  if coalesce(p_is_default, false) then
    update public.couriers set is_default = false where store_id = p_store_id;
  end if;

  if coalesce(p_id, 0) > 0 then
    update public.couriers
       set name = btrim(p_name), phone = coalesce(btrim(p_phone), ''),
           messenger = v_messenger, messenger_id = coalesce(btrim(p_messenger_id), ''),
           method = v_method, car = coalesce(btrim(p_car), ''),
           price = greatest(0, coalesce(p_price, 0)),
           is_default = coalesce(p_is_default, false), active = coalesce(p_active, true),
           updated_at = now()
     where id = p_id and store_id = p_store_id
     returning id into v_id;
    if v_id is null then
      return jsonb_build_object('ok', false, 'error', 'courier_not_found');
    end if;
  else
    insert into public.couriers (store_id, name, phone, messenger, messenger_id, method, car, price, is_default, active)
    values (p_store_id, btrim(p_name), coalesce(btrim(p_phone), ''), v_messenger, coalesce(btrim(p_messenger_id), ''),
            v_method, coalesce(btrim(p_car), ''), greatest(0, coalesce(p_price, 0)),
            coalesce(p_is_default, false), coalesce(p_active, true))
    returning id into v_id;
  end if;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

revoke all on function public.upsert_courier(integer, integer, text, text, text, text, text, text, numeric, boolean, boolean) from public;
grant execute on function public.upsert_courier(integer, integer, text, text, text, text, text, text, numeric, boolean, boolean) to authenticated, service_role;

-- Удалить доставщика (мягко: заказы хранят снимок в delivery_info).
create or replace function public.delete_courier(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_store integer;
begin
  select c.store_id into v_store from public.couriers c where c.id = p_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'courier_not_found');
  end if;
  if not (public.is_super_admin() or public.can_manage_store(v_store)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.couriers set active = false, is_default = false, updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.delete_courier(integer) from public;
grant execute on function public.delete_courier(integer) to authenticated, service_role;

-- Сохранить соцсети магазина (чат из карточки товара).
create or replace function public.seller_save_socials(
  p_store_id integer, p_whatsapp text default '', p_facebook text default '', p_instagram text default ''
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if p_store_id is null or p_store_id <= 0 then
    return jsonb_build_object('ok', false, 'error', 'store_required');
  end if;
  if not (public.is_super_admin() or public.can_manage_store(p_store_id)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.stores
     set whatsapp_phone = coalesce(btrim(p_whatsapp), ''),
         facebook_url = coalesce(btrim(p_facebook), ''),
         instagram_url = coalesce(btrim(p_instagram), ''),
         updated_at = now()
   where id = p_store_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.seller_save_socials(integer, text, text, text) from public;
grant execute on function public.seller_save_socials(integer, text, text, text) to authenticated, service_role;

-- Соцсети магазина для покупателя (карточка товара, заказ).
create or replace function public.get_store_socials(p_store_id integer)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_out jsonb;
begin
  select jsonb_build_object(
    'phone', coalesce(s.phone, ''),
    'whatsapp', coalesce(nullif(btrim(s.whatsapp_phone), ''), s.phone),
    'facebook', coalesce(s.facebook_url, ''),
    'instagram', coalesce(s.instagram_url, '')
  ) into v_out
  from public.stores s
  where s.id = p_store_id;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;

revoke all on function public.get_store_socials(integer) from public;
grant execute on function public.get_store_socials(integer) to anon, authenticated, service_role;
