#!/usr/bin/env python3
"""Dry-run or owner-authorized import of legacy CRM contacts to the EU CRM Worker."""
from __future__ import annotations

import argparse
import collections
import datetime
import getpass
import hashlib
import http.cookiejar
import json
import re
import sqlite3
import sys
import unicodedata
import urllib.error
import urllib.request
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

CRM_URL = "https://crm.straightupdigital.co.za"
ALLOWED_STAGES = {"new", "contacted", "quoted", "accepted", "live", "lost"}
ALLOWED_LEAD_STATUSES = {
    "new", "contacted", "qualified", "proposal_sent", "active_client", "not_interested", "do_not_contact"
}
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
CENT = Decimal("0.01")
PRECISION_TOLERANCE = Decimal("0.000001")
REQUEST_BATCH_SIZE = 10


class UnsafeSourceRecord(ValueError):
    pass


def default_database() -> Path:
    return Path(__file__).resolve().parents[2] / "business_auditor" / "reports" / "straight_up_digital.sqlite3"


def normalized_email(value: str) -> str | None:
    normalized = unicodedata.normalize("NFKC", value).strip().lower()
    return normalized if normalized and EMAIL_RE.fullmatch(normalized) else None


def normalized_phone(value: str) -> str | None:
    digits = "".join(character for character in value if character in "0123456789")
    if digits.startswith("27"):
        digits = "0" + digits[2:]
    return digits if 7 <= len(digits) <= 15 else None


def amount_to_cents(value: Any) -> int | None:
    if value is None:
        return None
    try:
        amount = Decimal(str(value))
        rounded = amount.quantize(CENT, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        raise UnsafeSourceRecord from None
    if not amount.is_finite() or amount < 0 or abs(amount - rounded) > PRECISION_TOLERANCE:
        raise UnsafeSourceRecord
    cents = int(rounded * 100)
    if cents > 9_000_000_000_000_000:
        raise UnsafeSourceRecord
    return cents


def source_digest(conn: sqlite3.Connection) -> str:
    serialize = getattr(conn, "serialize", None)
    if not callable(serialize):
        raise RuntimeError("The selected Python SQLite build cannot create an in-memory source fingerprint")
    snapshot = serialize()
    digest = hashlib.sha256(snapshot).hexdigest()
    del snapshot
    return digest


def connect_read_only(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError("The selected local CRM database does not exist")
    conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


def preflight(conn: sqlite3.Connection, path: Path) -> tuple[list[dict[str, Any]], dict[str, int], str]:
    integrity = conn.execute("PRAGMA integrity_check").fetchone()
    if not integrity or integrity[0] != "ok":
        raise RuntimeError("The source SQLite integrity check failed")
    foreign_key_violations = sum(1 for _ in conn.execute("PRAGMA foreign_key_check"))
    if foreign_key_violations:
        raise RuntimeError("The source SQLite database contains foreign-key violations")

    source_hash = source_digest(conn)
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(contacts)")}
    required = {
        "id", "business_name", "first_name", "surname", "email", "phone", "location", "town", "website_url",
        "sector", "lead_status", "pipeline_stage", "notes", "audit_score", "report_date", "next_follow_up_date",
        "quote_amount", "monthly_fee", "hosting_enabled", "marketing_consent", "consent_recorded_at", "created_at",
        "updated_at", "found_via",
    }
    if not required.issubset(columns):
        raise RuntimeError("The source CRM schema does not match the reviewed contact mapping")

    counts = collections.Counter()
    email_counts: collections.Counter[str] = collections.Counter()
    phone_counts: collections.Counter[str] = collections.Counter()
    contacts = conn.execute("SELECT * FROM contacts ORDER BY id").fetchall()
    for row in contacts:
        email = normalized_email(str(row["email"] or ""))
        phone = normalized_phone(str(row["phone"] or ""))
        if email:
            email_counts[email] += 1
        elif row["email"]:
            counts["invalid_email"] += 1
        if phone:
            phone_counts[phone] += 1
        elif row["phone"]:
            counts["invalid_phone"] += 1
    counts["contacts"] = len(contacts)
    counts["duplicate_email_excess"] = sum(count - 1 for count in email_counts.values() if count > 1)
    counts["duplicate_phone_excess"] = sum(count - 1 for count in phone_counts.values() if count > 1)
    counts["explicitly_consented"] = sum(int(bool(row["marketing_consent"])) for row in contacts)

    prepared: list[dict[str, Any]] = []
    for row in contacts:
        email_value = str(row["email"] or "")
        phone_value = str(row["phone"] or "")
        email = normalized_email(email_value)
        phone = normalized_phone(phone_value)
        try:
            stage = str(row["pipeline_stage"] or "new")
            status = str(row["lead_status"] or "new")
            if stage not in ALLOWED_STAGES or status not in ALLOWED_LEAD_STATUSES:
                raise UnsafeSourceRecord
            business_name = str(row["business_name"] or "")
            notes = str(row["notes"] or "")
            if not business_name or len(business_name) > 120 or len(notes) > 5000:
                raise UnsafeSourceRecord
            if len(str(row["first_name"] or "")) > 120 or len(str(row["surname"] or "")) > 120:
                raise UnsafeSourceRecord
            if len(email_value) > 254 or len(phone_value) > 40 or len(str(row["website_url"] or "")) > 300:
                raise UnsafeSourceRecord
            if len(str(row["location"] or "")) > 200 or len(str(row["town"] or "")) > 120 or len(str(row["sector"] or "")) > 120:
                raise UnsafeSourceRecord
            if len(str(row["found_via"] or "")) > 120:
                raise UnsafeSourceRecord
            audit_score = row["audit_score"]
            if audit_score is not None and (not isinstance(audit_score, int) or not 0 <= audit_score <= 100):
                raise UnsafeSourceRecord
            audit_date = str(row["report_date"] or "")
            follow_up = str(row["next_follow_up_date"] or "")
            if len(audit_date) > 120 or len(follow_up) > 120:
                raise UnsafeSourceRecord
            legacy_audit_date = ""
            legacy_follow_up_date = ""
            if audit_date:
                try:
                    if datetime.date.fromisoformat(audit_date).isoformat() != audit_date:
                        legacy_audit_date = audit_date
                        audit_date = ""
                except ValueError:
                    legacy_audit_date = audit_date
                    audit_date = ""
                if legacy_audit_date:
                    counts["invalid_audit_date_preserved_encrypted"] += 1
            if follow_up:
                try:
                    if datetime.date.fromisoformat(follow_up).isoformat() != follow_up:
                        legacy_follow_up_date = follow_up
                        follow_up = ""
                except ValueError:
                    legacy_follow_up_date = follow_up
                    follow_up = ""
                if legacy_follow_up_date:
                    counts["invalid_follow_up_date_preserved_encrypted"] += 1
            created_at = str(row["created_at"] or "")
            updated_at = str(row["updated_at"] or "")
            if not created_at or not updated_at:
                raise UnsafeSourceRecord
            try:
                datetime.datetime.fromisoformat(created_at.replace("Z", "+00:00"))
                datetime.datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
            except ValueError:
                raise UnsafeSourceRecord from None
            if row["marketing_consent"] not in (0, 1, None):
                raise UnsafeSourceRecord
            marketing_consent = bool(row["marketing_consent"])
            consent_recorded_at = str(row["consent_recorded_at"] or "")
            if marketing_consent and not consent_recorded_at:
                raise UnsafeSourceRecord
            if not marketing_consent and consent_recorded_at:
                raise UnsafeSourceRecord
            if consent_recorded_at:
                datetime.datetime.fromisoformat(consent_recorded_at.replace("Z", "+00:00"))
            prepared.append({
                "sourceId": str(row["id"]),
                "pii": {
                    "businessName": business_name,
                    "firstName": str(row["first_name"] or ""),
                    "surname": str(row["surname"] or ""),
                    "email": email_value,
                    "phone": phone_value,
                    "location": str(row["location"] or ""),
                    "town": str(row["town"] or ""),
                    "websiteUrl": str(row["website_url"] or ""),
                    "sector": str(row["sector"] or ""),
                    "notes": notes,
                    "legacySource": str(row["found_via"] or "") or "legacy-import",
                    "legacyAuditDate": legacy_audit_date,
                    "legacyNextFollowUpDate": legacy_follow_up_date,
                    "legacyMarketingConsent": marketing_consent,
                    "legacyConsentRecordedAt": consent_recorded_at if marketing_consent else "",
                },
                "indexEmail": bool(email and email_counts[email] == 1),
                "indexPhone": bool(phone and phone_counts[phone] == 1),
                "leadStatus": status,
                "pipelineStage": stage,
                "auditScore": audit_score,
                "auditDate": audit_date,
                "nextFollowUpDate": follow_up,
                "quoteAmountCents": amount_to_cents(row["quote_amount"]),
                "monthlyFeeCents": amount_to_cents(row["monthly_fee"]),
                "hostingEnabled": bool(row["hosting_enabled"]),
                "marketingConsent": False,
                "consentRecordedAt": "",
                "createdAt": created_at,
                "updatedAt": updated_at,
            })
        except (UnsafeSourceRecord, InvalidOperation, ValueError, TypeError):
            pass

    counts["ready_records"] = len(prepared)
    counts["quarantined_records"] = counts["contacts"] - len(prepared)
    counts["source_file_bytes"] = path.stat().st_size
    return prepared, dict(counts), source_hash


def request_json(
    opener: urllib.request.OpenerDirector,
    path: str,
    payload: dict[str, Any],
    csrf_token: str | None = None,
) -> dict[str, Any]:
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Origin": CRM_URL,
        "Referer": CRM_URL + "/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }
    if csrf_token:
        headers["X-CSRF-Token"] = csrf_token
    request = urllib.request.Request(CRM_URL + path, data=body, headers=headers, method="POST")
    try:
        with opener.open(request, timeout=30) as response:
            value = json.loads(response.read())
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"CRM import API returned HTTP {error.code}") from None
    except urllib.error.URLError:
        raise RuntimeError("CRM import API could not be reached over HTTPS") from None
    except json.JSONDecodeError:
        raise RuntimeError("CRM import API returned an invalid response") from None
    if not isinstance(value, dict):
        raise RuntimeError("CRM import API returned an invalid response")
    return value


def execute_import(records: list[dict[str, Any]], source_hash: str, expected_contact_count: int) -> tuple[int, int]:
    cookie_jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie_jar))
    owner_email = input("Owner email: ").strip()
    owner_password = getpass.getpass("Owner password (hidden): ")
    login = request_json(opener, "/api/login", {"email": owner_email, "password": owner_password})
    user = login.get("user")
    if not isinstance(user, dict) or user.get("role") != "owner":
        raise RuntimeError("An authenticated owner account is required for the import")
    csrf_token = login.get("csrf")
    if not isinstance(csrf_token, str) or len(csrf_token) < 32:
        raise RuntimeError("Owner login did not establish an authenticated CRM session")

    inserted = 0
    already_present = 0
    batches = [records[offset:offset + REQUEST_BATCH_SIZE] for offset in range(0, len(records), REQUEST_BATCH_SIZE)]
    for index, batch in enumerate(batches):
        response = request_json(opener, "/api/admin/migration/contacts", {
            "sourceSha256": source_hash,
            "expectedContactCount": expected_contact_count,
            "contacts": batch,
            "complete": index == len(batches) - 1,
        }, csrf_token)
        complete = index == len(batches) - 1
        if response.get("processed") != len(batch) or response.get("complete") is not complete:
            raise RuntimeError(f"CRM import stopped at batch {index + 1}; rerun is safe and idempotent")
        inserted += int(response.get("inserted", 0))
        already_present += int(response.get("alreadyPresent", 0))
        if (index + 1) % 25 == 0 or index + 1 == len(batches):
            print(f"Processed batches: {index + 1}/{len(batches)}; inserted: {inserted}; already present: {already_present}")
    return inserted, already_present


def main() -> int:
    parser = argparse.ArgumentParser(description="Review or import legacy CRM contacts without exporting PII to files.")
    parser.add_argument("--database", type=Path, default=default_database(), help="Read-only local SQLite source")
    parser.add_argument("--execute", action="store_true", help="Run the owner-authenticated EU production import")
    args = parser.parse_args()

    conn = connect_read_only(args.database)
    try:
        records, counts, source_hash = preflight(conn, args.database)
    finally:
        conn.close()
    print(json.dumps({
        "source_sha256": source_hash,
        "source_file_bytes": counts["source_file_bytes"],
        "counts": {key: value for key, value in counts.items() if key != "source_file_bytes"},
        "pii_printed": False,
        "pii_written_to_disk": False,
        "target": CRM_URL,
        "mode": "execute" if args.execute else "dry-run",
    }, sort_keys=True))

    if counts["quarantined_records"] or counts["ready_records"] != counts["contacts"]:
        print("Import is blocked: one or more source rows need owner review.", file=sys.stderr)
        return 2
    if not args.execute:
        return 0
    confirmation = input(f"Type IMPORT {source_hash[:12]} CONTACTS TO EU PRODUCTION to continue: ")
    if confirmation != f"IMPORT {source_hash[:12]} CONTACTS TO EU PRODUCTION":
        print("Import cancelled.")
        return 1
    inserted, already_present = execute_import(records, source_hash, counts["contacts"])
    print(json.dumps({
        "complete": True,
        "inserted": inserted,
        "already_present": already_present,
        "source_sha256": source_hash,
        "pii_printed": False,
    }, sort_keys=True))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, sqlite3.Error, RuntimeError) as error:
        print(f"CRM contact import stopped: {error}", file=sys.stderr)
        raise SystemExit(2)
