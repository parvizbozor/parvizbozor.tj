# BozorTJ · программа для Windows (Electron)

Окно с живым сайтом BozorTJ (`https://parvizbozor.github.io/parvizbozor.tj/`).
Товары, заказы и магазины хранятся в Supabase — телефон продавца и его компьютер
видят одно и то же. Вход тот же: логин и пароль магазина.

## Что внутри

| Файл | Назначение |
|---|---|
| `main.cjs` | главный процесс: окно, внешние ссылки → браузер, загрузки → «Загрузки» + открыть папку, офлайн-страница, одно окно на систему |
| `preload.cjs` | безопасный мост `window.bozortj` (`isDesktop`), чтобы сайт знал, что он в программе |
| `offline.html` | экран «Нет связи с интернетом» с кнопкой «Повторить» |
| `unsigned-builder.cjs` | сборка **без подписи** (используется в CI сейчас) |
| `builder.cjs` | сборка **с подписью** (Azure Artifact Signing или PFX) — когда появится сертификат |
| `universal-installer.nsi` | универсальный установщик: внутри x64 и 32-битный, выбирается по разрядности Windows |
| `icon.png` | иконка приложения (512×512, из `public/bozortj-icon.png`) |

## Сборка локально

```bash
cd native/windows
npm install
export BOZOR_RELEASE_VERSION=1.0.0     # PowerShell: $env:BOZOR_RELEASE_VERSION = "1.0.0"
npm run dist                            # → unsigned-release/
```

Появятся `BozorTJ-1.0.0-Windows-x64.exe` и `…-ia32.exe`.
Универсальный установщик (на машине с NSIS):

```bash
makensis /DX64_EXE=... /DIA32_EXE=... /DOUT_FILE=BozorTJ-Setup.exe universal-installer.nsi
```

## Подписанная сборка (когда будет сертификат)

```bash
BOZOR_RELEASE_VERSION=1.0.0 \
WINDOWS_SIGNING_MODE=pfx \
WIN_CSC_LINK="$(base64 -w0 cert.pfx)" \
WIN_CSC_KEY_PASSWORD='***' \
WINDOWS_SIGN_PUBLISHER='BozorTJ' \
npm run dist:signed
```

`WINDOWS_SIGNING_MODE=azure` — Azure Artifact Signing (endpoint, аккаунт, профиль,
publisher; как в Smart Maktab). `builder.cjs` проверяет, что PFX действительно
начинается с ASN.1 SEQUENCE, а endpoint — региональный `*.codesigning.azure.net`.

## Публикация

Сборка и выкладка делаются workflow
`.github/workflows/bozortj-windows-release.yml` (Actions → «BozorTJ — Windows EXE
в Releases»). Постоянная ссылка на свежий установщик:

```
https://github.com/parvizbozor/parvizbozor.tj/releases/latest/download/BozorTJ-Setup.exe
```

Подробности, секреты и чек-лист релиза — `docs/BUILD-APPS.md`.

## Почему Electron 22

Как в Smart Maktab: эта версия ещё запускается на старых Windows, каких у
продавцов немало. Внутри программы мы не грузим чужой код — только свой сайт
по https, окно работает в песочнице (`sandbox: true`), а доступы к камере,
микрофону и геолокации запрещены. Когда старые Windows уйдут, версию Electron
можно поднять без изменений в коде программы.
