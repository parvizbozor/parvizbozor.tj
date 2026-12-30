-- 054: OCR-доводчик больше не работает по расписанию — только вручную из админки.
--
-- Что было: cron `bozortj_receipt_ocr_backfill` каждые 10 минут вызывал Edge
-- Function `receipt-ocr-backfill` (144 запуска в сутки = 4 320 вызовов функций
-- в месяц), хотя чеки без OCR в базе не появляются: OCR работает сразу при
-- отправке чека внутри `verify-payment-receipt` (OCR.space, ключ
-- OCR_SPACE_API_KEY). Плюс `run_receipt_ocr_backfill()` был SECURITY DEFINER и
-- исполнялся кем угодно с anon-ключом — это лишние вызовы и лишний расход.
--
-- Что стало: расписания нет. Запуск — кнопкой в панели Парвиза
-- (`admin_ocr_backfill_now()`), только для super_admin, с ожиданием ответа
-- Edge Function (до 30 секунд). Сам OCR (`verify-payment-receipt`) не тронут.
--
-- Cron, который остаётся (по одному запуску в сутки, 60 вызовов в месяц):
--   bozortj_store_autopause  0 3 * * *  — магазины с истёкшим paid_until → paused
--   bozortj_plan_expiring    0 4 * * *  — уведомление «тариф заканчивается»
-- Они же не дают бесплатному проекту уснуть (пауза после 7 дней простоя).

do $mig$
begin
  if exists (select 1 from cron.job where jobname = 'bozortj_receipt_ocr_backfill') then
    perform cron.unschedule('bozortj_receipt_ocr_backfill');
  end if;
exception when others then
  raise notice 'cron.unschedule пропущен: %', sqlerrm;
end
$mig$;

-- Старый ручной запуск был доступен всем — закрываем.
revoke all on function public.run_receipt_ocr_backfill() from public, anon, authenticated;
grant execute on function public.run_receipt_ocr_backfill() to service_role;

-- Ручной запуск из админки: только владелец платформы.
create or replace function public.admin_ocr_backfill_now()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_req bigint;
  v_status int;
  v_body text;
  v_try int := 0;
begin
  if not public.is_super_admin() then
    return jsonb_build_object('ok', false, 'error', 'super_admin_required');
  end if;

  v_req := net.http_post(
    url := 'https://frqsaojckmhfwfxgaxfr.supabase.co/functions/v1/receipt-ocr-backfill',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_2-6RM40z2DNYDtqNL8CbQQ_YJfwaJ3N'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );

  loop
    v_try := v_try + 1;
    select r.status_code, r.content into v_status, v_body
      from net._http_response r where r.id = v_req;
    if v_status is not null or v_try >= 30 then exit; end if;
    perform pg_sleep(1);
  end loop;

  delete from net._http_response where created < now() - interval '2 hours';

  return jsonb_build_object(
    'ok', coalesce(v_status, 0) between 200 and 299,
    'status', v_status,
    'body', left(coalesce(v_body, ''), 500),
    'tried', v_try
  );
end;
$fn$;

revoke all on function public.admin_ocr_backfill_now() from public, anon, authenticated;
grant execute on function public.admin_ocr_backfill_now() to authenticated;