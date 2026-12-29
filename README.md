# 🛒 BozorTJ — универсальный маркетплейс

**BozorTJ** — это одна программа, в которой работают сразу три программы:

- **📱 BozorTJ · покупатель** — каталог магазинов и услуг, корзина, оформление заказа, оплата банковским переводом с проверкой чека.
- **🏪 Панель магазина** — продавец добавляет товары, фото, скидки, промокоды, принимает и ведёт заказы своего филиала.
- **👑 Админ Парвиз** — владелец платформы: одобряет заявки, выдаёт доступы, ведёт подписки/оплаты магазинов, проверяет чеки (включая недоплату), управляет категориями.

Стек: **React 19 + TypeScript + Vite** (одной build-сборкой), **Supabase** (Postgres, Auth, Edge Functions), **Android WebView-wrapper** (APK/AAB), **Windows Electron** (EXE).

---

## 🔗 Три прямые ссылки на программы

Одна сборка, три программы — каждая открывается по своей прямой ссылке (хэш-роутинг):

| Программа | Ссылка |
|---|---|
| 📱 **BozorTJ · покупатель** | `/#shop` |
| 🏪 **Панель магазина** | `/#seller` |
| 👑 **Админ Парвиз** | `/#parviz` |

Локально (dev-сервер): `http://localhost:5173/#shop`, `http://localhost:5173/#seller`, `http://localhost:5173/#parviz`.
После деплой на любой хостинг (Netlify, Vercel,静态-хостинг) те же хэши работают: `https://your-host/#shop` и т.д.

---

## 📦 Что внутри

| Часть | Путь | Что делает |
|---|---|---|
| Клиент | `src/` | Три программы в одном приложении (покупатель / магазин / админ) |
| Клиент Supabase | `src/lib/supabase.ts` | Конфигурация клиента, `rpc`/`select`/`invokeFunction` |
| Слой данных | `src/store.ts` | Один API для демо-режима (localStorage) и live-режима (Supabase) |
| Схема БД | `supabase/migrations/001_init.sql` | Все таблицы, RLS, RPC-функции, триггеры, сид-данные |
| Edge Function | `supabase/functions/verify-payment-receipt/` | ОCR чека + проверка суммы/карты/статуса → авто-активация |
| Настройки | `src/config.ts` | `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / `IS_LIVE_MODE` |
| Android | `native/android/` | WebView-wrapper (Manifest, build.gradle, keys) |
| Windows | `native/windows/` | Electron + electron-builder (NSIS) |
| CI | `.github/workflows/` | Ручные сборки: Android APK/AAB и Windows EXE → Releases (`docs/BUILD-APPS.md`) |

## 🚀 Запуск

```bash
npm install
cp .env.example .env.local
npm run dev      # http://localhost:5173
```

Без ключа Supabase приложение работает в **демо-режиме** — данные хранятся в браузере, оплата эмулируяется.

### Режим онлайн (Supabase)

1. В Supabase создайте proyekt, заполните `SUPABASE_URL` и `SUPABASE_PUBLISHABLE_KEY` в `src/config.ts` (или `.env.local`).
2. Выполните миграции по порядку в Supabase → **SQL Editor**:
   `001_init.sql`, `002_auth.sql`, `003_seed.sql`, `004_login_auth.sql`,
   `005_login_auth_fix.sql`, `006_login_auth_fix.sql`, **`007_registration_service.sql`**.
   (`007` обязательно — без неё регистрация не работает.)
3. Разверните Edge Functions (флаги JWT уже прописаны в `supabase/config.toml`):
   ```bash
   supabase link --project-ref <ваш-project-ref>
   supabase functions deploy register-user --no-verify-jwt
   supabase functions deploy admin-users
   supabase functions deploy verify-payment-receipt --no-verify-jwt
   ```
   Секреты `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` Supabase подставляет сам;
   `OCR_SPACE_API_KEY` — по желанию (распознавание чеков).
4. Войдите в `parviz.html` под `parvizbozor.tj@gmail.com` (аккаунт создайте в
   Supabase → Authentication → Users). Роль `super_admin` присваивается
   автоматически по email — триггером из миграции `007`.

### Регистрация и вход

- Покупатель и продавец регистрируются **по логину** (можно по номеру телефона,
  например `+992 90 123-45-67` → логин `901234567`), пароль от 6 символов.
- Внутри Supabase Auth логин превращается в служебный адрес
  `<логин>@bozortj.local` — пользователь его не видит.
- Аккаунт создаёт Edge Function `register-user` через официальный Admin API
  Supabase (та же схема, что в проекте **SmartMaktab**). Прямая запись в
  `auth.users` больше не используется — именно она ломала вход.
- Продавцу при регистрации сразу создаётся магазин с пробным доступом.
- Пароль забывшего покупателя/магазина меняет Парвиз в своей панели
  (Настройки → «Сброс пароля магазина / покупателя») — это делает Edge Function
  `admin-users` и только для `super_admin`.

Полная инструкция, список исправленных причин и чек-лист проверки —
[`docs/REGISTRATION.md`](docs/REGISTRATION.md).

### Тесты

```bash
npm run test:registration   # 770 проверок логики, интерфейсов и сборок без интернета
npm run build               # сборка
```

### Режимы

- **DEMO**: нет ключа Supabase → данные в localStorage, покупатель/магазин/админ работают локально.
- **LIVE**: ключ настроен → все данные и оплата через Supabase.

## 🔐 Главный админ

**`parvizbozor.tj@gmail.com`** — супер-админ (роль выдаётся автоматически по email).
Для входа и сброса пароля:
- Вход: `parviz.html` → email `parvizbozor.tj@gmail.com` + пароль из Supabase Auth.
- Сброс: панель **Админ Парвиз → Настройки → Сброс пароля** (письмо на email)
  или Supabase → Authentication → Users → Reset password.
- Пароль магазина/покупателя (по логину) меняется там же — Настройки →
  «Сброс пароля магазина / покупателя».

## ⚡ Гибридный режим (как в kitobkhona)

- Программа помнит, кем вы её открывали: выбор делается **один раз**, дальше
  `index.html` сам открывает `shop.html` или `seller.html` (кнопка «Сменить программу» рядом).
- Панель Парвиза на стартовом экране не показывается: `parviz.html`,
  `index.html?admin=1` или пять быстрых нажатий по логотипу.
- Данные (категории, магазины, товары, заказы) кэшируются в `localStorage`
  (`src/lib/cache.ts`, режим «показываем кэш — проверяем сервер в фоне»):
  второй запуск рисуется мгновенно, а изменения подтягиваются сами и экран
  тихо перерисовывается по событию `bozortj:cache-updated`.
- Кэш разделён по программам (покупатель / магазин / Парвиз), чистится при
  выходе из аккаунта и после изменений (товар, склад, категория, магазин).
- В приложении Windows и Android работает тот же кэш: сайт один и тот же.

## 🔔 Разрешения Android

- **Фото** — спрашиваем доступ к галерее (`READ_MEDIA_IMAGES` / `READ_EXTERNAL_STORAGE`),
  на Android 13+ используется системный выбор фото.
- **Скачивание** — файл качается через `DownloadManager`, прогресс виден в шторке;
  для этого создаются каналы уведомлений `bozortj_downloads` и `bozortj_info`.
- Камера, микрофон и геолокация не запрашиваются.

## 🖼️ Фото товаров

- Продавец загружает **только файл**: ссылки на сторонние картинки не используются.
- Перед загрузкой фото сжимается в браузере (`src/lib/image.ts`): ≈1000 px по длинной
  стороне, ≈110 КБ, webp с запасным jpeg — Storage не забивается.
- Удаление товара удаляет и его фото из бакета `product-images`
  (`delete_product` → `delete_files_by_urls`).
- Готовая **коллекция фото** лежит в репозитории: `public/catalog/*.webp`
  (10 картинок, ~108 КБ на всю подборку) + список и теги в `src/lib/photo-library.ts`.
  В форме товара — кнопка «🗂 Выбрать из коллекции фото» с поиском по словам.
  Новое фото: положить `*.webp` в `public/catalog` и добавить строку в `PHOTO_LIBRARY`.
- Чек об оплате тарифа — тоже фото: бакет `payment-receipts`, сжатие ≈1400 px / ≈200 КБ.

## 💳 Оплата

Покупатель выбирает «Онлайн-оплата (чек банка)», перечисляет на карту магазина и присылает чек (текст или фото).
Edge Function проверяет сумму, получателя, дату и статус перевода; если всё совпало — заказ активируется, иначе идёт в «недоплата/ожидание» для Парвиза.

## 📄 Документация

- `docs/SETUP-COMPLETE.md` — настройка окружения, ключи, подпись APK, CI.
- `DESIGN.md` — проект UI/UX трёх программ.
- `marketplace-plan.md` — бизнес-модель и тарифы.

## 📲 Скачать программы

| Программа | Где взять |
|---|---|
| 🖥️ **Windows (EXE)** | [Скачать BozorTJ-Setup.exe](https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe) — универсальный установщик (64 и 32 бита) |
| 📱 **Android (APK)** | Actions → «BozorTJ — Android APK/AAB» → артефакт `BozorTJ-<версия>-BOTH-signed` (или Releases, тег `android-v*`). Один раз нужно обновить ключ подписи — см. `native/android/keys/README.md` |
| 🏬 **Google Play (AAB)** | файл `.aab` из той же сборки → Play Console |

Внутри панели магазина кнопка скачивания EXE уже есть:
**Настройки → «Программа для компьютера»**.

## 🔧 Продление и сборка

Подробно — `docs/BUILD-APPS.md`. Коротко:

- **Android APK/AAB:** Actions → «BozorTJ — Android APK/AAB» (формат `APK`/`AAB`/`BOTH`).
  Ключ подписи не в репозитории — в Google Drive (`native/android/keys/README.md`),
  на CI подаётся секретом `ANDROID_KEYSTORE_BASE64` и сверяется по SHA-256 сертификата.
- **Windows EXE:** Actions → «BozorTJ — Windows EXE в Releases» (версия `X.Y.Z`).
  Сборка публикуется в Releases тегом `windows-vX.Y.Z`; постоянная ссылка —
  `releases/latest/download/BozorTJ-Setup.exe`.
- Локально: `cd native/windows && BOZOR_RELEASE_VERSION=1.0.0 npm run dist`.

## 🌐 Хостинг (ручной деплой)

Авто-сборка и авто-деплой убраны — сборка и развертывание делаются **ручно**.

Сборка:
```bash
npm run build      # dist/ ready
```

Деплой на любой статический хостинг (Netlify, Vercel, GitHub Pages, объектное хранение):
- Загружаем папку `dist/`.
- Настройки: **SPA / филд-роутинг** — все пути отдавать `index.html` (чтобы хэш-роутинг и переоткрытие ссылок работали).

Ссылки на программы после деплой (заменить `https://your-host` на свой):
- 📱 Покупатель: `https://your-host/#shop`
- 🏪 Панель магазина: `https://your-host/#seller`
- 👑 Админ Парвиз: `https://your-host/#parviz`

## 📁 Скриншоты

Приложение занимает один экран — для каждого из трёх ракурсов есть свой вид.
