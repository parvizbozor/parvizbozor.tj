#!/usr/bin/env bash
# BozorTJ · подготовка ключа подписи Android на CI.
#
# Что делает:
#  1. достаёт keystore из base64-секрета ANDROID_KEYSTORE_BASE64;
#  2. считает SHA-256 сертификата и сверяет с ANDROID_CERT_SHA256 —
#     так нельзя случайно выпустить сборку чужим ключом;
#  3. определяет тип хранилища (JKS или PKCS12) по сигнатуре файла;
#  4. находит alias с приватным ключом (из секрета или первый в хранилище);
#  5. подбирает пароль ключа: из ANDROID_KEY_PASSWORD, иначе из
#     ANDROID_KEYSTORE_PASSWORD (частая причина «Failed to read key»);
#  6. выставляет итоговые значения в $GITHUB_ENV для Gradle.
#
# Пароли никогда не печатаются. Любая проблема заканчивается понятной
# ошибкой ДО запуска Gradle.
#
# Запуск: scripts/android-keystore.sh <файл-keystore>
# Переменные: ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD,
#             ANDROID_KEY_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_CERT_SHA256.

set -euo pipefail

KS="${1:-${RUNNER_TEMP:-/tmp}/keys/release.jks}"
fail() { echo "ОШИБКА: $*" >&2; exit 1; }

mkdir -p "$(dirname "$KS")"

if [ -n "${ANDROID_KEYSTORE_BASE64:-}" ]; then
  printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$KS" || fail "base64 из ANDROID_KEYSTORE_BASE64 не декодируется"
  chmod 600 "$KS"
fi
[ -s "$KS" ] || fail "keystore не найден: $KS"

# --- Сертификат -------------------------------------------------------------
here="$(cd "$(dirname "$0")" && pwd)"
cert_sha=$(python3 "$here/cert-sha256.py" "$KS") || fail "не удалось прочитать сертификат из $KS"
echo "SHA-256 сертификата: $cert_sha"
[ "${#cert_sha}" -eq 64 ] || fail "сертификат прочитан некорректно"
expected="$(printf '%s' "${ANDROID_CERT_SHA256:-}" | tr -d ':' | tr 'A-F' 'a-f')"
if [ -n "$expected" ] && [ "$cert_sha" != "$expected" ]; then
  fail "SHA-256 сертификата ($cert_sha) не совпал с ANDROID_CERT_SHA256 ($expected)"
fi

# --- Тип хранилища ----------------------------------------------------------
magic=$(od -An -tx1 -N4 "$KS" | tr -d ' \n')
case "$magic" in
  feedfeed) STORETYPE=JKS ;;
  30*)      STORETYPE=PKCS12 ;;
  *)        STORETYPE=JKS ;;
esac
echo "Тип хранилища: $STORETYPE"

# --- Пароли (без пробелов и переводов строк) --------------------------------
STOREPASS=$(printf '%s' "${ANDROID_KEYSTORE_PASSWORD:-}" | tr -d '\r\n')
KEYPASS=$(printf '%s' "${ANDROID_KEY_PASSWORD:-}" | tr -d '\r\n')
[ -n "$STOREPASS" ] || fail "пустой ANDROID_KEYSTORE_PASSWORD"

# --- Alias ------------------------------------------------------------------
ALIASES=$(keytool -list -keystore "$KS" -storepass "$STOREPASS" 2>/dev/null \
  | awk -F, '/PrivateKeyEntry/ {gsub(/^ +| +$/,"",$1); print $1}') \
  || fail "не удалось прочитать список записей (пароль хранилища не подходит?)"
[ -n "$ALIASES" ] || fail "в хранилище нет приватного ключа или пароль хранилища не подходит"
echo "Alias с ключом: $(printf '%s' "$ALIASES" | paste -sd, -)"

ALIAS="${ANDROID_KEY_ALIAS:-}"
if ! printf '%s\n' "$ALIASES" | grep -qx -- "$ALIAS"; then
  ALIAS=$(printf '%s\n' "$ALIASES" | head -1)
  echo "Alias из секрета не найден — используем существующий: $ALIAS"
fi

# --- Пароль ключа -----------------------------------------------------------
KEY_OK=""
for cand in "$KEYPASS" "$STOREPASS"; do
  [ -n "$cand" ] || continue
  if keytool -certreq -alias "$ALIAS" -keystore "$KS" -storepass "$STOREPASS" \
       -keypass "$cand" -file /tmp/bozortj-keycheck.csr >/dev/null 2>&1; then
    KEY_OK="$cand"
    break
  fi
done
[ -n "$KEY_OK" ] || fail "пароль ключа не подходит: попробовали ANDROID_KEY_PASSWORD и ANDROID_KEYSTORE_PASSWORD"
rm -f /tmp/bozortj-keycheck.csr
echo "Пароль ключа: подходит $( [ "$KEY_OK" = "$STOREPASS" ] && echo 'пароль хранилища' || echo 'ANDROID_KEY_PASSWORD' )"

# --- Для Gradle -------------------------------------------------------------
if [ -n "${GITHUB_ENV:-}" ]; then
  {
    echo "BOZOR_ANDROID_STORE_FILE=$KS"
    echo "BOZOR_ANDROID_STORE_TYPE=$STORETYPE"
    echo "ANDROID_KEYSTORE_PASSWORD=$STOREPASS"
    echo "ANDROID_KEY_ALIAS=$ALIAS"
    echo "ANDROID_KEY_PASSWORD=$KEY_OK"
  } >> "$GITHUB_ENV"
  echo "Параметры подписи записаны в окружение сборки"
fi

echo "Подпись готова: alias=$ALIAS, тип=$STORETYPE"
