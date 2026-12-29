-- BozorTJ · разовая чистка демо-данных (этап 1).
--
-- Что делает:
--   1. снимает полный снимок демо-таблиц в схему backup (можно вернуть);
--   2. удаляет все демо-данные: магазины, товары, заказы, склад, чеки, промо, зоны,
--      категории магазинов и всех пользователей, кроме супер-админа (parviz);
--   3. платформенные категории (14 базовых) остаются — это структура каталога,
--      их можно скрывать/переименовывать в админке.
--
-- Запуск: один раз, вручную (данные, а не схема — поэтому не миграция).
-- Откат:  insert into public.stores select * from backup.stores_20261229;  (и т.д.)
--
-- ВАЖНО: скрипт не трогает аккаунт Parviz (role = super_admin) и таблицу
-- subscription_plans (тарифы).

begin;

create schema if not exists backup;

create table if not exists backup.stores_20261229           as select * from public.stores;
create table if not exists backup.products_20261229         as select * from public.products;
create table if not exists backup.orders_20261229           as select * from public.orders;
create table if not exists backup.payment_submissions_20261229 as select * from public.payment_submissions;
create table if not exists backup.promos_20261229           as select * from public.promos;
create table if not exists backup.zones_20261229            as select * from public.zones;
create table if not exists backup.profiles_20261229         as select * from public.profiles;
create table if not exists backup.product_stock_20261229    as select * from public.product_stock;
create table if not exists backup.stock_moves_20261229      as select * from public.stock_moves;
create table if not exists backup.store_categories_20261229 as select * from public.store_categories;

-- Склад и заявки на сброс — сначала потомки, потом родители.
delete from public.stock_moves;
delete from public.product_stock;
delete from public.payment_submissions;
delete from public.orders;
delete from public.products;
delete from public.store_categories;

-- Профили: оставляем только супер-админа.
delete from public.profiles
where coalesce(role, '') <> 'super_admin';

-- Магазины (демо-магазины и их филиалы).
delete from public.stores;

-- Демо-промо и зоны доставки.
delete from public.promos;
delete from public.zones;

commit;

-- Аккаунты в auth.users (не-super_admin) удаляются отдельным шагом через Admin API
-- или вручную: Authentication → Users → удалить. Прямая чистка auth.* в SQL
-- нежелательна: GoTrue держит свои служебные строки (identities, sessions).
