-- 055: отзывы покупателей о товарах.
--
-- Правила (решение владельца 30.12.2026):
--   • отзыв может оставить только тот, кто реально купил товар: в orders есть
--     доставленный заказ (status = 'delivered') на его почту, где этот товар есть;
--   • предложение оставить отзыв появляется сразу после кнопки «Получил» и
--     остаётся доступным позже («Мои заказы» → «Оставить отзыв», карточка товара);
--   • один отзыв на товар от одного пользователя, его можно изменить;
--   • продавец может ответить один раз (seller_reply_review) — ответ виден покупателю;
--   • рейтинг и число отзывов в products пересчитываются автоматически;
--   • антиспам: 3 отзыва в 10 минут на товар (rate_limit_check).
--
-- Запись — только через SECURITY DEFINER функции: у anon/authenticated нет
-- политики INSERT на таблицу, поэтому подделать «покупку» из браузера нельзя.

create table if not exists public.product_reviews (
  id bigserial primary key,
  product_id integer not null references public.products(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  store_id integer,
  rating smallint not null check (rating between 1 and 5),
  text text not null default '' check (char_length(text) <= 600),
  reply text,
  replied_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, user_id)
);

create index if not exists product_reviews_product_idx
  on public.product_reviews (product_id, created_at desc);

alter table public.product_reviews enable row level security;

drop policy if exists reviews_read_all on public.product_reviews;
create policy reviews_read_all on public.product_reviews
  for select using (true);

revoke all on table public.product_reviews from anon, authenticated;
grant select on table public.product_reviews to anon, authenticated;

-- Оставить или изменить свой отзыв о товаре.
create or replace function public.add_product_review(
  p_product_id integer,
  p_rating integer,
  p_text text default ''
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_store integer;
  v_ok boolean := false;
  v_id bigint;
  v_text text := left(coalesce(btrim(p_text), ''), 600);
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'auth_required');
  end if;
  if p_product_id is null or p_product_id <= 0 then
    return jsonb_build_object('ok', false, 'error', 'product_not_found');
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    return jsonb_build_object('ok', false, 'error', 'rating_required');
  end if;
  if not public.rate_limit_check('rev:' || p_product_id::text || ':' || v_uid::text, 3, 600) then
    return jsonb_build_object('ok', false, 'error', 'too_many');
  end if;

  select email into v_email from auth.users where id = v_uid;
  select store_id into v_store from public.products where id = p_product_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'product_not_found');
  end if;

  if coalesce(v_email, '') <> '' then
    select exists (
      select 1
        from public.orders o,
             jsonb_array_elements(coalesce(o.items, '[]'::jsonb)) it
       where o.status = 'delivered'
         and lower(coalesce(o.buyer_email, '')) = lower(v_email)
         and coalesce(nullif(regexp_replace(coalesce(it->>'productId', it->>'id', ''), '\D', '', 'g'), ''), '0')::bigint = p_product_id
    ) into v_ok;
  end if;

  if not v_ok then
    return jsonb_build_object('ok', false, 'error', 'not_bought');
  end if;

  insert into public.product_reviews (product_id, user_id, store_id, rating, text)
  values (p_product_id, v_uid, v_store, p_rating, v_text)
  on conflict (product_id, user_id) do update
    set rating = excluded.rating, text = excluded.text, updated_at = now()
  returning id into v_id;

  update public.products p
     set rating = coalesce((select round(avg(r.rating)::numeric, 1) from public.product_reviews r where r.product_id = p.id), p.rating),
         reviews = (select count(*) from public.product_reviews r where r.product_id = p.id)
   where p.id = p_product_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$fn$;

revoke all on function public.add_product_review(integer, integer, text) from public, anon;
grant execute on function public.add_product_review(integer, integer, text) to authenticated;

-- Отзывы товара для покупателя (с именем автора и ответом продавца).
create or replace function public.product_reviews(
  p_product_id integer,
  p_limit integer default 5
)
returns table (
  id bigint,
  rating smallint,
  text text,
  reply text,
  created_at timestamptz,
  author text,
  mine boolean
)
language sql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  select r.id,
         r.rating,
         r.text,
         r.reply,
         r.created_at,
         coalesce(nullif(pr.display_name, ''), nullif(pr.full_name, ''), nullif(pr.login, ''), 'Покупатель') as author,
         (r.user_id = auth.uid()) as mine
    from public.product_reviews r
    left join public.profiles pr on pr.user_id = r.user_id
   where r.product_id = p_product_id
   order by r.created_at desc
   limit greatest(1, least(coalesce(p_limit, 5), 50));
$fn$;

revoke all on function public.product_reviews(integer, integer) from public;
grant execute on function public.product_reviews(integer, integer) to anon, authenticated;

-- Ответ продавца на отзыв (только по своим товарам).
create or replace function public.seller_reply_review(
  p_review_id bigint,
  p_reply text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_store integer;
  v_text text := left(coalesce(btrim(p_reply), ''), 600);
begin
  select store_id into v_store from public.product_reviews where id = p_review_id;
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'review_not_found');
  end if;
  if not public.in_my_chain(v_store) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_text = '' then
    return jsonb_build_object('ok', false, 'error', 'reply_required');
  end if;
  update public.product_reviews
     set reply = v_text, replied_at = now()
   where id = p_review_id;
  return jsonb_build_object('ok', true);
end;
$fn$;

revoke all on function public.seller_reply_review(bigint, text) from public, anon;
grant execute on function public.seller_reply_review(bigint, text) to authenticated;

-- Отзывы магазина для панели продавца.
create or replace function public.seller_product_reviews(p_limit integer default 30)
returns table (
  id bigint,
  product_id integer,
  product_name text,
  rating smallint,
  text text,
  reply text,
  created_at timestamptz,
  author text
)
language sql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  select r.id, r.product_id, p.name as product_name, r.rating, r.text, r.reply, r.created_at,
         coalesce(nullif(pr.display_name, ''), nullif(pr.full_name, ''), nullif(pr.login, ''), 'Покупатель') as author
    from public.product_reviews r
    join public.products p on p.id = r.product_id
    left join public.profiles pr on pr.user_id = r.user_id
   where public.in_my_chain(r.store_id)
   order by r.created_at desc
   limit greatest(1, least(coalesce(p_limit, 30), 100));
$fn$;

revoke all on function public.seller_product_reviews(integer) from public, anon;
grant execute on function public.seller_product_reviews(integer) to authenticated;