-- 058: чек прямо на карточке заказа у покупателя; уведомления сами чистятся.
--
-- Что добавляем:
--   1) order_receipt_info(p_order_id, p_email, p_code) — покупатель видит на карточке
--      заказа данные своего чека (банк, сумма, номер операции, время, статус решения
--      продавца). Гвард тот же, что у buyer_order_action: свой email или код оплаты.
--      Фото и полный OCR-текст по-прежнему не отдаём — только цифры.
--   2) Уведомления старше 14 дней удаляются сами при каждом открытии колокольчика
--      (my_notifications пересоздана как VOLATILE: STABLE-функции не могут писать).
--   3) notifications_clear(p_all) — кнопка «Очистить» у колокольчика: удаляет свои
--      уведомления (по умолчанию только прочитанные, p_all=true — все).

-- ============ 1) Чек на карточке заказа ============

create or replace function public.order_receipt_info(
  p_order_id bigint,
  p_email text default '',
  p_code text default ''
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  o public.orders;
  s public.payment_submissions;
begin
  select * into o from public.orders where id = p_order_id;
  if o.id is null then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  -- Тот же гвард, что у buyer_order_action: гость — по коду оплаты, свой — по email.
  if coalesce(o.buyer_email, '') = '' then
    if coalesce(btrim(p_code), '') = '' or upper(btrim(p_code)) <> upper(coalesce(o.payment_code, '')) then
      return jsonb_build_object('ok', false, 'error', 'not_your_order');
    end if;
  elsif coalesce(btrim(p_email), '') = '' or lower(btrim(p_email)) <> lower(o.buyer_email) then
    return jsonb_build_object('ok', false, 'error', 'not_your_order');
  end if;

  select * into s from public.payment_submissions ps
   where ps.order_id = o.id
   order by ps.id desc
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'payment_status', o.payment_status,
    'receipt', case
      when s.id is null then null
      else jsonb_build_object(
        'id', s.id,
        'status', s.status,
        'amount', s.amount_declared,
        'expected', s.expected_amount,
        'bank', s.provider_code,
        'operation', s.transaction_id,
        'receipt_at', s.receipt_at,
        'submitted_at', s.created_at,
        'decided_at', s.reviewed_at,
        'note', s.review_note
      )
    end
  );
end;
$$;

revoke all on function public.order_receipt_info(bigint, text, text) from public;
grant execute on function public.order_receipt_info(bigint, text, text) to anon, authenticated, service_role;

-- ============ 2) Автоочистка уведомлений старше 14 дней ============
-- Пересоздаём my_notifications: добавляем удаление старых записей перед чтением.
-- STABLE -> VOLATILE: функция теперь пишет (STABLE-функции не могут выполнять DELETE).

create or replace function public.my_notifications(p_limit integer default 30)
returns table(id bigint, kind text, title text, body text, store_id integer, payload jsonb, read_at timestamptz, created_at timestamptz)
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  -- База не растёт: уведомления старше двух недель не нужны никому.
  delete from public.notifications
   where created_at < now() - interval '14 days';

  return query
    select n.id, n.kind, n.title, n.body, n.store_id, n.payload, n.read_at, n.created_at
      from public.notifications n
     where n.user_id = auth.uid()
     order by n.created_at desc
     limit greatest(1, least(coalesce(p_limit, 30), 200));
end;
$$;

-- ============ 3) Кнопка «Очистить» у колокольчика ============

create or replace function public.notifications_clear(p_all boolean default false)
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_count int := 0;
begin
  delete from public.notifications
   where user_id = auth.uid()
     and (coalesce(p_all, false) or read_at is not null);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.notifications_clear(boolean) from public;
grant execute on function public.notifications_clear(boolean) to authenticated, service_role;

-- Индекс под автоочистку: удаление старых записей не должно сканировать всю таблицу.
create index if not exists notifications_created_idx on public.notifications (created_at);
