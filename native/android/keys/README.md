# Файл подписи BozorTJ (Android) — ПОЛОЖЕНИЕ

**Файл подписи НЕ хранится в репозитории.** Он лежит в **Google Drive** (архив с ключом + реквизитами):

📦 **Скачать архив:** https://drive.google.com/file/d/1MfRztj_kEohuCS53eBPQLM-_nCniUNxu/view?usp=drivesdk

Архе в **такое строение, как у Smart Maktab** — папка `BozorTJ_Android_Release_Key\`:
- `bozortj-release.jks` — основной keystore (подписывает APK/AAB, `storeType JKS`)
- `bozortj-release.cer` — сертификат (DER)
- `ANDROID_KEYSTORE_BASE64.txt` — keystore в base64 (для GitHub secret)
- `ANDROID_CERT_SHA256.txt` — SHA-256 сертификата (для GitHub variable)

## Реквизиты подписи

| Параметр | Значение |
|---|---|
| **Alias** | `bozortj` |
| **Password store** | `bozortj123` |
| **Password key** | `bozortj123` |
| **SHA-256 сертификата** | `f6b68276e2a4d63a199e2aed709be98eb860d99458ef74e0f102f7cd518b1fde` |

## Как подключить (GitHub Actions)

1. Скачайте архив, откройте `bozortj-release.jks` и получите base64:
   `base64 -w0 bozortj-release.jks`
2. **GitHub → репозиторий → Settings → Secrets and variables → Actions → New repository secret**:
   - `ANDROID_KEYSTORE_BASE64` — base64 из п.1
   - `ANDROID_KEYSTORE_PASSWORD` = `bozortj123`
   - `ANDROID_KEY_ALIAS` = `bozortj`
   - `ANDROID_KEY_PASSWORD` = `bozortj123`
   - **New repository variable**: `ANDROID_CERT_SHA256` = `f6b68276e2a4d63a199e2aed709be98eb860d99458ef74e0f102f7cd518b1fde`
3. Workflow **«BozorTJ — Android APK/AAB»** расшифрует secret, проверит сертификат по `ANDROID_CERT_SHA256` и подпишет сборку.
   Форматы: `APK`, `AAB` или `BOTH`; при желании APK можно сразу положить в Releases (тег `android-vX.Y.Z`).
4. Сборка для Windows (EXE) описана там же, но ключей не требует:
   `docs/BUILD-APPS.md` и `native/windows/README.md`.

## ⚠️ Важно (безопасность)

- **Файл подписи — цифровое ождество приложения.** Никому не показывайте архив, ключ и пароли.
- Храните архив в правильном месте: не в открытом репозитории, не в общем чате.
- Для Google Play с этого ключа делается **upload key** — Play Console спросит при первом отправлении AAB.

##make_keystore.py

`make_keystore.py` в этой папке — скрипт-генератор нового ключа (если по какой-то причине нужен сменить). Запуск: `python3 make_keystore.py` (требует `cryptography`).
