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
| CI | `.github/workflows/` | Только ручная сборка Android (workflow_dispatch) — авто-сборка убрана |

## 🚀 Запуск

```bash
npm install
cp .env.example .env.local
npm run dev      # http://localhost:5173
```

Без ключа Supabase приложение работает в **демо-режиме** — данные хранятся в браузере, оплата эмулируяется.

### Режим онлайн (Supabase)

1. В Supabase создайте proyekt, заполните `SUPABASE_URL` и `SUPABASE_PUBLISHABLE_KEY` в `src/config.ts` (или `.env.local`).
2. Выполните миграцию: откройте `supabase/migrations/001_init.sql` → Supabase → SQL Editor → вставьте и выполните.
3. Загрузите Edge Function: `supabase/functions/verify-payment-receipt/index.ts`. Задайте секреты `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `OCR_SPACE_API_KEY` (необязательно, для OCR).
4. Регистрируйте `parvizbozor.tj@gmail.com` как главного админа (беруть из `profiles` по email `super_admin`).

### Режимы

- **DEMO**: нет ключа Supabase → данные в localStorage, покупатель/магазин/админ работают локально.
- **LIVE**: ключ настроен → все данные и оплата через Supabase.

## 🔐 Главный админ

**`parvizbozor.tj@gmail.com`** — супер-админ. Для входа и сброса пароля:
- Вход: логин `parvizbozor.tj@gmail.com` + пароль (из Supabase Auth).
- Сброс: панель **Админ Парвиз → Настройки → Сброс пароля** (отправляет ссылку на email).

## 💳 Оплата

Покупатель выбирает «Онлайн-оплата (чек банка)», перечисляет на карту магазина и присылает чек (текст или фото).
Edge Function проверяет сумму, получателя, дату и статус перевода; если всё совпало — заказ активируется, иначе идёт в «недоплата/ожидание» для Парвиза.

## 📄 Документация

- `docs/SETUP-COMPLETE.md` — настройка окружения, ключи, подпись APK, CI.
- `DESIGN.md` — проект UI/UX трёх программ.
- `marketplace-plan.md` — бизнес-модель и тарифы.

## 🔧 Продление и сборка

- Android: см. `native/android/keys/README.md` (ключа нет в репозитории — в Google Drive).
- Windows: `native/windows/package.json` → `npm run dist`.
- CI: `.github/workflows/`.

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
