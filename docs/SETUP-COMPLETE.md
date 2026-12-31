# BozorTJ — Полная инструкция: стек, сборки (APK/AAB/EXE) и переменные/секреты

> Дата: 28.12.2026. Всё взято из готовой техники **Smart Maktab** (`Смартмактаб/native/`, `.github/workflows/`) и адаптировано под BozorTJ.
> Шаг 1: собрать переменные и секреты в GitHub + Supabase, как описано ниже. Потом — команда на следующий этап работы.

---

## 1. Стек программы (языки и инструменты)

| Что | Технология | Зачем |
|---|---|---|
| Три программы BozorTJ (покупатель, панель магазина, Парвиз) | **React + TypeScript + Vite** (веб-приложение) | Одно веб-приложение на 3 экрана-программы |
| Бэкенд (база, Auth, RPC, хранение) | **Supabase** (PostgreSQL 17, Auth, REST/RPC, Edge Functions, Storage) | Без своего сервера, как в Smart Maktab |
| Android-приложение | **Java 17 + Gradle, WebView-обёртка** (как `native/android/` в Smart Maktab) | Одно код → APK и AAB для Google Play |
| Windows-программа | **Electron + electron-builder (NSIS)** (как `native/windows/` в Smart Maktab) |EXE-установщик для ПК |
| CI/CD (сборки) | **GitHub Actions** | Собирает APK/AAB/EXE на сервере GitHub |
| Хостинг веб-приложения | **GitHub Pages** (как Smart Maktab) | Продакшен-хостинг статического сайта |

**Сборки:**
- **APK** — для тестов и прямого установа.
- **AAB** — для Google Play (обязательно для Play Store).
- **EXE** — для Windows (NSIS-установщик, x64 + ia32).

---

## 2. Разрешения и требования к устройствам

### Android (шаблон: `native/android/app/src/main/AndroidManifest.xml`)
- `minSdk 24` (Android 7.0) — покрывает почти все устройства.
- `targetSdk 36`, `compileSdk 36`, Java 17.
- Разрешения (как в Smart Maktab):
  - `INTERNET` — связи с Supabase;
  - `ACCESS_NETWORK_STATE` — проверка сети;
  - `CAMERA` — фото чека оплаты и фото товаров;
  - `POST_NOTIFICATIONS` — уведомления о статусе заказа;
  - `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_DATA_SYNC` — скачивание обновлений/релиза.
- Разрешения камеры/микрофона — `required="false"` (не обязательны).
- Экран — **адаптивный, на все размеры** (WebView занимает весь экран, не фиксированная resolution).

### Windows (шаблон: `native/windows/`)
- Electron 22, electron-builder 26, **NSIS-установщик**, `oneClick: false` (пользователь выбирает где ставить).
- Пакет: `tj.bozortj.app`, архитектуры **x64 + ia32**.
- Запускает веб-приложение с GitHub Pages (URL подставляем в `native/windows/main.cjs`).

---

## 3. Переменные и секреты — WHAT, WHERE, HOW

### 3.1. Переменные для клиентского кода (в репозитории — безопасно, защита RLS)

Файл: **`src/config.ts`** (создаём) — или подставляем в `cloud-config.mjs` по образцу Smart Maktab.

| Переменная | Значение | Откуда брать (Supabase: Project Settings → API) |
|---|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` | Кнопка/строка **«Project URL»** в разделе **API** |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` | Строка **«anon key»** в разделе **API** |

> Это публичные ключи: в код их можно класть. Доступ на стороне базы защищается политиками (RLS), как в Smart Maktab.

### 3.2. Секреты Edge Functions — в Supabase Dashboard (НИКОГДА в Git, НИКОГДА в клиент)

**Где:** Supabase → sidebar **«Edge Functions»** → вкладка **«Secrets»** → кнопка **«New secret»**.

| Secret | Зачем | Откуда брать |
|---|---|---|
| `SUPABASE_URL` | Звонки функции обратно в RPC | То же Project URL (3.1) |
| `SUPABASE_SERVICE_ROLE_KEY` | Внутренние вызовы с правами сервера | Раздел **API** → строка **«service_role key»** (показывается один раз — сразу скопируйте) |
| `OCR_SPACE_API_KEY` | Распознавание чеков OCR (по желанию) | Регистрация на **ocr.space** → Dashboard → API key |

> Если OCR пока не нужен — секрет можно не создавать, функция будет работать без авто-распознавания (проверка чека админом/продавцом вручную).

### 3.3. Секрет Auth (Supabase)
- `JWT_SECRET` — в **Project Settings → Auth → Providers → JWT** (Supabase управляет сам; просто знайте, что он есть). Пароли/ключ не вносятся в Git.

### 3.4. Секреты GitHub Actions — Android-подпись (APK/AAB)

**Файл подписи НЕ в репозитории** — он в **Google Drive** (архив с ключом + реквизитами):

📦 **Скачать архив:** https://drive.google.com/file/d/1MfRztj_kEohuCS53eBPQLM-_nCniUNxu/view?usp=drivesdk

Архив в таком строении, как у Smart Maktab — папка `BozorTJ_Android_Release_Key\`:
- `bozortj-release.p12` (основной keystore, PKCS12)
- `bozortj-release.cer` (сертификат)
- `ANDROID_KEYSTORE_BASE64.txt` (keystore в base64)
- `ANDROID_CERT_SHA256.txt` (SHA-256 сертификата)

| Параметр | Значение |
|---|---|
| Alias | `bozortj` |
| Store password | `bozortj123` |
| Key password | `bozortj123` |
| SHA-256 сертификата (ключ v2, PKCS12) | `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` |

**Где:** GitHub → репозиторий → **«Settings」** → **«Secrets and variables」** → **«Actions」** → **«New repository secret」**.

| Secret / Variable | Зачем | Значение |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | Сам keystore (PKCS12), base64 (secret) | `base64 -w0 bozortj-release.p12` из архива |
| `ANDROID_KEYSTORE_PASSWORD` | Пароль keystore (secret) | `bozortj123` |
| `ANDROID_KEY_ALIAS` | Имя ключа (secret) | `bozortj` |
| `ANDROID_KEY_PASSWORD` | Пароль ключа (secret) | `bozortj123` |
| `ANDROID_CERT_SHA256` | **Variable** (не secret) — для проверки подписи | `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` |

> ⚠️ **Файл подписи — это цифровое ождество приложения.** Не показывайте архив, ключ и пароли никому. Не кладите ключ в открытый репозиторий. Для Google Play с этого ключа делается **upload key** — Play Console спросит его при первом отправлении AAB.

### 3.5. Секреты Windows-подписи (EXE)

**Где:** тоже GitHub → Settings → Secrets and variables → Actions.

| Variable (в workflow, можно public) | Secret | Зачем |
|---|---|---|
| `WINDOWS_SIGNING_MODE` | — | `pfx` или `azure` |
| — | `WIN_CSC_LINK` | PFX-код, base64 (режим pfx) |
| — | `WIN_CSC_KEY_PASSWORD` | Пароль PFX |
| — | `WINDOWS_SIGN_PUBLISHER` | Название издателя, например `BozorTJ` |
| (в azure-режиме) | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `WINDOWS_SIGN_ENDPOINT`, `WINDOWS_SIGN_ACCOUNT`, `WINDOWS_SIGN_PROFILE` | Azure-подпись |

> Режим **pfx** проще стартовать: возьмите доверенный PFX-файл, положите base64 в `WIN_CSC_LINK`.

### 3.6. Переменные сборки (в workflow — вводятся при запуске или в Variables)

| Переменная | Пример | Зачем |
|---|---|---|
| `BOZOR_RELEASE_VERSION` | `1.0` | Версия X.Y.Z |
| `BOZOR_ANDROID_VERSION_CODE` | `1` | versionCode (для Play каждый релиз — больше предыдущего) |
| `BOZOR_FORMAT` | `APK` или `AAB` | Собираем APK или AAB |

### 3.7. Локальная разработка (НЕ в Git)
- `supabase/config.toml` — локальные порты (API 54321, БД 54322), signup выключен, email-подтверждение включено.
- `.env` для `supabase` CLI (только локально): `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`.

---

## 4. Какой файл получает какую переменную (список файлов в архиве)

| Файл | Что в нём | Переменные/секреты |
|---|---|---|
| `docs/SETUP-COMPLETE.md` | Эта инструкция | — |
| `src/config.ts` | Конфиг клиента Supabase | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (публичные) |
| `.env.example` | Пример локального конфига | показывает переменные, но сами не хранит секреты |
| `.github/workflows/bozortj-signed-release.yml` | CI-сборка APK/AAB | Secrets: `ANDROID_KEYSTORE_*`; Variables: `ANDROID_CERT_SHA256`, `BOZOR_*` |
| `native/android/app/src/main/AndroidManifest.xml` | Разрешения Android | — |
| `native/android/app/build.gradle` | Сборка Android; проверка переменных | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `BOZOR_RELEASE_VERSION`, `BOZOR_ANDROID_VERSION_CODE`, подпись |
| `native/android/keys/README.md` | Куда лежит файл подписи + реквизиты | Google Drive + secret-инструкция |
| `native/android/keys/make_keystore.py` | Скрипт-генератор ключа (если нужен новый) | — |
| `native/android/gradle.properties` | Локальный конфиг Gradle | `SUPABASE_URL=`, `SUPABASE_PUBLISHABLE_KEY=` (локально) |
| `native/android/settings.gradle` | Подключение Android-plugins | — |
| `native/windows/main.cjs` | Электрон-обёртка, загрузка сайта | URL GitHub Pages (режиссерский, не секрет) |
| `native/windows/builder.cjs` | Настройки EXE-сборки | `BOZOR_RELEASE_VERSION`, `WINDOWS_SIGNING_MODE` + Windows-секреты |
| `native/windows/package.json` | Пакет Electron | — |

---

## 5. Пошаговое настроечное в GitHub (кнопки)

1. **Supabase** — создать новый проект BozorTJ → Project Settings → **API**:
   - скопировать **Project URL** и **anon key** → в `src/config.ts` (код).
   - скопировать **service_role key** → Secret Edge Functions.
2. **Supabase → Edge Functions → Secrets → New secret**:
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, (`OCR_SPACE_API_KEY` — по желанию).
3. **Файл подписи скачайте из Google Drive** (https://drive.google.com/file/d/1MfRztj_kEohuCS53eBPQLM-_nCniUNxu/view?usp=drivesdk) →
   вычислите base64: `base64 -w0 bozortj-release.jks` →
   **GitHub → Settings → Secrets and variables → Actions → New repository secret**:
   - `ANDROID_KEYSTORE_BASE64` = base64 из архива
   - `ANDROID_KEYSTORE_PASSWORD` = `bozortj123`
   - `ANDROID_KEY_ALIAS` = `bozortj`
   - `ANDROID_KEY_PASSWORD` = `bozortj123`
   - **New repository variable**: `ANDROID_CERT_SHA256` = `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` (актуальный ключ v2; старое значение `f6b6…1fde` — сломанный первый ключ, его больше не используем).
4. **Windows (по желанию)**: секреты `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `WINDOWS_SIGN_PUBLISHER` + variable `WINDOWS_SIGNING_MODE=pfx`.
5. **Запуск сборки**: GitHub → **Actions** → workflow **«BozorTJ — Android APK/AAB»** → **Run workflow** → выбрать формат (APK/AAB), ввести `BOZOR_RELEASE_VERSION` и `BOZOR_ANDROID_VERSION_CODE`.

---

## 6. Проверка: что должно сработать

- В Android-манифесте — все разрешения из п.2.
- `build.gradle` не пропустит сборку без `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` и подписных секретов (как в Smart Maktab); keystore подается через secret `ANDROID_KEYSTORE_BASE64`.
- После первого прогона Actions — в **Artifacts** лежит подписанный APK/AAB.
- Windows: `npm run dist` в `native/windows/` → `release/` с EXE.
