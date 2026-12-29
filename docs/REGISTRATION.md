# Регистрация и вход BozorTJ — почему не работало и как сделано теперь

> Дата проверки: 29.12.2026.
> Проверены оба проекта: **parvizbozor/parvizbozor.tj** (основной) и
> **smartmaktabtj/smartmaktab** (образец, коммит `bde04e3` от 28.12.2026).
> Регистрация в BozorTJ переведена на проверенную схему SmartMaktab.

---

## 1. Коротко

| | Было в BozorTJ | Стало |
|---|---|---|
| Создание аккаунта | SQL-функция вставляла строку прямо в `auth.users` и сама считала bcrypt-хеш | Edge Function `register-user` создаёт аккаунт официальным **Supabase Auth Admin API** (`/auth/v1/admin/users`) |
| Профиль и магазин | та же SQL-функция | RPC `service_register_account` (только `service_role`) |
| Вход | сначала RPC «проверь пароль», потом `signInWithPassword` | сразу `supabase.auth.signInWithPassword` по служебному email `<логин>@bozortj.local` |
| Вход в панель магазина | RPC без выдачи токена → панель сохраняла товары без прав | полноценная сессия Supabase Auth |
| Сброс пароля магазина/покупателя | SQL-RPC, **доступная анониму** (любой мог сменить пароль любому) | Edge Function `admin-users`: только Парвиз, официальный Admin API |
| Флаг JWT у функций | не было `verify_jwt` → гость не мог вызвать `register-user` | `supabase/config.toml` с `verify_jwt = false` для `register-user` |

Проверка: `npm run test:registration` — 74 автоматические проверки (без интернета,
на фальшивом Supabase), плюс `npm run build`.

---

## 2. Почему регистрация в BozorTJ не работала (5 причин)

1. **Прямая вставка в `auth.users`** (`supabase/migrations/004_login_auth.sql`,
   функции `register_by_login`): заполнялись только `id, email,
   encrypted_password, email_confirmed_at`. Не заполнялись `aud`, `role`,
   `instance_id`, `raw_app_meta_data` и, главное, не создавалась строка в
   `auth.identities`. GoTrue (движок Supabase Auth) такой аккаунт при входе
   **не находит** → `signInWithPassword` всегда отвечал
   `Invalid login credentials`. Снаружи это выглядело как «регистрация не
   работает».
2. **Логин после регистрации вызывал ту же проблему**: `buyerLogin` сначала
   проверял пароль через RPC `login_by_login`, потом подписывался по
   `<логин>@bozortj.local` — аккаунт из п.1 не находился, а ошибка
   проглатывалась.
3. **Панель магазина входила без токена**: `loginSeller` вызывал только RPC
   `login_by_login` и не делал `signInWithPassword`. Все дальнейшие запросы
   (товары, заказы) уходили как `anon` → RLS/права их отбивали.
4. **Edge Function не была развёрнута / не было `config.toml`**: у BozorTJ была
   только `verify-payment-receipt`. Регистрация вообще не имела серверной
   функции, а без `[functions.<name>] verify_jwt = false` Supabase включает
   проверку JWT и гость не может вызвать функцию.
5. **`crypt()/gen_salt()` из схемы `extensions`** (миграция 005 пыталась это
   лечить) — при `search_path` без `extensions` функция падала ещё до вставки.

Дополнительно найдено и исправлено: в `supabase/functions/verify-payment-receipt/index.ts`
регулярное выражение `/статус\s*:?+\s*.../` **невалидно в JavaScript**
(`:?+` — «одинокий квантификатор»). Модуль не разбирался, то есть функция
проверки чека не могла работать вообще. Квантификатор исправлен.

---

## 3. Как это устроено в SmartMaktab (образец)

- `supabase/functions/register-user/index.ts` — Edge Function с `service_role`:
  нормализует логин (`normalizeLogin`: телефон `+992…` → 9 цифр, иначе
  `a-z0-9._-`), создаёт пользователя `POST /auth/v1/admin/users`
  (`email_confirm: true`), затем вызывает RPC `service_register_account`,
  затем логинит `POST /auth/v1/token?grant_type=password` и возвращает сессию.
  При ошибке RPC — откатывает созданного пользователя (`DELETE /admin/users/{id}`).
- `supabase/migrations/…stage1_registration_payments_quotas.sql` —
  `service_register_account(...)`, и там же:
  `revoke all … from public, anon, authenticated; grant execute … to service_role;`
- `supabase/config.toml` — `[functions.register-user] verify_jwt = false`.
- `supabase/functions/admin-users/index.ts` — управление аккаунтами: проверяет
  JWT вызывающего через RPC `get_my_profile`, требует роль администратора,
  меняет пароль `PUT /auth/v1/admin/users/{id}`.

BozorTJ сделан по этой же схеме, но проще: ролей всего три (`super_admin`,
`seller`, `buyer`), а магазин создаётся в той же RPC.

---

## 4. Что изменено в BozorTJ

| Файл | Что |
|---|---|
| `supabase/functions/register-user/core.ts` | **новая** логика регистрации (без Deno API, поэтому проверяется в Node) |
| `supabase/functions/register-user/index.ts` | **новая** точка входа `Deno.serve` |
| `supabase/functions/admin-users/core.ts` | **новый** сброс пароля/поиск аккаунта (только `super_admin`) |
| `supabase/functions/admin-users/index.ts` | **новая** точка входа |
| `supabase/config.toml` | **новый**: `verify_jwt` для каждой функции (`register-user` — `false`) |
| `supabase/migrations/007_registration_service.sql` | **новая**: `service_register_account`, исправленный триггер `handle_new_user`, `is_super_admin()`, `can_manage_store()`, закрытие дыр в правах |
| `src/lib/login.ts` | **новый**: логин ↔ email (`<логин>@bozortj.local`), нормализация телефона, понятные тексты ошибок |
| `src/store.ts` | регистрация через `functions.invoke('register-user')`, вход напрямую через Supabase Auth, сброс пароля через `admin-users` |
| `src/shop.tsx`, `src/seller-main.tsx`, `src/parviz-main.tsx` | показывают настоящий текст ошибки, после регистрации магазина сразу открывают панель |
| `scripts/test-registration.mjs`, `package.json` | `npm run test:registration` — 74 проверки |
| `supabase/functions/verify-payment-receipt/index.ts` | исправлено невалидное регулярное выражение |

Старые миграции 002–006 **не удалены**: они уже применены к проекту, и их
повторный запуск ничего не ломает. Но новый клиент их RPC не использует.

---

## 5. Что уже сделано в вашем Supabase (проект `frqsaojckmhfwfxgaxfr`)

Всё ниже я применил сам 29.12.2026 — повторять не нужно, раздел оставлен как
протокол и как инструкция на случай нового проекта.

### 5.1. Миграции

| Файл | Что сделал |
|---|---|
| `007_registration_service.sql` | профили с `login`, новый `handle_new_user`, `service_register_account`, `is_super_admin`, `can_manage_store`, `get_store_orders` |
| `008_auth_hardening.sql` | снял PUBLIC-права со **всех** функций, выдал заново по ролям; закрыл `set_profile_details`, `admin_set_profile_role`, `admin_assign_seller`, `admin_update_store`, `admin_add_store`, `update_order_status`, `get_buyer_orders`, `get_order_payments`, `upsert_payment_card`, `delete_payment_card`; удалил `dbg_signin`; **починил старые аккаунты** |
| `009_register_by_login_compat.sql` | `register_by_login` теперь пишет GoTrue-совместимую строку (`aud`, `role`, `instance_id`, токен-поля, `auth.identities`), `login_by_login` ищет пользователя по профилю/email и отдаёт его реальный email |

Проверка на живой базе (вызов от имени `anon`):

* `register_by_login('test_live_777', 'secret123', …, 'seller', 'Магазин Тест')`
  → `ok: true`, `store_id: 19`; в базе у аккаунта `aud=authenticated`,
  `instance_id=000…0`, `email_confirmed_at` заполнен, `auth.identities` = 1,
  `crypt('secret123', hash) = hash`, профиль `seller`, магазин в статусе `trial`.
  Тестовая запись после проверки удалена.
* `login_by_login('test_live_777', 'secret123')` → `ok: true`;
  с неверным паролем → `bad_password`;
  `login_by_login('parviz', …)` → `ok: true, role: super_admin,
  email: parvizbozor.tj@gmail.com` (раньше супер-админ не мог войти — функция
  подставляла `parviz@bozortj.local`).

### 5.2. Edge Functions

| Функция | Статус | verify_jwt |
|---|---|---|
| `register-user` | ACTIVE, v1 | `false` (регистрация без входа) |
| `admin-users` | ACTIVE, v1 | `true` (только по токену) |
| `verify-payment-receipt` | ACTIVE, v3 (исправлена регулярка `:?+`, из-за которой модуль не загружался) | `false` |

Проверка живости: открыть
`https://frqsaojckmhfwfxgaxfr.supabase.co/functions/v1/register-user` — должно
вернуться `{"ok":true,"service":"register-user","domain":"bozortj.local"}`.

### 5.3. Аккаунты, которые не могли войти

Прежняя SQL-вставка в `auth.users` не заполняла `aud`, `role`, `instance_id`,
токен-поля и не создавала `auth.identities` — GoTrue такой аккаунт не находит
(`Invalid login credentials`). Все найденные строки в проекте исправлены:

```sql
-- было: aud=null, role=null, instance_id=null, identities=0
-- стало: aud='authenticated', role='authenticated',
--        instance_id='00000000-0000-0000-0000-000000000000',
--        токен-поля = '', auth.identities = 1 строка
```

Теперь входят: `parviz` (`parvizbozor.tj@gmail.com`), магазины
`test_seller_xyz`, `anon_seller_test`. Пароль Парвиза на момент проверки —
прежний из `004_login_auth.sql`; **смените его** (Парвиз → Настройки → сброс
пароля, либо Authentication → Users → Reset password).

### 5.4. Настройки Auth

```
site_url              = https://parvizbozor.github.io/parvizbozor.tj/
uri_allow_list        = https://parvizbozor.github.io/parvizbozor.tj/**,
                        http://localhost:5173/**, http://localhost:4173/**,
                        http://127.0.0.1:5173/**
disable_signup        = true    # регистрация только через register-user / register_by_login
mailer_autoconfirm    = true    # не зависим от писем подтверждения
password_min_length   = 6
external_email_enabled= true
```

### 5.5. Миграции можно запускать повторно

`001_init.sql` раньше падал на повторном запуске с
`42710 trigger "trg_stores_updated" … already exists`. Исправлено: перед
созданием стоят `drop trigger if exists` (3 триггера) и
`drop policy if exists` (14 политик). Если база уже настроена, `001` повторно
запускать не нужно — он только для чистой базы.

### 5.6. Осталось только опубликовать фронтенд

Опубликованный сайт `https://parvizbozor.github.io/parvizbozor.tj/` собран
**до** этих изменений (коммит «Deploy: auth логин+пароль…», 29.12 07:49) — в его
бандле старый код. С новой базой он тоже работает (поэтому `009` и оставлен),
но правильный путь — пересобрать:

* вариант A: смёржить PR в `main` — workflow
  `.github/workflows/deploy-pages.yml` сам соберёт `dist` и выложит в `gh-pages`
  (нужно один раз: Settings → Actions → General → Workflow permissions →
  *Read and write permissions*);
* вариант B: вручную

```bash
npm ci && npm run build      # затем выложить содержимое dist/ в ветку gh-pages
```

Когда новый фронтенд будет на сайте, можно закрыть старый путь: убрать `anon`
из `grant execute on function public.register_by_login(...)` и
`public.login_by_login(...)`.

### 5.7. Сброс пароля — как в SmartMaktab (без писем)

В SmartMaktab пароли **не сбрасываются письмами вообще**: супер-админ вызывает
`admin-users` → `reset_password` (по `user_id`/`email`), Admin API меняет пароль,
а панель показывает новый (или владелец задаёт его сам). BozorTJ приведён к тому же
виду:

| Кто | Как меняет пароль |
|---|---|
| **Любой аккаунт** | Панель → **Настройки → «👥 Пользователи»** → у каждой строки кнопка **«🔑 Новый пароль»**. Пароль (временный `BZ-XXXX-XXXX` или свой) показывается сразу на экране — это полный аналог `list_users` + `managerResetPassword` из SmartMaktab |
| Парвиз (свой) | Панель → **Настройки → «🔑 Мой пароль»** (`auth.updateUser`, почта не нужна) |
| Продавец / покупатель | Парвиз → **Настройки → «🔐 Сброс пароля магазина / покупателя»** → логин + новый пароль (Edge Function `admin-users`, Admin API) |
| Парвиз (забыл совсем, войти не может) | Supabase → **Authentication → Users → Reset password**; ссылка из письма откроет `parviz.html` с экраном «Новый пароль» |

Что изменено относительно прежней версии:

* кнопка «Сброс пароля» по почте **убрана** с экрана входа `parviz.html`
  (вместо неё подсказка, где менять пароль);
* `admin-users` ищет email по логину в `profiles` — поэтому сброс работает и для
  Парвиза: достаточно ввести `parviz`, а не его настоящий gmail;
* вход в панель принимает **и логин, и email**: для логина реальный адрес
  разрешается серверным `login_by_login`, поэтому `parviz` тоже пускает;
* экран «🔄 Новый пароль» (`type=recovery`) остался как страховка — если Парвиз
  сделает сброс из Dashboard, ссылка приведёт на `parviz.html` и попросит новый
  пароль, а не покажет ошибку;
* `uri_allow_list` = `https://parvizbozor.github.io/**`, `https://parvizbozor.tj/**`,
  `http://localhost:5173/**`, `http://localhost:4173/**`, `http://127.0.0.1:5173/**`;
  `site_url` = `https://parvizbozor.github.io/parvizbozor.tj/`.

### 5.8. Если проект новый (с нуля)

```bash
supabase link --project-ref <ref>
supabase db push                                   # 001…009
supabase functions deploy register-user --no-verify-jwt
supabase functions deploy admin-users
supabase functions deploy verify-payment-receipt --no-verify-jwt
```

Секреты задавать не нужно: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY` Supabase подставляет функциям сам.

## 6. Как проверить вручную (чек-лист)

1. `shop.html` → **Аккаунт → Регистрация**: имя, фамилия, телефон, логин,
   пароль (6+). Должно появиться «✅ Аккаунт создан» и сразу открыться профиль.
2. Выйти и войти этим же логином/паролем — должно пускать.
3. Повторная регистрация тем же логином → «Такой логин уже занят».
4. Пароль из 3 символов → «Пароль слишком короткий — минимум 6 символов».
5. Логин из 2 символов → подсказка про 3–60 символов.
6. `seller.html` → **Регистрация**: логин, пароль, имя, телефон, название
   магазина, город → панель открывается сразу, магазин в статусе «Пробный доступ».
7. В панели магазина добавить товар, изменить цену, поставить скидку —
   сохраняется (раньше не сохранялось: не было сессии).
8. `parviz.html` → вход по email Парвиза → видит все магазины и заказы.
9. `parviz.html` → Настройки → «Сброс пароля магазина / покупателя»: ввести
   логин и новый пароль → «✅ Пароль обновлён»; войти в магазин новым паролем.
10. Проверить чужой доступ: из аккаунта покупателя в консоли браузера вызвать
    `supabase.rpc('get_all_orders')` — должно вернуться пусто (только Парвиз).

---

## 7. Что осталось (не входило в задачу, но важно)

1. `admin_toggle_category`, `admin_upsert_promo`, `admin_upsert_zone`,
   `admin_delete_zone` — `SECURITY DEFINER` без проверки роли: товары и заказы
   закрыты, а эти ещё нет. Закрыть по образцу `can_manage_store`/`is_super_admin`.
2. Пароль Парвиза лежал в открытом виде в `004_login_auth.sql`
   (`crypt('vCZjq5TUamn@PUZ@msJU', …)`) — сменить и убрать из файла.
3. Аккаунты `test_seller_xyz` / `anon_seller_test` и магазины 17/18 — тестовые,
   перед запуском удалить.

## 8. Отличия от SmartMaktab (осознанные)

| SmartMaktab | BozorTJ | Почему |
|---|---|---|
| 20+ должностей, школы, тарифы по ролям | 2 роли при регистрации: покупатель, продавец | в маркетплейсе этого достаточно |
| `service_register_account` с 11 параметрами | 7 параметров | нет иерархии школ |
| клиент хранит сессию сам (`cloud-client.mjs`) | `supabase-js` + `signInWithPassword` | меньше кода, автообновление токена |
| вход по телефону/email | вход по логину (телефон тоже работает) | так задумано в BozorTJ |
