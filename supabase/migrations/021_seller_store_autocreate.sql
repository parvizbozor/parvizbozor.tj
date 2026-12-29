-- 021: магазин создаётся сам, настройки магазина реально сохраняются,
-- тариф можно выбрать при регистрации. Всё идемпотентно.

-- Время работы магазина (раньше поле было только картинкой в настройках)
alter table public.stores add column if not exists work_hours text not null default 'Пн–Сб 09:00–20:00';

-- 1) Новый магазин при регистрации сразу получает пробный доступ с датой,
--    чтобы «Мой тариф» не был пустым (раньше paid_until оставался null).
create or replace function public.service_register_account(
  p_user_id uuid,
  p_login text,
  p_role text,
  p_full_name text default '',
  p_phone text default '',
  p_store_name text default '',
  p_city text default 'Душанбе'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_role text := lower(btrim(coalesce(p_role, 'buyer')));
  v_email text;
  v_full text := btrim(coalesce(p_full_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_store_name text := btrim(coalesce(p_store_name, ''));
  v_city text := coalesce(nullif(btrim(coalesce(p_city, '')), ''), 'Душанбе');
  v_store_id int;
  v_profile_id uuid;
begin
  if p_user_id is null then
    raise exception 'user_id_required';
  end if;
  if v_role not in ('buyer', 'seller') then
    raise exception 'bad_role';
  end if;
  if v_login = '' then
    raise exception 'login_required';
  end if;

  select lower(coalesce(email, '')) into v_email from auth.users where id = p_user_id;
  if v_email is null or v_email = '' then
    v_email := v_login || '@bozortj.local';
  end if;

  -- продавец: новый магазин с пробным доступом на 14 дней
  if v_role = 'seller' and v_store_name <> '' then
    insert into public.stores
      (name, type, city, phone, owner, emoji, color, access_status, plan_code, owner_user_id, joined, paid_until)
    values
      (v_store_name, 'shop', v_city, v_phone, v_full, '🏪', '#2563eb', 'trial', 'trial', p_user_id,
       to_char(now(), 'DD.MM.YYYY'), current_date + 14)
    returning id into v_store_id;
  end if;

  -- ищем профиль: сначала по auth-пользователю, потом по email
  select id into v_profile_id from public.profiles where user_id = p_user_id;
  if v_profile_id is null then
    select id into v_profile_id from public.profiles where lower(email) = v_email limit 1;
  end if;

  -- убираем возможные «осиротевшие» профили с тем же email
  delete from public.profiles
   where user_id is null
     and lower(email) = v_email
     and id <> coalesce(v_profile_id, '00000000-0000-0000-0000-000000000000'::uuid);

  if v_profile_id is null then
    insert into public.profiles (user_id, email, login, role, full_name, phone, store_id)
    values (p_user_id, v_email, v_login, v_role, v_full, v_phone, v_store_id)
    returning id into v_profile_id;
  else
    delete from public.profiles where user_id = p_user_id and id <> v_profile_id;
    update public.profiles
       set user_id = p_user_id,
           email = v_email,
           login = v_login,
           role = v_role,
           full_name = v_full,
           phone = v_phone,
           store_id = coalesce(v_store_id, store_id),
           updated_at = now()
     where id = v_profile_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'profile_id', v_profile_id,
    'login', v_login,
    'email', v_email,
    'role', v_role,
    'store_id', v_store_id,
    'store_name', case when v_store_id is null then null else v_store_name end
  );
end;
$function$;

-- 2) Магазин для уже вошедшего продавца, если его нет: создаём сами.
--    Если магазин уже есть — только уточняем выбранный тариф (пока идёт пробный доступ).
create or replace function public.seller_ensure_store(
  p_name text default '',
  p_city text default null,
  p_plan_code text default 'trial'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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
    v_days := 14;
  end if;

  if v_store_id is not null then
    select plan_code, access_status into v_plan_now, v_access_now
      from public.stores where id = v_store_id;
  end if;

  -- магазин уже есть — возвращаем его и (если доступ ещё пробный) фиксируем выбранный тариф
  if v_store_id is not null and v_plan_now is not null then
    if v_access_now = 'trial' and v_plan_now is distinct from v_plan then
      update public.stores
         set plan_code = v_plan,
             paid_until = case
               when v_plan = 'trial' then coalesce(paid_until, current_date + 14)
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

  -- пробный тариф — 14 дней, платный — 3 дня на отправку чека
  v_until := current_date + case when v_plan = 'trial' then 14 else 3 end;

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
$function$;

revoke all on function public.seller_ensure_store(text, text, text) from public;
grant execute on function public.seller_ensure_store(text, text, text) to authenticated;

-- 3) Настройки магазина: реально сохраняем название, телефон и адрес.
create or replace function public.seller_update_store(
  p_store_id integer,
  p_name text default null,
  p_phone text default null,
  p_address text default null,
  p_hours text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_store_id int := coalesce(p_store_id, public.my_store_id());
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if v_store_id is null then
    raise exception 'store_not_found';
  end if;
  if not public.can_manage_store(v_store_id) then
    raise exception 'not_allowed';
  end if;
  if v_name <> '' and length(v_name) < 2 then
    raise exception 'store_name_too_short';
  end if;

  update public.stores
     set name = case when v_name = '' then name else v_name end,
         phone = case when p_phone is null then phone else btrim(p_phone) end,
         address = case when p_address is null then address else btrim(p_address) end,
         work_hours = case when p_hours is null then work_hours else btrim(p_hours) end,
         updated_at = now()
   where id = v_store_id;

  return jsonb_build_object(
    'ok', true,
    'store_id', v_store_id,
    'name', (select name from public.stores where id = v_store_id),
    'phone', (select phone from public.stores where id = v_store_id),
    'address', (select address from public.stores where id = v_store_id),
    'work_hours', (select work_hours from public.stores where id = v_store_id)
  );
end;
$function$;

revoke all on function public.seller_update_store(integer, text, text, text, text) from public;
grant execute on function public.seller_update_store(integer, text, text, text, text) to authenticated;
