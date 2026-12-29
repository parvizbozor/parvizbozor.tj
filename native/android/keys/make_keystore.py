#!/usr/bin/env python3
"""Создать рабочий ключ подписи BozorTJ для Android (PKCS12).

Зачем нужен этот скрипт: предыдущая версия писала «JKS» вручную и по ошибке
клала в файл ОТКРЫТЫЙ ключ вместо зашифрованного личного — такой файл ни
keytool, ни Gradle прочитать не могут («Failed to read key … : null»).
Здесь используется стандартный контейнер PKCS12 из библиотеки `cryptography`:
его понимают и keytool, и Android Gradle Plugin (storeType PKCS12).

Запуск:
    pip install cryptography
    python3 native/android/keys/make_keystore.py [--out DIR]

Скрипт печатает:
  • ALIAS, пароли (они же нужны в секретах GitHub);
  • SHA-256 сертификата (для переменной ANDROID_CERT_SHA256);
  • base64 файла ключа (для секрета ANDROID_KEYSTORE_BASE64).

⚠️ Файл ключа — это подпись приложения. Он не попадает в Git: держите его в
закрытом архиве (Google Drive) и никому не передавайте. Потеряете ключ —
потеряете возможность обновлять приложение в Google Play.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import os
import sys
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

ALIAS = "bozortj"
STORE_PASSWORD = "bozortj123"
KEY_PASSWORD = "bozortj123"  # в PKCS12 пароль ключа совпадает с паролем хранилища


def build(out_dir: str) -> int:
    os.makedirs(out_dir, exist_ok=True)

    key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
    name = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "BozorTJ"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "BozorTJ"),
        x509.NameAttribute(NameOID.COUNTRY_NAME, "TJ"),
    ])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        # Google Play требует, чтобы сертификат был действителен после 22.10.2033
        .not_valid_after(datetime(2050, 1, 1, tzinfo=timezone.utc))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )

    p12_bytes = pkcs12.serialize_key_and_certificates(
        ALIAS.encode(),
        key,
        cert,
        None,
        serialization.BestAvailableEncryption(STORE_PASSWORD.encode()),
    )
    cert_der = cert.public_bytes(serialization.Encoding.DER)
    cert_sha256 = hashlib.sha256(cert_der).hexdigest()

    p12_path = os.path.join(out_dir, "bozortj-release.p12")
    cer_path = os.path.join(out_dir, "bozortj-release.cer")
    b64_path = os.path.join(out_dir, "ANDROID_KEYSTORE_BASE64.txt")
    sha_path = os.path.join(out_dir, "ANDROID_CERT_SHA256.txt")
    readme_path = os.path.join(out_dir, "ЧИТАЙ-МЕНЯ.txt")

    with open(p12_path, "wb") as f:
        f.write(p12_bytes)
    os.chmod(p12_path, 0o600)
    with open(cer_path, "wb") as f:
        f.write(cert_der)
    with open(b64_path, "w", encoding="utf-8") as f:
        f.write(base64.b64encode(p12_bytes).decode())
    with open(sha_path, "w", encoding="utf-8") as f:
        f.write(cert_sha256 + "\n")
    with open(readme_path, "w", encoding="utf-8") as f:
        f.write(
            "BozorTJ · ключ подписи Android (PKCS12)\n\n"
            f"Alias:            {ALIAS}\n"
            f"Store password:   {STORE_PASSWORD}\n"
            f"Key password:     {KEY_PASSWORD}\n"
            f"Тип хранилища:    PKCS12\n"
            f"Сертификат SHA-256: {cert_sha256}\n"
            f"Действителен до:  {cert.not_valid_after_utc:%d.%m.%Y}\n\n"
            "Куда это вставить в GitHub:\n"
            "  Settings → Secrets and variables → Actions\n"
            "  Secret   ANDROID_KEYSTORE_BASE64   = содержимое ANDROID_KEYSTORE_BASE64.txt\n"
            f"  Secret   ANDROID_KEYSTORE_PASSWORD = {STORE_PASSWORD}\n"
            f"  Secret   ANDROID_KEY_ALIAS         = {ALIAS}\n"
            f"  Secret   ANDROID_KEY_PASSWORD      = {KEY_PASSWORD}\n"
            f"  Variable ANDROID_CERT_SHA256       = {cert_sha256}\n"
        )

    print("ФАЙЛЫ:")
    for path in (p12_path, cer_path, b64_path, sha_path, readme_path):
        print("  ", path)
    print()
    print("ALIAS:", ALIAS)
    print("STORE_PASSWORD:", STORE_PASSWORD)
    print("KEY_PASSWORD:", KEY_PASSWORD)
    print("STORE_TYPE: PKCS12")
    print("CERT_SHA256:", cert_sha256)
    print("CERT_VALID_TO:", cert.not_valid_after_utc.strftime("%d.%m.%Y"))
    print()
    print("ANDROID_KEYSTORE_BASE64 (для секрета):")
    print(base64.b64encode(p12_bytes).decode())
    return 0


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser(description="Ключ подписи BozorTJ (PKCS12)")
    parser.add_argument("--out", default=here, help="куда положить файлы (по умолчанию эта папка)")
    args = parser.parse_args()
    return build(args.out)


if __name__ == "__main__":
    sys.exit(main())
