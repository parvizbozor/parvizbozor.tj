#!/usr/bin/env python3
"""Extract the SHA-256 of the last certificate inside a JKS keystore.

Usage: cert-sha256.py <keystore.jks>
Prints the hex SHA-256 digest of the certificate's DER bytes.
"""
import hashlib
import struct
import sys


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: cert-sha256.py <keystore.jks>", file=sys.stderr)
        return 2
    data = open(sys.argv[1], "rb").read()
    magic, _version, count = struct.unpack_from(">III", data, 0)
    if magic != 0xFEEDFEED:
        print("not a JKS file", file=sys.stderr)
        return 1
    off = 12
    last_cert = b""
    for _ in range(count):
        off += 4  # tag
        alen = struct.unpack_from(">H", data, off)[0]
        off += 2 + alen + 8
        alglen = struct.unpack_from(">H", data, off)[0]
        off += 2 + alglen
        klen = struct.unpack_from(">I", data, off)[0]
        off += 4 + klen
        ccount = struct.unpack_from(">I", data, off)[0]
        off += 4
        for _ in range(ccount):
            ctlen = struct.unpack_from(">H", data, off)[0]
            off += 2 + ctlen
            cl = struct.unpack_from(">I", data, off)[0]
            off += 4
            last_cert = data[off:off + cl]
            off += cl
    print(hashlib.sha256(last_cert).hexdigest())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
