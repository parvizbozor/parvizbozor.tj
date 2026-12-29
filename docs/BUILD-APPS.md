# BozorTJ · сборка приложений: APK, AAB и EXE для Windows

Одна кодовая база — три файла для людей:

| Что | Файл | Куда | Кому |
|---|---|---|---|
| Android, установка вручную | `BozorTJ-<версия>.apk` | артефакт сборки / Releases | продавцам для теста, знакомым |
| Android, Google Play | `BozorTJ-<версия>.aab` | Play Console | всем покупателям |
| Windows, программа для ПК | `BozorTJ-Setup.exe` | **GitHub Releases** (постоянная ссылка) | продавцам, работающим с компьютера |

Схема взята у **Smart Maktab** (`smartmaktabtj/smartmaktab`): Android подписывается
ключом из секрета GitHub и сверяется по SHA-256 сертификата, Windows собирается
Electron + electron-builder и публикуется в Releases универсальным установщиком
(x64 + 32 бита). Неподписанных Android-сборок нет.

---

## 1. Android: APK и AAB

**Workflow:** `.github/workflows/bozortj-signed-release.yml`
**Запуск:** GitHub → Actions → «BozorTJ — Android APK/AAB» → *Run workflow*.

Что спрашивают при запуске:

| Поле | Значение |
|---|---|
| `format` | `APK`, `AAB` или `BOTH` (по умолчанию оба) |
| `release_version` | версия `X.Y.Z`, попадает в `versionName` |
| `android_version_code` | целое, каждый релиз **больше** предыдущего (для Play) |
| `publish_release` | положить APK в Releases (тег `android-vX.Y.Z`) |

### Секреты и переменные репозитория

Settings → Secrets and variables → Actions:

| Имя | Тип | Значение |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | secret | ключ `.p12` в base64 (содержимое `ANDROID_KEYSTORE_BASE64.txt` из архива) |
| `ANDROID_KEYSTORE_PASSWORD` | secret | `bozortj123` |
| `ANDROID_KEY_ALIAS` | secret | `bozortj` |
| `ANDROID_KEY_PASSWORD` | secret | `bozortj123` |
| `ANDROID_CERT_SHA256` | **variable** | `57023a843a9ac856c12df9d8ffe799c77669e2bdd53d9db8fbcedd4cb5d90175` |
| `SUPABASE_URL` | secret | `https://frqsaojckmhfwfxgaxfr.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | secret | `sb_publishable_2-6RM40z2DNYDtqNL8CbQQ_YJfwaJ3N` |

Сам архив с ключом в репозитории **не лежит** — он на Google Drive
(ссылка и реквизиты в `native/android/keys/README.md`). Ключ — **PKCS12**,
сертификат действует до 2050 года.

> Первый ключ (`.jks`, SHA-256 `f6b6…1fde`) оказался непригодным: генератор
> записал открытый ключ вместо закрытого. Он заменён на PKCS12, поэтому
> `ANDROID_KEYSTORE_BASE64` и `ANDROID_CERT_SHA256` нужно обновить один раз
> на новые значения из таблицы выше.

### Что делает workflow

1. Проверяет формат версии и `versionCode`.
2. Ставит JDK 17, Gradle 8.13, Android SDK 36 (build-tools 36.0).
3. Готовит ключ скриптом `scripts/android-keystore.sh`: разворачивает
   `ANDROID_KEYSTORE_BASE64`, определяет тип хранилища (JKS/PKCS12), находит
   alias с ключом, подбирает пароль ключа и сверяет SHA-256 сертификата с
   `ANDROID_CERT_SHA256`. При несовпадении сборка останавливается — чужим
   ключом подписать невозможно.
4. `assembleRelease` и/или `bundleRelease` — только подписанный release.
5. Проверяет подпись: `apksigner verify --print-certs` для APK, `jarsigner -verify`
   для AAB.
6. Переименовывает файлы в `BozorTJ-<версия>.apk` / `.aab` и отдаёт артефактом
   (хранится 14 дней). Если включён `publish_release` — APK ещё и в Releases.

### Проверка без секретов

В запуске workflow есть галочка **«ПРОВЕРКА: собрать на временном ключе»**
(`temp_key`). Тогда ключ генерируется прямо на runner, вся цепочка сборки и
проверки подписи выполняется, но артефакт называется с пометкой `-TEMP-signed`
и в Releases не публикуется. Так удобно убедиться, что код и Gradle в порядке,
не трогая боевой ключ.

### Google Play

1. Скачать `BozorTJ-<версия>.aab` из артефактов.
2. Play Console → приложение `tj.bozortj.app` → *Производство* → *Создать выпуск* →
   загрузить AAB.
3. Первый раз Play попросит **upload key**: это тот же ключ (`bozortj`), либо
   включите «Play App Signing» и загрузите сертификат `bozortj-release.cer`.

Требования Play, которые уже выполнены в манифесте: `targetSdk 36`,
`android:exported` у активити, `usesCleartextTraffic=false`, минимум разрешений
(только `INTERNET` и `ACCESS_NETWORK_STATE`), нет камеры/микрофона/геолокации.

---

## 2. Windows: EXE в GitHub Releases

**Workflow:** `.github/workflows/bozortj-windows-release.yml`
**Запуск:** Actions → «BozorTJ — Windows EXE в Releases» → *Run workflow*
(версия `X.Y.Z`, `publish_release` по умолчанию включён).

### Что получается в релизе `windows-vX.Y.Z`

| Файл | Что это |
|---|---|
| `BozorTJ-Setup.exe` | универсальный установщик: сам выбирает x64 или 32 бита |
| `BozorTJ-x64.exe` | установщик только для 64-битной Windows |
| `BozorTJ-ia32.exe` | установщик для старой 32-битной Windows |
| `SHA256SUMS.txt` | контрольные суммы SHA-256 |

Постоянная ссылка (не зависит от версии, GitHub сам ведёт на свежий релиз):

```
https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe
```

Она уже стоит в программе: **Панель магазина → Настройки → «Программа для
компьютера»** и на экране выбора программы (`index.html`).

### Что делает workflow

1. Проверяет версию `X.Y.Z`.
2. `npm ci` в `native/windows` (Electron 22.3.27 + electron-builder 26.18.0).
3. `npm run dist` — конфиг `unsigned-builder.cjs`: NSIS-установщики для x64 и ia32,
   подпись выключена (`forceCodeSigning: false`).
4. Проверяет, что файлы собрались, каждый **не больше 400 МБ** и действительно
   **не подписан** (`Get-AuthenticodeSignature` → `NotSigned`).
5. Собирает универсальный установщик через NSIS (`native/windows/universal-installer.nsi`):
   внутрь кладутся оба установщика, при запуске выбирается нужный по разрядности
   Windows (проверка `ProgramFilesDir (x86)`).
6. Пишет `SHA256SUMS.txt` и создаёт релиз `gh release create windows-v<версия>`
   с флагом `--latest`, чтобы работала постоянная ссылка выше.
7. Публикация разрешена **только** из публичного репозитория `parvizbozor/parvizbozor.tj`
   и **только с ветки `main`** — иначе шаг падает (защита от случайной выкладки
   из чужой ветки).

### Про «Windows защитила ваш компьютер»

Сборка неподписанная: сертификат подписи кода стоит денег и требует юрлица.
Поэтому при первом запуске SmartScreen показывает предупреждение. Продавцу
нужно: **«Подробнее» → «Выполнить в любом случае»**. Это написано и в описании
релиза, и в самой программе, чтобы никто не испугался.

Когда появится сертификат — включается подписанная сборка без изменения кода:

```bash
cd native/windows
BOZOR_RELEASE_VERSION=1.0.1 WINDOWS_SIGNING_MODE=pfx \
WIN_CSC_LINK=<base64 pfx> WIN_CSC_KEY_PASSWORD=<пароль> \
WINDOWS_SIGN_PUBLISHER="BozorTJ" npm run dist:signed
```

(`builder.cjs` поддерживает `pfx` и `azure` — Azure Artifact Signing, как в
Smart Maktab.)

### Локальная проверка Windows-сборки

На своей машине с Windows:

```powershell
cd native/windows
npm install
$env:BOZOR_RELEASE_VERSION = "1.0.0"
npm run dist
# результат: native/windows/unsigned-release/BozorTJ-1.0.0-Windows-x64.exe
```

---

## 3. Как выпускать новую версию (порядок действий)

1. Изменить код, прогнать `npm run test:registration`, `npx tsc --noEmit`, `npm run build`.
2. Влить в `main` (деплой сайта идёт с `main`).
3. Actions → **Windows EXE** → версия `1.0.1` (или следующая) → Run.
   Дождаться `success`: в Releases появится `windows-v1.0.1` с четырьмя файлами.
4. Actions → **Android APK/AAB** → формат `BOTH`, версия та же, `versionCode` +1 →
   Run. APK отдать продавцам, AAB — в Play Console.
5. Проверить, что `https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe`
   скачивается (ссылка в панели магазина ведёт именно туда).

Версии Android и Windows можно держать одинаковыми (так проще объяснять
продавцам), но нумерация `versionCode` для Play обязана расти.

---

## 4. Что проверять, если что-то не собралось

Ошибки ключа подписи появляются **аннотацией** в запуске (вкладка Actions → запуск →
«Annotations»), ещё до Gradle, поэтому не приходится читать простыню лога.

| Симптом | Причина и что делать |
|---|---|
| `Ключ подписи: пустой ANDROID_KEYSTORE_PASSWORD` | не заведён секрет — см. таблицу выше |
| `Ключ подписи: не удалось прочитать записи…` | `ANDROID_KEYSTORE_BASE64` не от того ключа, либо испорченный файл (так было со старым `.jks`) |
| `Ключ подписи: SHA-256 … не совпал с ANDROID_CERT_SHA256` | после смены ключа забыли обновить переменную — в тексте ошибки указан правильный SHA-256 |
| `Ключ подписи: PAROL…` | пароль ключа не подходит: проверьте `ANDROID_KEY_PASSWORD` (для PKCS12 он равен паролю хранилища) |
| `Версия должна быть X.Y.Z` / `versionCode должен быть целым` | поправьте поля при запуске workflow |
| `Missing SUPABASE_URL` | не заданы `SUPABASE_URL`/`SUPABASE_PUBLISHABLE_KEY` |
| `Failed to read key … : null` в Gradle | ключ не подошёл (старый `.jks`) — используйте PKCS12-архив v2 |
| `gh release create не удался: already_exists` | такая версия уже выпущена — поднимите номер |
| `Публикация только с ветки main` | workflow запущен из рабочей ветки; влейте изменения в `main` |
| `Get-AuthenticodeSignature` вернул не `NotSigned` | случайно включена подпись — проверьте `unsigned-builder.cjs` |
| Универсальный установщик не запускается | скачайте `BozorTJ-x64.exe` или `BozorTJ-ia32.exe` напрямую |

---

## 5. Где это лежит в репозитории

| Путь | Что |
|---|---|
| `native/android/app/src/main/java/tj/bozortj/app/MainActivity.java` | WebView-оболочка: сайт, выбор фото, кнопка «назад», офлайн |
| `native/android/app/build.gradle` | `tj.bozortj.app`, SDK 36, minSdk 24, обязательная подпись |
| `native/android/app/src/main/AndroidManifest.xml` | разрешения, тема, иконка |
| `native/android/keys/` | инструкция по ключу, генератор нового ключа |
| `native/windows/main.cjs` | окно программы, внешние ссылки в браузер, загрузки |
| `native/windows/unsigned-builder.cjs` | сборка без подписи (используется сейчас) |
| `native/windows/builder.cjs` | подписанная сборка (когда будет сертификат) |
| `native/windows/universal-installer.nsi` | универсальный установщик x64 + ia32 |
| `.github/workflows/bozortj-signed-release.yml` | Android APK/AAB |
| `.github/workflows/bozortj-windows-release.yml` | Windows EXE → Releases |
