-- 049: настоящий текст старого чека запоминается в базе.
--
-- Что случилось (30.12.2026): чек заказа №1001 приняли 29.12 в 17:15 — ключ OCR
-- в Supabase появился только в 17:54. Поэтому в payment_submissions вместо текста
-- перевода лежит заглушка «Фото чека приложено (распознавание недоступно)»,
-- а отпечатка фото нет: ключ чека = text:md5(заглушка).
-- Проверка «один чек = одна оплата» (receipt_used_anywhere, receipt_key) такой чек
-- не узнаёт, и то же фото можно отправить на другой заказ.
--
-- Теперь Edge Function скачивает сохранённое фото старого чека, распознаёт его
-- заново и кладёт настоящий текст сюда. После этого тот же чек ловится обычной
-- проверкой по ключу (receipt_key = text:md5(текст)) — и в базе, и в браузере.

create or replace function public.receipt_set_ocr_text(p_id bigint, p_ocr text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_key text;
begin
  if p_id is null or p_id <= 0 then return false; end if;
  if coalesce(btrim(p_ocr), '') = '' or length(btrim(p_ocr)) < 20 then return false; end if;
  v_key := 'text:' || md5(lower(btrim(p_ocr)));
  update public.payment_submissions s
     set ocr_text = btrim(p_ocr),
         receipt_key = v_key,
         receipt_hash = md5(v_key)
   where s.id = p_id
     and (coalesce(btrim(s.ocr_text), '') = '' or s.ocr_text = 'Фото чека приложено (распознавание недоступно)')
     and not exists (
       select 1 from public.payment_submissions s2
        where s2.id <> s.id and s2.receipt_key = v_key
     );
  return found;
end;
$$;

-- Только сервер: Edge Function ходит под служебным ключом.
revoke all on function public.receipt_set_ocr_text(bigint, text) from public, anon, authenticated;
grant execute on function public.receipt_set_ocr_text(bigint, text) to service_role;