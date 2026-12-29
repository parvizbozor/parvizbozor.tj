-- BozorTJ · 016 · Закрываем повышение прав через свой профиль.
--
-- В 015 появилась политика «profiles update own» (человек может править свою
-- строку), но у роли authenticated было право UPDATE на ВСЕ колонки profiles —
-- включая role и store_id. То есть покупатель мог отправить
--   PATCH /rest/v1/profiles?user_id=eq.<себя>  { "role": "super_admin" }
-- и стать владельцем платформы.
--
-- Поэтому оставляем построчное право только на «безопасные» колонки.
-- Логин и email меняет Edge Function «change-login» сервисным ключом,
-- роль и магазин — только Парвиз из админки.
--
-- Миграция идемпотентна.

revoke update on public.profiles from authenticated;
revoke update on public.profiles from anon;

grant update (full_name, display_name, phone, city, contact_email)
  on public.profiles to authenticated;

comment on column public.profiles.role is
  'Роль аккаунта. Меняется только супер-админом (у authenticated нет права UPDATE на эту колонку).';
