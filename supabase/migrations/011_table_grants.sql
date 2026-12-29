-- BozorTJ · 011 · Права на таблицы (без них RLS-политики бесполезны).
--
-- Что было не так: на всех таблицах включён RLS и написаны политики
-- («stores read public», «profiles self», «orders read seller», …), но сами
-- роли не имели НИ ОДНОГО права на таблицы:
--
--   has_table_privilege('anon','profiles','SELECT')          -> false
--   has_table_privilege('authenticated','profiles','SELECT') -> false
--   has_table_privilege('service_role','profiles','SELECT')  -> false
--
-- Postgres проверяет GRANT раньше RLS. Поэтому PostgREST отвечал
-- 403 «permission denied for table profiles», клиент молча уходил
-- в демо-режим (данные из localStorage), а Edge Functions не могли
-- прочитать профиль при сбросе пароля. Снаружи это выглядело как
-- «система не работает».
--
-- Возвращаем стандартную схему Supabase: права выданы, доступ
-- ограничивают политики RLS (они уже написаны и остаются главным замком).
--
-- Миграция идемпотентна.

grant usage on schema public to anon, authenticated, service_role;

-- Читать каталог может любой (RLS оставляет только активные магазины/товары).
grant select on all tables in schema public to anon, authenticated;

-- Писать может вошедший пользователь — ровно в те строки, что разрешает RLS.
grant insert, update, delete on all tables in schema public to authenticated;

-- service_role — служебный ключ Edge Functions: обходит RLS, но GRANT всё равно нужен.
grant all privileges on all tables in schema public to service_role;

grant usage, select on all sequences in schema public to anon, authenticated, service_role;

-- Новые таблицы (следующие миграции) получают права автоматически.
alter default privileges in schema public grant select on tables to anon, authenticated;
alter default privileges in schema public grant insert, update, delete on tables to authenticated;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to anon, authenticated, service_role;

-- Политики RLS остаются как были; рекурсию в них правит миграция 012.
