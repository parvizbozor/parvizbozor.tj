-- 022_owner_fixes_photos_payments.sql
-- Исправления по баг-репорту Парвиза:
--   1) «forbidden» в панели владельца — надёжное определение владельца платформы;
--   2) upsert_product падал на старых клиентах (18 параметров вместо 19) + авто-SKU;
--   3) удаление товара вместе с фото из Storage;
--   4) авто-slug («Адрес латиницей») для категорий и подкатегорий;
--   5) продавец может создать подкатегорию в каталоге платформы;
--   6) бакет для чеков об оплате тарифа + очистка файлов.

-- ============================================================
-- 1. Владелец платформы
-- ============================================================

-- Кто такой «Парвиз»: роль super_admin/admin ИЛИ e-mail владельца в профиле/JWT.
create or replace function public.is_platform_owner()
returns boolean
language sql
stable
security definer
set search_path = 'public'
as $$
  select coalesce((
    select (p.role in ('super_admin', 'admin') or lower(coalesce(p.email, '')) = 'parvizbozor.tj@gmail.com')
      from public.profiles p
     where p.user_id = auth.uid()
     limit 1
  ), false)
  or lower(coalesce(auth.jwt() ->> 'email', '')) = 'parvizbozor.tj@gmail.com'
  or coalesce(auth.role(), '') = 'service_role';
$$;

comment on function public.is_platform_owner() is
  'Владелец платформы: роль super_admin/admin, e-mail владельца или service_role.';

-- Все admin_* функции проверяют is_super_admin() — теперь это тот же надёжный тест.
create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = 'public'
as $$
  select public.is_platform_owner()
$$;

grant execute on function public.is_platform_owner() to anon, authenticated, service_role;

-- Диагностика для панели: кто я с точки зрения сервера.
create or replace function public.whoami()
returns jsonb
language sql
stable
security definer
set search_path = 'public'
as $$
  select jsonb_build_object(
    'uid', auth.uid(),
    'email', coalesce(auth.jwt() ->> 'email', ''),
    'role', public.my_role(),
    'store_id', public.my_store_id(),
    'is_owner', public.is_platform_owner()
  )
$$;

grant execute on function public.whoami() to anon, authenticated, service_role;

-- ============================================================
-- 2. Авто-slug («Адрес латиницей»)
-- ============================================================

create or replace function public.slugify(p_text text)
returns text
language plpgsql
volatile
as $$
declare
  s text := lower(coalesce(p_text, ''));
begin
  -- кириллица → латиница
  s := replace(s, 'щ', 'sch');
  s := replace(s, 'ш', 'sh');
  s := replace(s, 'ч', 'ch');
  s := replace(s, 'ж', 'zh');
  s := replace(s, 'ю', 'yu');
  s := replace(s, 'я', 'ya');
  s := replace(s, 'ё', 'e');
  s := replace(s, 'й', 'y');
  s := replace(s, 'ъ', '');
  s := replace(s, 'ь', '');
  s := replace(s, 'ы', 'y');
  s := replace(s, 'э', 'e');
  s := replace(s, 'а', 'a');
  s := replace(s, 'б', 'b');
  s := replace(s, 'в', 'v');
  s := replace(s, 'г', 'g');
  s := replace(s, 'д', 'd');
  s := replace(s, 'е', 'e');
  s := replace(s, 'з', 'z');
  s := replace(s, 'и', 'i');
  s := replace(s, 'к', 'k');
  s := replace(s, 'л', 'l');
  s := replace(s, 'м', 'm');
  s := replace(s, 'н', 'n');
  s := replace(s, 'о', 'o');
  s := replace(s, 'п', 'p');
  s := replace(s, 'р', 'r');
  s := replace(s, 'с', 's');
  s := replace(s, 'т', 't');
  s := replace(s, 'у', 'u');
  s := replace(s, 'ф', 'f');
  s := replace(s, 'х', 'h');
  s := replace(s, 'ц', 'c');
  -- таджикские буквы
  s := replace(s, 'ӯ', 'u');
  s := replace(s, 'ў', 'u');
  s := replace(s, 'қ', 'q');
  s := replace(s, 'ғ', 'g');
  s := replace(s, 'ҳ', 'h');
  s := replace(s, 'ҷ', 'j');
  s := replace(s, 'ӣ', 'i');

  s := regexp_replace(s, '[^a-z0-9]+', '-', 'g');
  s := btrim(regexp_replace(s, '-{2,}', '-', 'g'), '-');
  s := left(s, 40);
  if length(s) < 2 then
    s := 'cat-' || substr(md5(random()::text), 1, 6);
  end if;
  return s;
end;
$$;

grant execute on function public.slugify(text) to anon, authenticated, service_role;

-- ============================================================
-- 3. Товар: совместимость со старыми клиентами + авто-SKU
-- ============================================================

drop function if exists public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean);

create or replace function public.upsert_product(
  p_id integer default 0,
  p_store_id integer default null,
  p_name text default '',
  p_brand text default '',
  p_sku text default '',
  p_category text default '',
  p_price numeric default 0,
  p_discount numeric default 0,
  p_discount_end text default null,
  p_stock integer default 0,
  p_image text default '',
  p_images jsonb default '[]'::jsonb,
  p_rating numeric default 5,
  p_reviews integer default 0,
  p_sales integer default 0,
  p_description text default '',
  p_specs jsonb default '{}'::jsonb,
  p_active boolean default true,
  p_is_new boolean default false
)
returns public.products
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_product public.products;
  v_store int := coalesce(p_store_id, public.my_store_id());
  v_name text := btrim(coalesce(p_name, ''));
  v_sku text := btrim(coalesce(p_sku, ''));
  v_image text := coalesce(p_image, '');
  v_images jsonb := coalesce(p_images, '[]'::jsonb);
begin
  if v_store is null then
    raise exception 'store_required';
  end if;
  if not public.can_manage_store(v_store) then
    raise exception 'forbidden';
  end if;
  if length(v_name) < 1 then
    raise exception 'name_required';
  end if;
  if coalesce(p_price, 0) < 0 then
    raise exception 'bad_price';
  end if;

  -- главное фото всегда есть в галерее
  if v_image <> '' and not (v_images ? v_image) then
    v_images := jsonb_build_array(v_image) || v_images;
  end if;

  if coalesce(p_id, 0) = 0 then
    insert into public.products
      (store_id, name, brand, sku, category, price, discount, discount_end, stock, image, images,
       rating, reviews, sales, description, specs, active, is_new)
    values
      (v_store, v_name, coalesce(p_brand, ''), v_sku, coalesce(p_category, ''), coalesce(p_price, 0),
       coalesce(p_discount, 0), p_discount_end, coalesce(p_stock, 0), v_image, v_images,
       coalesce(p_rating, 5), coalesce(p_reviews, 0), coalesce(p_sales, 0), coalesce(p_description, ''),
       coalesce(p_specs, '{}'::jsonb), coalesce(p_active, true), coalesce(p_is_new, false))
    returning * into v_product;

    -- Артикул: если продавец не написал — программа придумает сама
    if v_sku = '' then
      update public.products
         set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id
       returning * into v_product;
    end if;
  else
    update public.products set
      store_id = v_store, name = v_name, brand = coalesce(p_brand, ''), category = coalesce(p_category, ''),
      price = coalesce(p_price, 0), discount = coalesce(p_discount, 0), discount_end = p_discount_end,
      stock = coalesce(p_stock, 0), image = v_image, images = v_images,
      rating = coalesce(p_rating, 5), reviews = coalesce(p_reviews, 0), sales = coalesce(p_sales, 0),
      description = coalesce(p_description, ''), specs = coalesce(p_specs, '{}'::jsonb),
      active = coalesce(p_active, true), is_new = coalesce(p_is_new, false)
    where id = p_id
    returning * into v_product;

    if v_product.id is null then
      raise exception 'not_found';
    end if;

    if v_sku <> '' and v_sku is distinct from v_product.sku then
      update public.products set sku = v_sku where id = v_product.id returning * into v_product;
    elsif v_product.sku = '' then
      update public.products
         set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id
       returning * into v_product;
    end if;
  end if;

  return v_product;
end;
$$;

grant execute on function public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean) to authenticated, service_role;

-- ============================================================
-- 4. Фото: удаление файлов из Storage
-- ============================================================

-- «https://xxx.supabase.co/storage/v1/object/public/product-images/32/a.jpg» → (product-images, 32/a.jpg)
create or replace function public.storage_path_from_url(p_url text)
returns table (bucket text, name text)
language sql
immutable
as $$
  with parsed as (
    select regexp_replace(coalesce(p_url, ''), '^.*?/object/(public|sign|authenticated)/', '') as rest
  )
  select split_part(rest, '/', 1) as bucket,
         substr(rest, length(split_part(rest, '/', 1)) + 2) as name
    from parsed
   where coalesce(p_url, '') like '%/object/%'
     and position('/' in rest) > 1
     and length(substr(rest, length(split_part(rest, '/', 1)) + 2)) > 0
$$;

-- Удаляет файлы по публичным ссылкам (только свои: магазин владельца или Парвиз).
create or replace function public.delete_files_by_urls(p_urls text[])
returns integer
language plpgsql
security definer
set search_path = 'public', 'storage'
as $$
declare
  v_url text;
  v_bucket text;
  v_name text;
  v_store int;
  v_count int := 0;
begin
  foreach v_url in array coalesce(p_urls, '{}'::text[]) loop
    select sp.bucket, sp.name into v_bucket, v_name from public.storage_path_from_url(v_url) sp limit 1;
    if v_name is null or coalesce(v_bucket, '') = '' then
      continue;
    end if;
    v_store := public.path_store_id(v_name);
    if not (public.is_platform_owner() or (v_store is not null and public.can_manage_store(v_store))) then
      continue;
    end if;
    delete from storage.objects where bucket_id = v_bucket and name = v_name;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

grant execute on function public.storage_path_from_url(text) to authenticated, service_role;
grant execute on function public.delete_files_by_urls(text[]) to authenticated, service_role;

-- Удаление товара: сначала фото из Storage, потом сама запись.
create or replace function public.delete_product(p_id integer)
returns boolean
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_store_id int;
  v_image text;
  v_images jsonb;
begin
  select store_id, image, images into v_store_id, v_image, v_images
    from public.products where id = p_id;

  if v_store_id is null then
    return false;
  end if;
  if not public.can_manage_store(v_store_id) then
    raise exception 'forbidden';
  end if;

  -- все фото товара (главное + галерея) — чтобы место в Storage не занимали
  begin
    perform public.delete_files_by_urls(
      array(select jsonb_array_elements_text(coalesce(v_images, '[]'::jsonb))) || coalesce(v_image, '')
    );
  exception when others then
    null; -- фото не должны мешать удалению товара
  end;

  delete from public.products where id = p_id;
  return true;
end;
$$;

grant execute on function public.delete_product(integer) to authenticated, service_role;

-- ============================================================
-- 5. Категории: авто-адрес и подкатегории продавца
-- ============================================================

alter table public.categories
  add column if not exists created_by_store integer;

create or replace function public.admin_save_category(
  p_slug text default '',
  p_name text default '',
  p_icon text default '🧱',
  p_parent_slug text default null,
  p_sort integer default 0,
  p_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_parent text := nullif(btrim(coalesce(p_parent_slug, '')), '');
begin
  if not public.is_platform_owner() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if length(v_name) < 2 then
    return jsonb_build_object('ok', false, 'error', 'bad_name');
  end if;
  -- «Адрес (латиницей)» заполняется сам, если поле пустое
  if v_slug = '' then
    v_slug := public.slugify(v_name);
  end if;
  if v_slug !~ '^[a-z0-9-]{2,40}$' then
    return jsonb_build_object('ok', false, 'error', 'bad_slug');
  end if;
  if v_parent is not null and v_parent = v_slug then
    return jsonb_build_object('ok', false, 'error', 'self_parent');
  end if;
  if v_parent is not null and not exists (select 1 from public.categories where slug = v_parent) then
    return jsonb_build_object('ok', false, 'error', 'parent_not_found');
  end if;

  insert into public.categories (slug, name, icon, parent_slug, sort, active)
  values (v_slug, v_name, coalesce(nullif(btrim(p_icon), ''), '🧱'), v_parent, coalesce(p_sort, 0), coalesce(p_active, true))
  on conflict (slug) do update set
    name = excluded.name, icon = excluded.icon, parent_slug = excluded.parent_slug,
    sort = excluded.sort, active = excluded.active;

  return jsonb_build_object('ok', true, 'slug', v_slug);
end;
$$;

grant execute on function public.admin_save_category(text, text, text, text, integer, boolean) to authenticated, service_role;

-- Продавец добавляет подкатегорию в каталог платформы (например «Телефоны → Аксессуары»)
create or replace function public.seller_add_subcategory(
  p_parent_slug text,
  p_name text,
  p_icon text default '📦'
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_store int := public.my_store_id();
  v_parent text := nullif(btrim(coalesce(p_parent_slug, '')), '');
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text;
begin
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'no_store');
  end if;
  if v_parent is null then
    return jsonb_build_object('ok', false, 'error', 'parent_required');
  end if;
  if not exists (select 1 from public.categories where slug = v_parent and coalesce(active, true)) then
    return jsonb_build_object('ok', false, 'error', 'parent_not_found');
  end if;
  if length(v_name) < 2 then
    return jsonb_build_object('ok', false, 'error', 'bad_name');
  end if;

  v_slug := public.slugify(v_name);
  if v_slug = v_parent then
    return jsonb_build_object('ok', true, 'slug', v_parent, 'existed', true);
  end if;

  insert into public.categories (slug, name, icon, parent_slug, sort, active, created_by_store)
  values (v_slug, v_name, coalesce(nullif(btrim(p_icon), ''), '📦'), v_parent, 0, true, v_store)
  on conflict (slug) do update set
    name = excluded.name,
    icon = excluded.icon,
    parent_slug = coalesce(public.categories.parent_slug, excluded.parent_slug),
    active = true;

  return jsonb_build_object('ok', true, 'slug', v_slug);
end;
$$;

grant execute on function public.seller_add_subcategory(text, text, text) to authenticated, service_role;

-- ============================================================
-- 6. Чеки об оплате тарифа: бакет для фото
-- ============================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-receipts', 'payment-receipts', true, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = 4194304,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "payment receipts read" on storage.objects;
create policy "payment receipts read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'payment-receipts');

drop policy if exists "payment receipts insert" on storage.objects;
create policy "payment receipts insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'payment-receipts');

drop policy if exists "payment receipts delete" on storage.objects;
create policy "payment receipts delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'payment-receipts');

-- Продавец может приложить ссылку на фото чека (уже сохраняется в seller_payments.receipt_url).
-- Разрешаем и пустой текст, если есть фото — проверка ниже в seller_submit_payment не меняется,
-- клиент отправляет в receipt_url ссылку на загруженный файл.
