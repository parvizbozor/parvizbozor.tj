#!/usr/bin/env bash
# BozorTJ · подготовка ключа подписи Android на CI.
#
# Что делает:
#  1. достаёт keystore из base64-секрета ANDROID_KEYSTORE_BASE64 (если он задан);
#  2. определяет тип хранилища по сигнатуре файла: JKS (FEEDFEED) или PKCS12 (30…);
#  3. читает список записей и находит alias с приватным ключом — из секрета,
#     а если такого нет, берёт существующий;
#  4. считает SHA-256 сертификата и сверяет с ANDROID_CERT_SHA256 — так нельзя
#     случайно выпустить сборку чужим ключом;
#  5. подбирает пароль ключа: сначала ANDROID_KEY_PASSWORD, затем пароль
#     хранилища (частая причина «Failed to read key … : null»);
#  6. выставляет итоговые значения в $GITHUB_ENV для Gradle.
#
# Пароли никогда не печатаются. Любая проблема заканчивается понятной ошибкой
# ДО запуска Gradle и попадает в аннотацию сборки.
#
# Запуск: scripts/android-keystore.sh <файл-keystore>

set -euo pipefail

KS="${1:-${RUNNER_TEMP:-/tmp}/keys/release.jks}"
fail() {
  echo "ОШИБКА: $*" >&2
  echo "::error title=Ключ подписи::$*"
  exit 1
}

mkdir -p "$(dirname "$KS")"

if [ -n "${ANDROID_KEYSTORE_BASE64:-}" ]; then
  printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$KS" || fail "base64 из ANDROID_KEYSTORE_BASE64 не декодируется"
  chmod 600 "$KS"
fi
[ -s "$KS" ] || fail "keystore не найден: $KS"

# --- Тип хранилища ----------------------------------------------------------
# JKS начинается с байтов FE ED FE ED, PKCS12 — с DER-последовательности (30 82…).
magic=$(od -An -tx1 -N4 "$KS" | tr -d ' \n')
case "$magic" in
  feedfeed)
    fail "ключ в секрете ANDROID_KEYSTORE_BASE64 — старый JKS (v1). Он не читается keytool и Gradle: нужен PKCS12 v2 из архива BozorTJ_Android_Release_Key_v2_PKCS12.zip (файл bozortj-release.p12). Замените секрет ANDROID_KEYSTORE_BASE64 содержимым ANDROID_KEYSTORE_BASE64.txt из этого архива."
    ;;
  30*)      STORETYPE=PKCS12 ;;
  *)        fail "неизвестный формат файла ключа (первые байты: $magic) — замените секрет ANDROID_KEYSTORE_BASE64" ;;
esac
echo "Тип хранилища: $STORETYPE"

# --- Пароли ----------------------------------------------------------------
STOREPASS=$(printf '%s' "${ANDROID_KEYSTORE_PASSWORD:-}" | tr -d '\r\n')
KEYPASS=$(printf '%s' "${ANDROID_KEY_PASSWORD:-}" | tr -d '\r\n')
[ -n "$STOREPASS" ] || fail "пустой ANDROID_KEYSTORE_PASSWORD"

# --- Alias -----------------------------------------------------------------
# Список записей: пробуем авто-определение и оба типа хранилища — так ошибка
# «пароль не подходит» не возникает из-за неверно определённого типа.
ALIASES=""
for st in "" "-storetype $STORETYPE" "-storetype PKCS12" "-storetype JKS"; do
  # shellcheck disable=SC2086
  ALIASES=$(keytool -list -keystore "$KS" -storepass "$STOREPASS" $st 2>/dev/null \
    | awk -F, '/PrivateKeyEntry/ {gsub(/^ +| +$/,"",$1); print $1}' || true)
  [ -n "$ALIASES" ] && break
done
if [ -z "$ALIASES" ]; then
  fail "не удалось прочитать записи: пароль хранилища не подходит (или файл ключа повреждён). Проверьте секреты: ANDROID_KEYSTORE_PASSWORD (пароль хранилища), ANDROID_KEYSTORE_BASE64 (сам ключ), ANDROID_KEY_ALIAS."
fi
[ -n "$ALIASES" ] || fail "KEYSTORE: нет приватного ключа или пароль хранилища не подходит"
echo "Alias с ключом: $(printf '%s' "$ALIASES" | paste -sd, -)"

ALIAS="${ANDROID_KEY_ALIAS:-}"
if ! printf '%s\n' "$ALIASES" | grep -qx -- "$ALIAS"; then
  ALIAS=$(printf '%s\n' "$ALIASES" | head -1)
  echo "Alias из секрета не найден — используем существующий: $ALIAS"
fi

# --- Сертификат этого alias ------------------------------------------------
CERT_DER=$(mktemp)
trap 'rm -f "$CERT_DER"' EXIT
keytool -exportcert -alias "$ALIAS" -keystore "$KS" -storepass "$STOREPASS" \
  -file "$CERT_DER" >/dev/null 2>&1 || fail "не удалось выгрузить сертификат alias $ALIAS"
if command -v sha256sum >/dev/null 2>&1; then
  cert_sha=$(sha256sum "$CERT_DER" | cut -d' ' -f1)
else
  cert_sha=$(python3 - "$CERT_DER" <<'PY'
import hashlib, sys
print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())
PY
)
fi
echo "SHA-256 сертификата: $cert_sha"

expected="$(printf '%s' "${ANDROID_CERT_SHA256:-}" | tr -d ':' | tr 'A-F' 'a-f')"
if [ -n "$expected" ] && [ "$cert_sha" != "$expected" ]; then
  fail "SHA-256 сертификата ($cert_sha) не совпал с ANDROID_CERT_SHA256 ($expected) — обновите переменную репозитория"
fi

# --- Пароль ключа ----------------------------------------------------------
KEY_OK=""
for cand in "$KEYPASS" "$STOREPASS"; do
  [ -n "$cand" ] || continue
  if keytool -certreq -alias "$ALIAS" -keystore "$KS" -storepass "$STOREPASS" \
       -keypass "$cand" -file "$CERT_DER.csr" >/dev/null 2>&1; then
    KEY_OK="$cand"
    break
  fi
done
rm -f "$CERT_DER.csr"
[ -n "$KEY_OK" ] || fail "PAROL: пароль ключа не подходит ни из ANDROID_KEY_PASSWORD, ни из ANDROID_KEYSTORE_PASSWORD"
if [ "$KEY_OK" = "$STOREPASS" ]; then
  echo "Пароль ключа: подходит пароль хранилища"
else
  echo "Пароль ключа: подходит ANDROID_KEY_PASSWORD"
fi

# --- Для Gradle ------------------------------------------------------------
KEY_STORE_FILE="$KS"
if [ -n "${GITHUB_ENV:-}" ]; then
  {
    echo "BOZOR_ANDROID_STORE_FILE=$KEY_STORE_FILE"
    echo "BOZOR_ANDROID_STORE_TYPE=$STORETYPE"
    echo "ANDROID_KEYSTORE_PASSWORD=$STOREPASS"
    echo "ANDROID_KEY_ALIAS=$ALIAS"
    echo "ANDROID_KEY_PASSWORD=$KEY_OK"
  } >> "$GITHUB_ENV"
  echo "Параметры подписи записаны в окружение сборки"
fi

echo "Подпись готова: alias=$ALIAS, тип=$STORETYPE, сертификат=$cert_sha"
