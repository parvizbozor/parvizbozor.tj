-- 036: учёт попыток отправить чужой чек + быстрое определение «свой/чужой» повтор.
--
-- Как в SmartMaktab: свой повтор чека — нейтральное сообщение без наказания,
-- чужой чек — предупреждение со счётчиком 1/3, 2/3, 3/3.
-- Все проверки, которые не требуют распознавания (заказ оплачен, чек уже присылали),
-- выполняются в edge-функции ДО вызова OCR.space — чтобы не тратить лимит.

create table if not exists public.receipt_fraud_strikes (
  id bigserial primary key,
  phone text not null,
  order_id integer,
  reason text not null default 'fraud_other_user',
  receipt_hash text,
  transaction_id text,
  created_at timestamptz not null default now()
);

create index if not exists receipt_fraud_strikes_phone_idx
  on public.receipt_fraud_strikes (phone, created_at desc);

alter table public.receipt_fraud_strikes enable row level security;

drop policy if exists receipt_fraud_strikes_service on public.receipt_fraud_strikes;
create policy receipt_fraud_strikes_service on public.receipt_fraud_strikes
  for all to service_role using (true) with check (true);

/** Записать попытку и вернуть номер этой попытки (1, 2, 3…). */
create or replace function public.record_receipt_strike(
  p_phone text,
  p_order_id integer default null,
  p_reason text default 'fraud_other_user',
  p_receipt_hash text default null,
  p_transaction_id text default null
) returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_count integer;
begin
  if v_phone = '' then
    return 0;
  end if;
  insert into public.receipt_fraud_strikes (phone, order_id, reason, receipt_hash, transaction_id)
  values (v_phone, p_order_id, coalesce(nullif(btrim(p_reason), ''), 'fraud_other_user'), p_receipt_hash, p_transaction_id);
  select count(*) into v_count from public.receipt_fraud_strikes where phone = v_phone;
  return v_count;
end;
$$;

grant execute on function public.record_receipt_strike(text, integer, text, text, text) to anon, authenticated, service_role;

/** Сколько раз номер уже присылал чужой чек. */
create or replace function public.receipt_strike_count(p_phone text)
returns integer
language sql
stable
security definer
set search_path to 'public'
as $$
  select count(*)::integer
    from public.receipt_fraud_strikes
   where phone = regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
$$;

grant execute on function public.receipt_strike_count(text) to anon, authenticated, service_role;

/** Телефон покупателя по номеру заказа — нужен, чтобы понять «свой» это чек или «чужой». */
create or replace function public.order_phone_by_number(p_number integer)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select regexp_replace(coalesce(o.phone, ''), '\D', '', 'g')
    from public.orders o
   where o.number = p_number
   limit 1;
$$;

grant execute on function public.order_phone_by_number(integer) to anon, authenticated, service_role;
