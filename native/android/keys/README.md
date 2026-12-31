# Файл подписи BozorTJ (Android) — где лежит и как подключить

**Файл подписи НЕ хранится в репозитории.** Он лежит в закрытом архиве на **Google Drive**:

📦 **Актуальный архив (v2, PKCS12):**
https://drive.google.com/file/d/1bgEhmWDyZmdrtSsdQKviAIGmG0H6GwwW/view

Что внутри (`BozorTJ_Android_Release_Key_v2_PKCS12.zip`):

| Файл | Зачем |
|---|---|
| `bozortj-release.p12` | сам ключ подписи (PKCS12) — им подписываются APK и AAB |
| `bozortj-release.cer` | сертификат (DER) — для Play Console |
| `ANDROID_KEYSTORE_BASE64.txt` | тот же ключ в base64 — это значение секрета GitHub |
| `ANDROID_CERT_SHA256.txt` | SHA-256 сертификата — значение переменной GitHub |
| `ЧИТАЙ-МЕНЯ.txt` | те же реквизиты по-русски |

## Реквизиты подписи (v2)

| Параметр | Значение |
|---|---|
| **Alias** | `bozortj` |
| **Пароль хранилища** | `bozortj123` |
| **Пароль ключа** | `bozortj123` |
| **Тип хранилища** | `PKCS12` (в CI определяется автоматически) |
| **SHA-256 сертификата** | `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` |
| **Сертификат действует до** | 01.01.2050 |

## ⚠️ Что было не так со старым архивом

Первый ключ (`bozortj-release.jks`, SHA-256 `f6b6…1fde`) собрал скрипт-генератор с ошибкой:
в файл попадал **открытый** ключ вместо зашифрованного закрытого, а обязательная
контрольная сумма хранилища не записывалась вовсе. Такой файл не читает ни `keytool`,
ни Gradle — сборка падала с `Failed to read key bozortj from store … : null`.

Поэтому ключ пересобран стандартным PKCS12 (`make_keystore.py` в этой папке).
Старым `.jks` подписать ничего нельзя — он больше не используется.

⚠️ Если приложение уже опубликовано в Google Play со старым ключом — Play не примет
обновление с новым ключом. На момент пересборки публикации не было, поэтому всё в порядке.

## Как подключить (GitHub Actions)

**GitHub → репозиторий → Settings → Secrets and variables → Actions:**

| Имя | Тип | Значение |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | secret | содержимое `ANDROID_KEYSTORE_BASE64.txt` (одна строка base64) |
| `ANDROID_KEYSTORE_PASSWORD` | secret | `bozortj123` |
| `ANDROID_KEY_ALIAS` | secret | `bozortj` |
| `ANDROID_KEY_PASSWORD` | secret | `bozortj123` |
| `ANDROID_CERT_SHA256` | **variable** | `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` |

После этого workflow **«BozorTJ — Android APK/AAB»** соберёт подписанные APK и AAB:

1. развернёт ключ из base64;
2. определит тип хранилища (JKS/PKCS12), alias и пароль ключа — сам;
3. сверит SHA-256 сертификата с переменной `ANDROID_CERT_SHA256` и остановится при несовпадении;
4. соберёт `assembleRelease` и/или `bundleRelease`;
5. проверит подпись (`apksigner verify`, `jarsigner -verify`);
6. отдаст файлы `BozorTJ-<версия>.apk` и `BozorTJ-<версия>.aab` (+ в Releases, если включено).

Хотите проверить всю цепочку **без секретов** — запустите тот же workflow с
галочкой **«ПРОВЕРКА: собрать на временном ключе»** (`temp_key`). Сборка пройдёт
целиком, APK будет помечен как `-TEMP-signed`, в Releases он не попадёт.

## Если понадобится новый ключ

```bash
pip install cryptography
python3 native/android/keys/make_keystore.py --out /tmp/keys
```

Скрипт напечатает alias, пароли, SHA-256 сертификата и base64 для секрета и
сложит файлы (`.p12`, `.cer`, `ANDROID_KEYSTORE_BASE64.txt`,
`ANDROID_CERT_SHA256.txt`, `ЧИТАЙ-МЕНЯ.txt`) в указанную папку.

## ⚠️ Важно (безопасность)

- **Файл подписи — цифровое удостоверение приложения.** Никому не показывайте архив, ключ и пароли.
- Храните архив только в закрытом месте (Google Drive / менеджер секретов), не в Git и не в чате.
- Для Google Play этот ключ — **upload key**; сертификат `bozortj-release.cer` пригодится при первом AAB.
- Ключ в Git не попадёт: `*.jks`, `*.p12`, `*.cer`, `*.txt` в `native/android/keys/` и архивы ключа в `.gitignore`.

## Актуальный ключ (v3, PKCS12) — сгенерирован 30.12.2026

Файлы лежат **локально** в этой папке (в git не попадают — см. `.gitignore`),
плюс их надо загрузить в секреты GitHub (см. таблицу ниже).

| Параметр | Значение |
|---|---|
| **Alias** | `bozortj` |
| **Пароль хранилища** | `bozortj123` |
| **Пароль ключа** | `bozortj123` |
| **Тип хранилища** | `PKCS12` |
| **SHA-256 сертификата** | `62d84eaee9f23ae0888e0e03b55175971a7bf7fa687793a2351293e5ff602b83` |
| **Сертификат действует до** | 01.01.2050 |
| Файл ключа | `native/android/keys/bozortj-release.p12` |
| base64 для секрета | `native/android/keys/ANDROID_KEYSTORE_BASE64.txt` |

**Архив в Google Drive:** папка «Ключ бозор тч» → `BozorTJ_Android_Release_Key_v3_PKCS12.zip` — https://drive.google.com/drive/folders/1v2XoS3e_Y77h9j2GiwGXpShucpJucA8Q (доступ только у владельца, не публиковать).

### Что вставить в GitHub (Settings → Secrets and variables → Actions)

| Имя | Тип | Значение |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | Secret | содержимое файла `ANDROID_KEYSTORE_BASE64.txt` (одна длинная строка) |
| `ANDROID_KEYSTORE_PASSWORD` | Secret | `bozortj123` |
| `ANDROID_KEY_PASSWORD` | Secret | `bozortj123` |
| `ANDROID_KEY_ALIAS` | Secret | `bozortj` |
| `ANDROID_CERT_SHA256` | **Variable** | `62d84eaee9f23ae0888e0e03b55175971a7bf7fa687793a2351293e5ff602b83` |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Secret | как раньше (нужны для сборки) |

⚠️ Если оставить в `ANDROID_KEYSTORE_BASE64` старый JKS (v1), сборка упадёт с
сообщением «ключ в секрете … — старый JKS (v1)» — это как раз тот случай.

## Если сборка упала на шаге «Prepare release keystore from secret»

| Сообщение | Что значит | Что делать |
|---|---|---|
| `Тип хранилища: JKS` | в секрете `ANDROID_KEYSTORE_BASE64` лежит **старый ключ v1** (JKS), он не читается | заменить секрет содержимым `ANDROID_KEYSTORE_BASE64.txt` из архива **v2 (PKCS12)** |
| `пароль хранилища не подходит` | не совпал `ANDROID_KEYSTORE_PASSWORD` (для v2 — `bozortj123`) | проверить секрет `ANDROID_KEYSTORE_PASSWORD` |
| `нет приватного ключа или пароль хранилища не подходит` | файл ключа повреждён или это не тот файл | перезалить секрет из v2 |
| `SHA-256 сертификата … не совпал` | ключ другой, не тот, что ждёт переменная | обновить переменную `ANDROID_CERT_SHA256` (v2: `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175`) |
| `пустой ANDROID_KEYSTORE_PASSWORD` | секрет не задан | добавить секрет `ANDROID_KEYSTORE_PASSWORD` |

Проверочная сборка **на временном ключе убрана**: workflow собирает только боевым ключом из секретов.
