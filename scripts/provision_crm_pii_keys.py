#!/usr/bin/env python3
"""Provision production-only CRM PII keys without printing or saving plaintext keys.

The encrypted key archive is protected by the established CRM R2 recovery root,
written with restrictive Windows ACLs, and verified in the EU R2 backup bucket.
Wrangler receives secrets over stdin. Run from the project root with the business_auditor
virtual environment. No customer database rows are read or modified.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

BUSINESS_DIR = Path(r"C:\Users\Saint\business_auditor")
PROJECT_DIR = Path(r"C:\Users\Saint\straight-up-digital-launch")
KEY_DIR = BUSINESS_DIR / "backups" / "encrypted_local" / "production_pii_keys"
MAGIC = b"SUDPIIKEY1"
AAD = b"StraightUpDigital.CRM.ProductionPIIKeyArchive.v1"
REQUIRED = {
    "CRM_PII_ENCRYPTION_KEYRING_JSON",
    "CRM_PII_ACTIVE_ENCRYPTION_KEY_ID",
    "CRM_PII_LOOKUP_KEYRING_JSON",
    "CRM_PII_ACTIVE_LOOKUP_KEY_ID",
}
WORKERS = {
    "website": PROJECT_DIR / "wrangler.jsonc",
    "crm": PROJECT_DIR / "crm-worker" / "wrangler.jsonc",
}
R2_PREFIX = "keyrings/production/crm-pii/"


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def seal(root: bytes, plaintext: bytes) -> bytes:
    nonce = secrets.token_bytes(12)
    return MAGIC + nonce + AESGCM(root).encrypt(nonce, plaintext, AAD)


def unseal(root: bytes, envelope: bytes) -> bytes:
    if not envelope.startswith(MAGIC) or len(envelope) < len(MAGIC) + 12 + 16:
        raise ValueError("PII key archive header is invalid")
    start = len(MAGIC)
    nonce = envelope[start:start + 12]
    return AESGCM(root).decrypt(nonce, envelope[start + 12:], AAD)


def validate_archive(root: bytes, envelope: bytes) -> tuple[dict[str, str], dict[str, str]]:
    payload = json.loads(unseal(root, envelope))
    if payload.get("environment") != "production":
        raise ValueError("Key archive environment is not production")
    values = payload.get("worker_secrets")
    if not isinstance(values, dict) or set(values) != REQUIRED:
        raise ValueError("Key archive has an unexpected secret set")
    enc_id = values["CRM_PII_ACTIVE_ENCRYPTION_KEY_ID"]
    lookup_id = values["CRM_PII_ACTIVE_LOOKUP_KEY_ID"]
    enc_ring = json.loads(values["CRM_PII_ENCRYPTION_KEYRING_JSON"])
    lookup_ring = json.loads(values["CRM_PII_LOOKUP_KEYRING_JSON"])
    for key_id, ring in ((enc_id, enc_ring), (lookup_id, lookup_ring)):
        if not isinstance(ring, dict) or set(ring) != {key_id}:
            raise ValueError("Keyring and active ID do not match")
        decoded = base64.urlsafe_b64decode(ring[key_id] + "=")
        if len(decoded) != 32:
            raise ValueError("A production PII key is not 32 bytes")
    if enc_ring[enc_id] == lookup_ring[lookup_id]:
        raise ValueError("Encryption and lookup keys must be distinct")
    return payload, values


def new_archive(root: bytes) -> tuple[str, dict[str, str], bytes]:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    enc_id = f"enc-prod-{stamp[:8]}"
    lookup_id = f"lookup-prod-{stamp[:8]}"
    enc_key = secrets.token_bytes(32)
    lookup_key = secrets.token_bytes(32)
    values = {
        "CRM_PII_ENCRYPTION_KEYRING_JSON": json.dumps({enc_id: b64url(enc_key)}, separators=(",", ":")),
        "CRM_PII_ACTIVE_ENCRYPTION_KEY_ID": enc_id,
        "CRM_PII_LOOKUP_KEYRING_JSON": json.dumps({lookup_id: b64url(lookup_key)}, separators=(",", ":")),
        "CRM_PII_ACTIVE_LOOKUP_KEY_ID": lookup_id,
    }
    payload = {
        "format": "SUD production CRM PII key archive v1",
        "environment": "production",
        "created_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "worker_secrets": values,
    }
    archive_name = f"production-crm-pii-{stamp}.sudpii"
    envelope = seal(root, json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    validate_archive(root, envelope)
    return archive_name, values, envelope


def ensure_archive_file(path: Path, envelope: bytes) -> None:
    from backup_crm_encrypted import secure_directory
    from r2_credential_envelope import secure_file

    secure_directory(path.parent)
    if path.exists():
        if path.read_bytes() != envelope:
            raise FileExistsError("Refusing to overwrite an existing production PII key archive")
        return
    temp = path.with_suffix(path.suffix + ".tmp")
    if temp.exists():
        raise FileExistsError("A temporary key archive already exists; inspect it before retrying")
    temp.write_bytes(envelope)
    secure_file(temp)
    os.replace(temp, path)
    secure_file(path)
    if path.read_bytes() != envelope:
        raise RuntimeError("Encrypted local key archive verification failed")


def upload_and_verify_r2(path: Path, envelope: bytes) -> str:
    from backup_crm_r2 import BUCKET, r2_client

    key = R2_PREFIX + path.name
    client = r2_client()
    try:
        response = client.get_object(Bucket=BUCKET, Key=key)
        existing = response["Body"].read()
        if existing != envelope:
            raise RuntimeError("An R2 object already exists at the key archive path with different content")
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        if code not in {"404", "NoSuchKey", "NotFound"}:
            raise RuntimeError("Could not check the R2 key archive") from None
        client.put_object(Bucket=BUCKET, Key=key, Body=envelope, ContentType="application/octet-stream")
        response = client.get_object(Bucket=BUCKET, Key=key)
        existing = response["Body"].read()
        if existing != envelope:
            raise RuntimeError("R2 encrypted key archive read-back did not match")
    return key


def install_worker_secrets(label: str, config: Path, values: dict[str, str]) -> None:
    relative = config.relative_to(PROJECT_DIR).as_posix()
    command = f'npm.cmd exec -- wrangler secret bulk --env production --config "{relative}"'
    env = os.environ.copy()
    env["CI"] = "true"
    completed = subprocess.run(
        command,
        cwd=str(PROJECT_DIR),
        input=json.dumps(values, separators=(",", ":")),
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        shell=True,
        env=env,
        timeout=120,
        check=False,
    )
    if completed.returncode != 0:
        # Do not echo Wrangler output because it may include user-supplied secret text.
        raise RuntimeError(f"Wrangler secret bulk failed for {label} Worker (exit {completed.returncode})")
    verify = subprocess.run(
        f'npm.cmd exec -- wrangler secret list --env production --config "{relative}"',
        cwd=str(PROJECT_DIR),
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        shell=True,
        env=env,
        timeout=120,
        check=False,
    )
    if verify.returncode != 0:
        raise RuntimeError(f"Could not verify secret names for {label} Worker (exit {verify.returncode})")
    try:
        names = {item["name"] for item in json.loads(verify.stdout)}
    except Exception:
        raise RuntimeError(f"Secret-name verification response was invalid for {label} Worker") from None
    if not REQUIRED.issubset(names):
        raise RuntimeError(f"One or more required PII secret names are missing on the {label} Worker")


def provision() -> dict[str, object]:
    sys.path.insert(0, str(BUSINESS_DIR))
    from backup_crm_r2 import load_recovery_root

    root = load_recovery_root()
    if len(root) != 32:
        raise ValueError("The established recovery root has an invalid length")
    existing = sorted(KEY_DIR.glob("production-crm-pii-*.sudpii"), key=lambda p: p.name)
    if existing:
        path = existing[-1]
        envelope = path.read_bytes()
        payload, values = validate_archive(root, envelope)
        if payload.get("environment") != "production":
            raise ValueError("Existing archive is not production-scoped")
    else:
        name, values, envelope = new_archive(root)
        path = KEY_DIR / name
        payload, values = validate_archive(root, envelope)
        ensure_archive_file(path, envelope)

    # Establish and verify the encrypted off-device recovery copy before changing Workers.
    ensure_archive_file(path, envelope)
    r2_key = upload_and_verify_r2(path, envelope)
    archive_sha256 = hashlib.sha256(envelope).hexdigest()

    installed: list[str] = []
    for label, config in WORKERS.items():
        install_worker_secrets(label, config, values)
        installed.append(label)

    return {
        "provisioned": True,
        "environment": "production",
        "encryption_key_id": values["CRM_PII_ACTIVE_ENCRYPTION_KEY_ID"],
        "lookup_key_id": values["CRM_PII_ACTIVE_LOOKUP_KEY_ID"],
        "encrypted_archive": str(path),
        "r2_object": r2_key,
        "encrypted_archive_sha256": archive_sha256,
        "matching_worker_secret_names_verified": installed,
        "plaintext_keys_printed_or_written": False,
    }


def self_test() -> None:
    root = secrets.token_bytes(32)
    sample = {"environment": "production", "worker_secrets": {name: "synthetic" for name in REQUIRED}}
    envelope = seal(root, json.dumps(sample).encode("utf-8"))
    if json.loads(unseal(root, envelope)) != sample:
        raise RuntimeError("Synthetic archive round-trip failed")
    try:
        unseal(secrets.token_bytes(32), envelope)
    except Exception:
        pass
    else:
        raise RuntimeError("Wrong-key rejection failed")
    print("synthetic_archive_roundtrip=true; wrong_key_rejected=true; no production secrets or files touched")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--self-test", action="store_true")
    group.add_argument("--provision", action="store_true")
    args = parser.parse_args()
    try:
        if args.self_test:
            self_test()
        else:
            result = provision()
            print(json.dumps(result, indent=2))
    except Exception as exc:
        print(f"PII key provisioning failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
