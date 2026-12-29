-- ============================================================
-- BozorTJ · 006_login_auth_fix — супер-админ по реальному email
-- ============================================================
-- login_by_login строил синтетический email <login>@bozortj.local.
-- У Парвиза (super_admin) email — parvizbozor.tj@gmail.com, поэтому
-- вход по логину 'parviz' не находил auth-аккаунт. Исправляем:
-- ищем auth-аккаунт по реальному email профиля.

create or replace function public.login_by_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles where lower(login) = lower(p_login);
  if v_profile is null then
    return jsonb_build_object('ok', false, 'error', 'login_not_found');
  end if;
  if not exists (
    select 1 from auth.users u
    where lower(u.email) = lower(v_profile.email)
      and crypt(p_password, u.encrypted_password) = u.encrypted_password
  ) then
    return jsonb_build_object('ok', false, 'error', 'bad_password');
  end if;
  return jsonb_build_object(
    'ok', true,
    'login', v_profile.login,
    'email', v_profile.email,
    'role', v_profile.role,
    'store_id', v_profile.store_id,
    'full_name', v_profile.full_name,
    'phone', v_profile.phone
  );
end;
$$;
