-- 060: себестоимость товара (оптом) → чистый прибыль в аналитике продавца.
--
-- Правило владельца: продавец при добавлении товара указывает, за сколько КУПИЛ
-- товар оптом. Программа считает чистый прибыль: (цена продажи − себестоимость) ×
-- количество по завершённым заказам и показывает в «Аналитике магазина».
-- p_cost_price default null: старый клиент не затирает себестоимость при сохранении.

alter table public.products add column if not exists cost_price numeric not null default 0;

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
  p_is_new boolean default false,
  p_delivery_price numeric default 0,
  p_cost_price numeric default null
) returns public.products
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_product public.products;
  v_store int := coalesce(p_store_id, public.my_store_id());
  v_name text := btrim(coalesce(p_name, ''));
  v_sku text := btrim(coalesce(p_sku, ''));
  v_image text := coalesce(p_image, '');
  v_images jsonb := coalesce(p_images, '[]'::jsonb);
  v_delivery numeric := greatest(0, coalesce(p_delivery_price, 0));
  v_cost numeric := greatest(0, coalesce(p_cost_price, 0));
begin
  if v_store is null then raise exception 'store_required'; end if;
  if not public.can_manage_store(v_store) then raise exception 'forbidden'; end if;
  if length(v_name) < 1 then raise exception 'name_required'; end if;
  if coalesce(p_price, 0) < 0 then raise exception 'bad_price'; end if;

  if v_image <> '' and not (v_images ? v_image) then
    v_images := jsonb_build_array(v_image) || v_images;
  end if;

  if coalesce(p_id, 0) = 0 then
    insert into public.products
      (store_id, name, brand, sku, category, price, discount, discount_end, stock, image, images,
       rating, reviews, sales, description, specs, active, is_new, delivery_price, cost_price)
    values
      (v_store, v_name, coalesce(p_brand, ''), v_sku, coalesce(p_category, ''), coalesce(p_price, 0),
       coalesce(p_discount, 0), p_discount_end, coalesce(p_stock, 0), v_image, v_images,
       coalesce(p_rating, 5), coalesce(p_reviews, 0), coalesce(p_sales, 0), coalesce(p_description, ''),
       coalesce(p_specs, '{}'::jsonb), coalesce(p_active, true), coalesce(p_is_new, false), v_delivery, v_cost)
    returning * into v_product;

    if v_sku = '' then
      update public.products set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id returning * into v_product;
    end if;
  else
    update public.products set
      store_id = v_store, name = v_name, brand = coalesce(p_brand, ''), category = coalesce(p_category, ''),
      price = coalesce(p_price, 0), discount = coalesce(p_discount, 0), discount_end = p_discount_end,
      stock = coalesce(p_stock, 0), image = v_image, images = v_images,
      rating = coalesce(p_rating, 5), reviews = coalesce(p_reviews, 0), sales = coalesce(p_sales, 0),
      description = coalesce(p_description, ''), specs = coalesce(p_specs, '{}'::jsonb),
      active = coalesce(p_active, true), is_new = coalesce(p_is_new, false),
      delivery_price = case when p_delivery_price is null then delivery_price else v_delivery end,
      -- себестоимость не передана (старый клиент) — не трогаем
      cost_price = case when p_cost_price is null then cost_price else v_cost end
    where id = p_id returning * into v_product;

    if v_product.id is null then raise exception 'not_found'; end if;

    if v_sku <> '' and v_sku is distinct from v_product.sku then
      update public.products set sku = v_sku where id = v_product.id returning * into v_product;
    elsif v_product.sku = '' then
      update public.products set sku = 'ART-' || lpad(v_product.id::text, 5, '0')
       where id = v_product.id returning * into v_product;
    end if;
  end if;

  return v_product;
end;
$$;

revoke all on function public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean, numeric, numeric) from public;
grant execute on function public.upsert_product(integer, integer, text, text, text, text, numeric, numeric, text, integer, text, jsonb, numeric, integer, integer, text, jsonb, boolean, boolean, numeric, numeric) to authenticated, service_role;
