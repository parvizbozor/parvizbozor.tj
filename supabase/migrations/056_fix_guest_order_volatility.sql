-- 056: get_guest_order и receipt_used_anywhere объявлены STABLE, но внутри вызывают
-- rate_limit_check, который делает SELECT ... FOR UPDATE и INSERT в public.rate_limits.
--
-- PostgREST выполняет STABLE-функции в транзакции READ ONLY, поэтому такой вызов
-- всегда падал с 25006 «cannot execute SELECT FOR UPDATE in a read-only transaction».
-- Через REST (то есть из приложения) эти функции не работали вообще:
--   * кнопка «Обновить статус» у гостя всегда отвечала «не удалось обновить статус»;
--   * живой статус заказа у покупателя не обновлялся (опрос молча падал);
--   * проверка «этот чек уже использован» из приложения не работала.
--
-- Ставим VOLATILE: функция действительно пишет в rate_limits, значит она не STABLE.
-- Проверено через REST: get_guest_order(1001,'PAY-01001-4e91') → 200 {"ok":true,...}.

alter function public.get_guest_order(integer, text) volatile;
alter function public.receipt_used_anywhere(text, text, text) volatile;

comment on function public.get_guest_order(integer, text) is
  'Статус гостевого заказа по номеру и коду оплаты. VOLATILE: внутри rate_limit_check пишет в rate_limits, а STABLE PostgREST выполняет в read-only транзакции (ошибка 25006).';

comment on function public.receipt_used_anywhere(text, text, text) is
  'Где уже применяли чек. VOLATILE: внутри rate_limit_check пишет в rate_limits (read-only транзакция PostgREST - ошибка 25006).';