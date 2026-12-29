-- 023. Реквизиты магазина для покупателя.
-- Продавец записывает номер карты/кошелька в «Настройки → Реквизиты для покупателей»,
-- покупатель видит их на экране оплаты заказа.

alter table public.stores
  add column if not exists pay_bank text not null default '',
  add column if not exists pay_card text not null default '',
  add column if not exists pay_holder text not null default '',
  add column if not exists pay_phone text not null default '',
  add column if not exists pay_note text not null default '';

comment on column public.stores.pay_card is 'Номер карты магазина для оплаты покупателем';
comment on column public.stores.pay_phone is 'Телефон кошелька магазина для оплаты';

-- Сохранить реквизиты может только владелец/управляющий магазина.
create or replace function public.seller_save_payment_details(
  p_store_id integer default null,
  p_bank text default '',
  p_card text default '',
  p_holder text default '',
  p_phone text default '',
  p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = 'public' as $$
declare
  v_store int := coalesce(p_store_id, public.my_store_id());
begin
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'no_store');
  end if;
  if not public.can_manage_store(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if coalesce(btrim(p_card), '') = '' and coalesce(btrim(p_phone), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'empty_requisites');
  end if;

  update public.stores set
    pay_bank = coalesce(btrim(p_bank), ''),
    pay_card = coalesce(btrim(p_card), ''),
    pay_holder = coalesce(btrim(p_holder), ''),
    pay_phone = coalesce(btrim(p_phone), ''),
    pay_note = coalesce(btrim(p_note), '')
  where id = v_store;

  return jsonb_build_object('ok', true, 'store_id', v_store);
end;
$$;

grant execute on function public.seller_save_payment_details(integer, text, text, text, text, text) to authenticated, service_role;

-- Покупателю нужны только реквизиты магазина (без служебных полей).
create or replace function public.get_store_payment(p_store_id integer)
returns jsonb
language sql stable security definer set search_path = 'public' as $$
  select jsonb_build_object(
    'store_id', s.id,
    'name', s.name,
    'city', s.city,
    'address', s.address,
    'phone', s.phone,
    'bank', s.pay_bank,
    'card', s.pay_card,
    'holder', s.pay_holder,
    'pay_phone', s.pay_phone,
    'note', s.pay_note
  )
  from public.stores s
  where s.id = p_store_id
$$;

grant execute on function public.get_store_payment(integer) to anon, authenticated, service_role;
