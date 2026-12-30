-- 047: включение/выключение и удаление промокода отдельными функциями.
-- Раньше панель магазина пыталась сделать это через admin_upsert_promo с пустыми полями,
-- из-за чего промокод превращался в «пустой» (код '', скидка 0). Теперь для этого свои функции.
-- Кто может: продавец и владелец платформы (покупателю — нельзя).

create or replace function public.admin_toggle_promo(p_id integer, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.my_role() not in ('seller', 'super_admin', 'admin') then
    return false;
  end if;
  update public.promos set active = p_active where id = p_id;
  return true;
end;
$$;

create or replace function public.admin_delete_promo(p_id integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.my_role() not in ('seller', 'super_admin', 'admin') then
    return false;
  end if;
  delete from public.promos where id = p_id;
  return true;
end;
$$;

revoke all on function public.admin_toggle_promo(integer, boolean) from public;
revoke all on function public.admin_delete_promo(integer) from public;
grant execute on function public.admin_toggle_promo(integer, boolean) to authenticated, service_role;
grant execute on function public.admin_delete_promo(integer) to authenticated, service_role;