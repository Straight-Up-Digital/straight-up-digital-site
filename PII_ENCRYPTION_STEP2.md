# Website and CRM PII encryption: rollout status

**Updated:** 1 December 2026. This note separates completed schema/key work from application paths that remain unsafe. It is not a production-readiness certificate or legal opinion.

## Current production status

- Production D1 is configured in the EU jurisdiction; ordered migrations `0001` through `0009` have been applied. The migrations are schema-only. No customer rows were imported or transformed in this rollout.
- The CRM Worker is deployed at `https://crm.straightupdigital.co.za`. The last read-only checks returned HTTP 200 for health and `complete:false, configured:false` for setup. No owner account or `CRM_OWNER_SETUP_SECRET` is configured.
- Independent production encryption and lookup keyrings are installed on the website and CRM Workers. Their active key IDs are `enc-prod-20261201` and `lookup-prod-20261201`. Secret values are not in this file or Git. A protected recovery archive exists outside the repository; its locator and recovery material belong in the private operations record, not public source control.
- Website intake writes new D1 enquiry data with the legacy plaintext PII columns blank, an authenticated encrypted payload in `crm_pii_vault`, and a keyed HMAC external identifier. Website Firestore enquiry copies and report payloads are encrypted by their storage adapter. Online report publication is disabled in production.
- The CRM's other API paths are not fully protected. Source review found plaintext or insufficiently reviewed handling for user identity, contact identity and notes, activity summaries/outcomes, finance free text, assignment reasons, commission details, and audit/report fields. The vault schema alone does not protect these routes.
- A production fail-closed API gate has been added to `launch-cleanup`. Unless `CRM_PII_RELEASE_READY` is exactly `true`, production APIs return HTTP 503 except for health and setup-status diagnostics. Wrangler sets the production variable to `false`. This safety change is **not yet deployed**. Do not deploy an unreviewed candidate or turn the gate on; update the gate only after every path is protected and synthetic verification passes.

## Completed and verified work

- Test D1 migrations `0001`–`0009` were applied in order; production migrations `0004`–`0009` were later applied in order and verified in the migration ledger and schema metadata.
- An encrypted pre-migration production D1 snapshot was restore-verified in memory. Keep all backup copies intact; automated backup expiry/retention controls have not been verified.
- Test Worker enrollment, login, invitations, password resets, scrypt re-enrollment, replay rejection, authorized synthetic enquiry decryption, and role checks passed using synthetic records only. Test Worker URLs are disabled after testing.
- `cloudflare/storage.ts` encrypts Firestore enquiry/report payloads and fails closed on missing, corrupt or undecryptable payloads rather than silently omitting a record. The website-to-D1 intake path is covered by synthetic assertions for blank legacy PII columns, an encrypted envelope, keyed identity, and no plaintext fallback.
- Before adding the production API gate and online-only copy tests, local verification passed `npm.cmd test` (141/141), `npm.cmd run check:worker`, and `npm.cmd run crm:dry-run`. Re-run all checks after current changes; the final result must be recorded before merging.

## Non-destructive historical-data hold

1. Do not import, transform, print, copy, or delete values from the configured local SQLite CRM database. Schema/aggregate-only inspection previously reported 2,755 contacts; this is not permission to access their row contents.
2. Firestore history remains uninspected. Do not import, enumerate, print, or delete historical Firestore enquiry/report records as part of this release work.
3. Preserve the encrypted pre-migration D1 snapshot, current R2 objects, local database, and all existing backup archives. Do not infer permission to purge or expire a backup.
4. A complete backup-retention schedule and expiry setting have not been verified. Do not claim that one is configured or promise a fixed deletion date for historical copies.
5. Any later restore or migration requires a separately approved written procedure, verified backup integrity, minimum access, a synthetic rehearsal where possible, reconciliation and rollback steps, and explicit retention/deletion decisions. Until then, no-import/no-delete is the default.

## Required remaining release gates

1. Encrypt every PII-bearing CRM field before storage or keep the responsible route unavailable. Cover both write and read/export/report paths. Prioritize user email/name and login, contact identity/notes, activity text, finance descriptions/references/notes/project fields, assignment reasons, commissions, and audit/report payloads.
2. Add synthetic tests for ciphertext at rest, authorized decrypt, missing/wrong/corrupt-key failures, role/tenant scoping, no partial decrypted page, and PII-free logs/errors. Do not use real customer or representative records.
3. Keep `CRM_PII_RELEASE_READY=false`. Deploy the API hold only from an inspected, fully tested release candidate. Before the gate is enabled, demonstrate all relevant authenticated routes with synthetic records and perform aggregate-only production checks.
4. Run a Firestore persistence and CRM-sync exercise in an isolated non-production project with test credentials. No production historical records may be used for that exercise.
5. Configure the one-time owner setup secret only after all code gates pass. The owner chooses their own name, work email and password and enters them through the HTTPS setup flow. Never invent, request, or store the password in chat, Git, or this file. Do not invite representatives until owner setup and agreement workflows are verified.
6. Verify persistence-failure monitoring and recovery: website email acknowledgement can still occur if durable storage fails, so an email may arrive without a CRM copy.
7. Review POPIA cross-border safeguards, records-management requirements and the final retention schedule with the responsible owner/adviser. Production Firestore region and the mailbox's processing location have not been verified for this note; do not claim South African-only storage.

Production D1 aggregate checks most recently observed zero contacts, website enquiries, PII-vault rows, users and sessions. These counts are point-in-time metadata only. No customer row values were queried, printed, copied, migrated, or deleted during this work. A zero count, successful dry run, key installation, or healthy Worker does not make the CRM ready for customer records.
