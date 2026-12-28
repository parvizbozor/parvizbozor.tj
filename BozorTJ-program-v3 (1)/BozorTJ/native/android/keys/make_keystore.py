#!/usr/bin/env python3
"""Generate a release signing keystore for BozorTJ Android.

Produces a JKS keystore (same binary format keytool writes) + PKCS12 backup.
The keystore file is the app signing identity: whoever has it can sign updates.
"""
import base64
import hashlib
import os
import struct
import sys
from datetime import datetime, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
ALIAS = "bozortj"
STORE_PASSWORD = "bozortj123"
KEY_PASSWORD = "bozortj123"


def write_utf(buf: bytearray, text: str) -> None:
    b = text.encode("utf-8")
    buf += struct.pack(">H", len(b))
    buf += b


def main() -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "BozorTJ"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "BozorTJ"),
        x509.NameAttribute(NameOID.COUNTRY_NAME, "TJ"),
    ])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now.replace(year=now.year + 100))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )

    spki = key.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    cert_der = cert.public_bytes(serialization.Encoding.DER)

    # --- JKS binary layout (private key entry only) ---
    buf = bytearray()
    buf += struct.pack(">I", 0xFEEDFEED)  # magic
    buf += struct.pack(">I", 2)          # version
    buf += struct.pack(">I", 1)          # entry count
    buf += struct.pack(">I", 1)          # tag: private key entry
    write_utf(buf, ALIAS)
    buf += struct.pack(">q", int(now.timestamp() * 1000))  # creation date (ms)
    write_utf(buf, "RSA")               # algorithm
    buf += len(spki).to_bytes(4, "big") + spki               # key bytes (X.509 SPKI)
    buf += struct.pack(">I", 1)         # chain count
    write_utf(buf, "X.509")
    buf += len(cert_der).to_bytes(4, "big") + cert_der      # cert chain

    jks_path = os.path.join(OUT_DIR, "bozortj-release.jks")
    with open(jks_path, "wb") as f:
        f.write(bytes(buf))

    p12_path = os.path.join(OUT_DIR, "bozortj-release.p12")
    with open(p12_path, "wb") as f:
        f.write(pkcs12.serialize_key_and_certificates(
            b"bozortj", key, cert, None,
            serialization.BestAvailableEncryption(KEY_PASSWORD.encode()),
        ))

    cert_sha256 = hashlib.sha256(cert_der).hexdigest()
    jks_b64 = base64.b64encode(bytes(buf)).decode()
    print("KEYSTORE_FILE:", jks_path)
    print("KEYSTORE_BACKUP_P12:", p12_path)
    print("ALIAS:", ALIAS)
    print("STORE_PASSWORD:", STORE_PASSWORD)
    print("KEY_PASSWORD:", KEY_PASSWORD)
    print("CERT_SHA256:", cert_sha256)
    print("KEYSTORE_BASE64:")
    print(jks_b64)


if __name__ == "__main__":
    sys.exit(main())
