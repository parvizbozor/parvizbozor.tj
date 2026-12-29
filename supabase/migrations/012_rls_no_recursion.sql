-- BozorTJ · 012 · Починка RLS-политик: рекурсия в profiles.
--
-- После выдачи прав (миграция 011) PostgREST начал отдавать 500:
--   «infinite recursion detected in policy for relation "profiles"»
--
-- Причина: политики на таблице profiles сами делали `select ... from profiles`
-- (политика «profiles super»), а политики на stores/products/orders тоже
-- подзапрашивали profiles — Postgres раскручивал политику бесконечно.
--
-- Решение (стандартное для Supabase): две SECURITY DEFINER функции читают
-- роль и магазин текущего пользователя в обход RLS. Политики обращаются
-- к функциям, а не к таблице, поэтому рекурсии нет и запросы быстрее
-- (результат кешируется на время запроса — функции stable).
--
-- Миграция идемпотентна.

create or replace function public.my_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select p.role from public.profiles p where p.user_id = auth.uid() limit 1),
    case when coalesce(auth.role(), '') = 'service_role' then 'super_admin' else '' end
  );
$$;

create or replace function public.my_store_id()
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.store_id from public.profiles p where p.user_id = auth.uid() limit 1;
$$;

revoke all on function public.my_role() from public;
revoke all on function public.my_store_id() from public;
grant execute on function public.my_role() to anon, authenticated, service_role;
grant execute on function public.my_store_id() to anon, authenticated, service_role;

-- ============ profiles ============

drop policy if exists profiles self on public.profiles;
create policy profiles self on public.profiles
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or (user_id = auth.uid())
    or (email = coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists profiles super on public.profiles;
create policy profiles super on public.profiles
  for select
  to authenticated
  using (public.my_role() = 'super_admin');

-- ============ stores ============

drop policy if exists stores read auth on public.stores;
create policy stores read auth on public.stores
  for select
  to authenticated
  using (public.my_role() = any (array['super_admin', 'seller', 'admin']));

-- ============ products ============

drop policy if exists products read auth on public.products;
create policy products read auth on public.products
  for select
  to authenticated
  using (
    public.my_role() = any (array['super_admin', 'admin'])
    or public.my_store_id() = products.store_id
  );

-- ============ orders ============

drop policy if exists orders read buyer on public.orders;
create policy orders read buyer on public.orders
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or (buyer_email = coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists orders read seller on public.orders;
create policy orders read seller on public.orders
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or (public.my_store_id() is not null and public.my_store_id() = orders.store_id)
  );

drop policy if exists orders read super on public.orders;
create policy orders read super on public.orders
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or (public.my_role() = 'super_admin')
  );

-- ============ payment_submissions ============

drop policy if exists payments read on public.payment_submissions;
create policy payments read on public.payment_submissions
  for select
  to authenticated
  using (
    (auth.role() = 'service_role')
    or (public.my_role() = 'super_admin')
    or exists (
      select 1
      from public.orders o
      where o.id = payment_submissions.order_id
        and (
          o.buyer_email = coalesce(auth.jwt() ->> 'email', '')
          or (public.my_store_id() is not null and public.my_store_id() = o.store_id)
        )
    )
  );

-- ============ password_reset_requests (миграция 010) ============

drop policy if exists password_reset_requests_super_admin_read on public.password_reset_requests;
create policy password_reset_requests_super_admin_read
  on public.password_reset_requests
  for select
  to authenticated
  using (public.my_role() = 'super_admin');

drop policy if exists password_reset_requests_super_admin_update on public.password_reset_requests;
create policy password_reset_requests_super_admin_update
  on public.password_reset_requests
  for update
  to authenticated
  using (public.my_role() = 'super_admin')
  with check (public.my_role() = 'super_admin');
