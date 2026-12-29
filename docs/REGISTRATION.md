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
| `010_password_reset.sql` | `profiles.contact_email` (настоящая почта для сброса) + таблица заявок `password_reset_requests` с RLS (видит только `super_admin`) |
| `011_table_grants.sql` | **главная причина «не работает»**: выданы права на таблицы ролям `anon`/`authenticated`/`service_role` (до этого PostgREST отдавал 403 `permission denied`, и приложение уходило в демо-режим) |
| `012_rls_no_recursion.sql` | `my_role()` / `my_store_id()` (`SECURITY DEFINER`) и переписанные политики — убрана ошибка `500 infinite recursion detected in policy for relation "profiles"` |
| `013_branches.sql` | филиалы (`stores.parent_id`, `is_branch`), адрес и координаты филиала, склад по филиалам (`product_stock`, `stock_moves`), ближайшие филиалы `nearest_branches()` |
| `014_catalog_tree.sql` | подкатегории (`categories.parent_slug`) и свои категории магазина (`store_categories` с RLS) |
| `016_profiles_safe_update.sql` | колоночные права: `authenticated` может менять только имя/телефон/город/почту — роль и магазин недоступны |
| `017_branch_ops.sql` | сеть магазинов (`can_manage_store` + `get_my_chain`), склад по филиалам (`set_branch_stock`, `stock_delta_branch`, `get_chain_stock`, `get_chain_stock_moves`), флаги сети, `service_create_branch` (только service_role), бакет `product-images` с политиками по папке магазина |
| `018_buyer_branches.sql` | заказ покупателя в конкретный филиал (`create_branch_order`: проверка остатка филиала, списание, движение склада), заказы всей сети (`in_my_chain`, политика «orders read seller», `get_chain_orders`), видимость филиалов по флагам головного магазина в `nearest_branches` |
| `019_admin_platform.sql` | админка Парвиза: тарифы (`admin_save_plan`, колонки `days/features/limits/badge`), оплаты продавцов (`seller_payments`, `admin_seller_payments`, `admin_review_seller_payment`, `admin_grant_access`), автопауза (`run_store_autopause` + задача `pg_cron` `bozortj_store_autopause`), каталог (`admin_save_category`, `admin_delete_category`), категории продавца (`seller_save_category`, `seller_delete_category`, `seller_hide_category`) |
| `020_payments_subscriptions.sql` | платежи и подписки: реквизиты (`payment_cards`, `admin_save_payment_card`, `admin_delete_payment_card`), чеки продавца через `seller_submit_payment` с автопроверкой и защитой от дублей, решения `approve/underpay/reject/wait` в `admin_review_seller_payment`, история подписок (`store_subscriptions`, `my_subscriptions`), уведомления (`notifications`, `push_store_notification`, `push_admin_notification`, `my_notifications`, `mark_notifications_read`), напоминания `run_plan_expiring_notices` + cron `bozortj_plan_expiring` |
| `—` | оформление этапа 7: `src/sea-theme.css` (морская тема, день/ночь, мобильные правила), `src/icons.tsx` (SVG-иконки меню), `src/components/theme-toggle.tsx` (кнопка «День / Ночь» в панелях продавца и Парвиза) |
| `—` | этап 9: `src/icons.tsx` (50+ SVG-иконок вместо эмодзи, ключи остались эмодзи), плавные переходы в `src/shop-sea.css`, нижняя шторка адреса без сжатия (`max-height: min(92dvh, 820px)`), подсказка «Похоже, это он» из справочника в `src/components/location-sheet.tsx` |
| `—` | оформление этапа 8 (покупатель 1:1 по макету): `src/shop-sea.css` — фон «глубокая вода», hero-карусель на 3 слайда с автопрокруткой 5 с, полоска точек, `.four-sea`, стеклянные карточки с круглой «+» (`.add-sea`), полоса до бесплатной доставки (`.free-line`/`.bar-sea`), капсула-навигация с ползунком (`.nav-ind`), дневная «пена» и ночная вода |
| `021_seller_store_autocreate.sql` | **«магазин недоступен / пустые тариф и настройки»**: `seller_ensure_store` (магазин создаётся сам для вошедшего продавца — с названием из регистрации и выбранным тарифом; пробный = 14 дней), `seller_update_store` (название, телефон, адрес и время работы реально пишутся в `stores`), у нового магазина сразу заполнен `paid_until`, у `stores` появилось поле `work_hours` |
| `015_profile_self.sql` | `profiles.city`, уникальность логина без учёта регистра, RPC `update_my_profile()` (правит только свою строку), политика `profiles update own` |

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
| `admin-users` | ACTIVE, **v4** (плюс `list_users`, `pending_requests`, `set_contact_email`, автозакрытие заявок) | `true` (только по токену) |
| `password-reset` | ACTIVE, **v2** (кнопка «Забыли пароль?»: письмо через `/auth/v1/recover` или заявка владельцу) | `false` (кнопку жмёт ещё не вошедший человек) |
| `verify-payment-receipt` | ACTIVE, v3 (исправлена регулярка `:?+`, из-за которой модуль не загружался) | `false` |
| `change-login` | ACTIVE, **v1** (смена СВОЕГО логина: проверяет токен, меняет email через Admin API, правит `profiles.login`) | `false` (JWT проверяется внутри функции) |
| `branch-user` | ACTIVE, **v1** (продавец создаёт филиал: аккаунт через Admin API + магазин через RPC `service_create_branch`, откат аккаунта при сбое) | `false` (JWT проверяется внутри функции) |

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

### 5.7. Окно входа со кнопкой «Забыли пароль?» (как в SmartMaktab)

Окно входа переделано по образцу SmartMaktab (`admin/index.html`): эмблема, бейдж,
поле пароля с «глазиком», предупреждение про кириллицу и **две кнопки** —
«Войти» и «🔑 Забыли пароль?» рядом.

Как это работает:

| Шаг | Что происходит |
|---|---|
| 1 | Человек жмёт «🔑 Забыли пароль?» и вводит **логин** (или почту, если привязана) |
| 2 | Edge Function `password-reset` находит аккаунт и решает, есть ли у него **настоящая** почта |
| 3а | Почта есть → Supabase Auth (`POST /auth/v1/recover`) присылает письмо со ссылкой; по ней открывается экран **«Новый пароль»** и человек сам задаёт пароль |
| 3б | Почты нет (у магазинов она синтетическая `<логин>@bozortj.local`) → в базу пишется **заявка**, Парвиз видит её в **Настройки → «👥 Пользователи»** и выдаёт пароль кнопкой **«🔑 Новый пароль»** |
| 4 | Как только пароль выдан — заявка автоматически закрывается |

Никто не упирается в тупик «письмо не пришло»: если почтовый лимит Supabase
сработал (2 письма в час), функция **сама** превращает запрос в заявку владельцу
и честно пишет об этом на экране.

**Как включить письма для магазинов и покупателей.** Сейчас у аккаунтов нет
настоящей почты — email в Auth синтетический, потому что вход идёт по логину.
Два пути:

* панель: **Настройки → «👥 Пользователи» → колонка «Почта для сброса» → ✉️** —
  вписать gmail/почту человека. После этого «Забыли пароль?» пришлёт ему ссылку;
* при регистрации можно будет собирать почту (следующий шаг) — поле
  `profiles.contact_email` уже готово.

**Про отправку писем.** Письма шлёт сам Supabase Auth. Встроенная почта Supabase
бесплатно доставляет только на адреса участников проекта (то есть на
`parvizbozor.tj@gmail.com`) и не чаще 2 писем в час — это ограничение Supabase, не
кода. Чтобы письма уходили любому магазину, включите свой SMTP:
Supabase → **Authentication → Emails → SMTP Settings** → Gmail
(`smtp.gmail.com`, порт `465`, логин `parvizbozor.tj@gmail.com`,
пароль — «пароль приложения» Google, не обычный). После этого письма идут
с лимитом ~500 в день.

### 5.7.1. Пароли: кто и как меняет

| Кто | Как меняет пароль |
|---|---|
| **Любой аккаунт с почтой** | Окно входа → **«🔑 Забыли пароль?»** → письмо со ссылкой → экран «Новый пароль» |
| **Любой аккаунт без почты** | «🔑 Забыли пароль?» → заявка → Парвиз: **Настройки → «👥 Пользователи» → «🔑 Новый пароль»**; пароль (временный `BZ-XXXX-XXXX` или свой) показывается сразу на экране |
| Парвиз (свой) | Панель → **Настройки → «🔑 Мой пароль»** (почта не нужна), либо на экране входа через «Забыли пароль?» (у него почта настоящая) |
| Парвиз (забыл совсем, войти не может) | Supabase → **Authentication → Users → Reset password**; ссылка откроет `parviz.html` с экраном «Новый пароль» |
| Продавец (окно входа магазина) | То же самое: на `seller.html` рядом с «Войти» есть «🔑 Забыли пароль?» |

Настройки Auth: `uri_allow_list` = `https://parvizbozor.github.io/**`,
`https://parvizbozor.tj/**`, `http://localhost:5173/**`, `http://localhost:4173/**`,
`http://127.0.0.1:5173/**`; `site_url` = `https://parvizbozor.github.io/parvizbozor.tj/`.
Ссылка из письма возвращает на нужную страницу (`parviz.html`, `seller.html`,
`shop.html`) — это ограничено белым списком в `password-reset/core.ts`.

### 5.7.2. Найдена ещё одна причина «не работает»: права на таблицы и RLS

На проекте был включён RLS и написаны политики, но у ролей **не было прав на
сами таблицы**:

```
has_table_privilege('anon','profiles','SELECT')         -> false
has_table_privilege('authenticated','profiles','SELECT') -> false
has_table_privilege('service_role','profiles','SELECT')  -> false
```

Postgres проверяет GRANT раньше RLS, поэтому PostgREST отвечал
`403 permission denied for table profiles`, клиент `src/store.ts` молча уходил
в демо-режим (данные из localStorage), а Edge Functions не могли прочитать профиль.

После выдачи прав (`011_table_grants.sql`) вылезла вторая проблема — политики на
`profiles` подзапрашивали сами `profiles`, и Postgres отдавал
`500 infinite recursion detected in policy for relation "profiles"`.
Она решена в `012_rls_no_recursion.sql`: роль и магазин текущего пользователя
теперь берутся из `SECURITY DEFINER`-функций `public.my_role()` и
`public.my_store_id()`, а политики обращаются к ним.

Проверка после исправления (анонимный клиент, как у покупателя):

```
GET /rest/v1/stores  -> 200, реальные магазины из базы
GET /rest/v1/products -> 200, реальные товары
GET /rest/v1/promos   -> 200, SALE10
```

До исправления на этих запросах витрина показывала демо-товары из `data.ts`.

### 5.8. Если проект новый (с нуля)

```bash
supabase link --project-ref <ref>
supabase db push                                   # 001…012
supabase functions deploy register-user --no-verify-jwt
supabase functions deploy admin-users
supabase functions deploy password-reset --no-verify-jwt
supabase functions deploy verify-payment-receipt --no-verify-jwt
```

Секреты задавать не нужно: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY` Supabase подставляет функциям сам.

### 5.9. «Магазин недоступен», «Мой тариф» и «Настройки» пустые — причина и что сделано

Проверено на живой базе (`frqsaojckmhfwfxgaxfr`, 29.12.2026): сами функции работают —
`service_register_account`, `get_my_chain`, `upsert_product`, `set_branch_stock`,
`admin_update_store` от имени `authenticated` отвечали успешно. Пустыми экраны были
потому, что у аккаунта, под которым открывали панель, **не было магазина**
(например, вход аккаунтом владельца платформы или регистрация, где магазин не создался):
`get_my_chain()` возвращал 0 строк, `selectedStore` в панели оставался пустым — и разделы
«Мой тариф», «Настройки», «Товары», «Филиалы» просто не рендерились. А товар не сохранялся,
потому что форма требовала остаток «хотя бы в одном филиале», а филиалов не было.

Что сделано:

1. **Магазин создаётся сам.** В панели вместо пустых разделов появился экран
   «У аккаунта пока нет магазина»: название, город, тариф → `seller_ensure_store`.
   Магазин сразу появляется в списке Парвиза (`parviz.html` → Магазины), с тарифом и
   датой окончания доступа.
2. **Тариф выбирается при регистрации** (Пробный 0 · Месяц 149 · 3 месяца 399 · Год 1490).
   Название и тариф запоминаются в браузере (`bozortj.pending_store`) и досоздаются при
   первом входе, если сервер не успел создать магазин.
3. **У нового магазина есть дата доступа**: пробный — 14 дней, платный — 3 дня на отправку
   чека. Поэтому «Мой тариф» показывает срок и остаток дней, а не «дата не указана».
4. **Настройки сохраняются в базу**: `seller_update_store` пишет название, телефон, адрес и
   время работы (`stores.work_hours`); блок-заглушка «данные живут в браузере» убран,
   вместо него — «Статус магазина» (номер, тариф, доступ до, дата открытия).
5. **Товар сохраняется честно**: форма ждёт ответ сервера, показывает текст ошибки, а тост
   «Товар добавлен» появляется только после успешного сохранения.
6. **Филиал создаётся**: `branch-user` падал с `no_store`, потому что у аккаунта не было
   магазина. Теперь магазин есть — филиал создаётся, и кнопка объясняет причину, если нет.

Чек-лист проверки:

1. `seller.html` → Регистрация → название «Тест», тариф «Месяц» → панель открылась, магазин есть.
2. `parviz.html` → Магазины → новый магазин «Тест» в списке, тариф `month`, доступ «Пробный».
3. `seller.html` → «Мой тариф» → срок и «осталось N дн.»; «Настройки» → адрес и часы → Сохранить
   → перезагрузить страницу → данные на месте.
4. «Товары» → «＋ Добавить товар» → цена, остаток в филиале → товар появился в списке.
5. «Филиалы» → «＋ Добавить филиал» → логин/пароль → филиал в сети.

---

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
