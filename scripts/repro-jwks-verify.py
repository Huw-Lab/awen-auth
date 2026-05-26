#!/usr/bin/env python3
"""Lleolydd consumer-path reproduction. Exit 0 if verify succeeds."""
from __future__ import annotations

import json
import os
import sys
import time

import jwt
from jwt import PyJWKClient

AUTH_JWKS_URL = os.environ.get(
    "AUTH_JWKS_URL",
    "https://awen-auth.huw-a77.workers.dev/.well-known/jwks.json",
)
HEADERS = {
    "User-Agent": os.environ.get("AUTH_JWKS_USER_AGENT", "Awen-Lleolydd/1.0"),
    "Accept": "application/json",
}


def verify_lleolydd_path(token: str) -> dict:
    client = PyJWKClient(AUTH_JWKS_URL, cache_keys=False, headers=HEADERS)
    signing_key = client.get_signing_key_from_jwt(token)
    payload = jwt.decode(
        token,
        signing_key.key,
        algorithms=["EdDSA"],
        options={"require": ["exp", "iat"]},
        leeway=30,
    )
    if payload.get("typ") != "session":
        return {"ok": False, "error": "typ not session"}
    if payload.get("exp", 0) <= time.time():
        return {"ok": False, "error": "expired"}
    return {"ok": True, "tool": payload.get("tool"), "email": payload.get("email")}


def main() -> None:
    token = sys.argv[1] if len(sys.argv) > 1 else None
    if not token:
        print("Usage: repro-jwks-verify.py <session_jwt>", file=sys.stderr)
        sys.exit(2)
    result = verify_lleolydd_path(token)
    print(json.dumps(result, indent=2))
    sys.exit(0 if result.get("ok") else 1)


if __name__ == "__main__":
    main()
