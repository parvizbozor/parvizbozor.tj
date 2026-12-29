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

Проверка: `npm run test:registration` — 66 автоматических проверок (без интернета,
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
| `scripts/test-registration.mjs`, `package.json` | `npm run test:registration` — 66 проверок |
| `supabase/functions/verify-payment-receipt/index.ts` | исправлено невалидное регулярное выражение |

Старые миграции 002–006 **не удалены**: они уже применены к проекту, и их
повторный запуск ничего не ломает. Но новый клиент их RPC не использует.

---

## 5. Как включить (эти шаги я не могу сделать за вас)

Сервер Supabase из песочницы недоступен, поэтому код готов, а развернуть его
нужно один раз руками.

### 5.1. Применить миграцию

Вариант A (SQL Editor, без установки чего-либо):

1. Supabase → **SQL Editor** → **New query**.
2. Вставить целиком `supabase/migrations/007_registration_service.sql` → **Run**.
3. Внизу должно быть `has_service_register_account = true`, `has_is_super_admin = true`,
   `has_profiles_login = true`.

Вариант B (CLI):

```bash
supabase link --project-ref frqsaojckmhfwfxgaxfr
supabase db push
```

### 5.2. Развернуть Edge Functions

```bash
supabase login                                   # один раз, откроет браузер
supabase link --project-ref frqsaojckmhfwfxgaxfr
supabase functions deploy register-user --no-verify-jwt
supabase functions deploy admin-users
supabase functions deploy verify-payment-receipt --no-verify-jwt
```

Секреты задавать не нужно: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` и
`SUPABASE_ANON_KEY` Supabase подставляет функциям сам. Если проект старый и
ключ называется по-новому — добавьте секрет `SUPABASE_SECRET_KEY`
(Edge Functions → Secrets).

### 5.3. Проверить, что функция жива

Открыть в браузере:

```
https://frqsaojckmhfwfxgaxfr.supabase.co/functions/v1/register-user
```

Должно вернуться `{"ok":true,"service":"register-user","domain":"bozortj.local"}`.
Если вернулось `{"code":401,"message":"Missing authorization header"}` — функция
развёрнута с проверкой JWT: переразверните с `--no-verify-jwt`.

### 5.4. Аккаунт Парвиза

1. Supabase → **Authentication → Users**: если
   `parvizbozor.tj@gmail.com` есть — нажмите на него и **Reset password**
   (или удалите и создайте заново через **Add user** с галочкой
   *Auto Confirm User*).
2. Роль `super_admin` выдаётся автоматически: триггер из `007` присваивает её
   этому email, а если профиль уже был — `007` обновил его.
3. Вход: `parviz.html` → email `parvizbozor.tj@gmail.com` + пароль.

### 5.5. Старые «сломанные» аккаунты

Аккаунты, созданные прежней SQL-функцией, GoTrue не видит. Найдите их:

```sql
select u.id, u.email, u.created_at
  from auth.users u
 where not exists (select 1 from auth.identities i where i.user_id = u.id)
 order by u.created_at desc;
```

Их проще удалить (Authentication → Users → Delete user) и зарегистрировать
заново — уже нормально, через форму. Данные магазина при этом остаются в
`public.stores` (удаляется только аккаунт).

### 5.6. Клиент

```bash
npm install
npm run build      # собрать dist/ и выложить, как раньше
```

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

1. **`update_order_status`, `upsert_payment_card`, `delete_payment_card`,
   `admin_update_store`, `admin_add_store`, `admin_toggle_category`,
   `admin_upsert_promo/zone`, `admin_set_profile_role`** — `SECURITY DEFINER`
   без проверки владельца. Товары (`upsert_product`, `delete_product`,
   `toggle_product`, `stock_delta`) уже закрыты проверкой
   `can_manage_store`; остальные стоит закрыть по тому же образцу.
2. `get_buyer_orders(p_email)` принимает любой email — заказы покупателя можно
   прочитать, зная адрес. Лучше перевести на `auth.uid()`.
3. Пароль Парвиза когда-то лежал в открытом виде в миграции
   `004_login_auth.sql` (`crypt('vCZjq5TUamn@PUZ@msJU', …)`). Смените его и
   уберите из репозитория (файл можно оставить, но пароль в нём — нет).
4. В `README-CONTINUE.md`/`README.md` описан старый способ регистрации
   (секция обновлена, но текст архива остался).

---

## 8. Отличия от SmartMaktab (осознанные)

| SmartMaktab | BozorTJ | Почему |
|---|---|---|
| 20+ должностей, школы, тарифы по ролям | 2 роли при регистрации: покупатель, продавец | в маркетплейсе этого достаточно |
| `service_register_account` с 11 параметрами | 7 параметров | нет иерархии школ |
| клиент хранит сессию сам (`cloud-client.mjs`) | `supabase-js` + `signInWithPassword` | меньше кода, автообновление токена |
| вход по телефону/email | вход по логину (телефон тоже работает) | так задумано в BozorTJ |
