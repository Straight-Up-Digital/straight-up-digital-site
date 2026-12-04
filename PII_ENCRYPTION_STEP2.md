# Website and CRM PII encryption: rollout status

**Updated:** 3 December 2026. This note separates completed schema/key work from application paths that remain unsafe. It is not a production-readiness certificate or legal opinion.

## Current production status

- Production D1 is configured in the EU jurisdiction; ordered migrations `0001` through `0009` have been applied. The migrations are schema-only. No customer rows were imported or transformed in this rollout.
- The reviewed CRM Worker is deployed at `https://crm.straightupdigital.co.za` as version `cf82ed14-67fa-432e-a90a-82f39cbb13ef` with `CRM_PII_RELEASE_READY=false`. Read-only checks return HTTP 200 for health, `complete:true, configured:false` for setup, and HTTP 503 for contacts. The initial owner account exists; the one-time setup secret is absent.
- Independent production encryption and lookup keyrings are installed on the website and CRM Workers. Their active key IDs are `enc-prod-20261201` and `lookup-prod-20261201`. Secret values are not in this file or Git. A protected recovery archive exists outside the repository; its locator and recovery material belong in the private operations record, not public source control.
- Website intake writes new D1 enquiry data with the legacy plaintext PII columns blank, an authenticated encrypted payload in `crm_pii_vault`, and a keyed HMAC external identifier. Website Firestore enquiry copies and report payloads are encrypted by their storage adapter. Online report publication is disabled in production.
- Aggregate-only production D1 checks on 3 December found one owner, zero representatives, zero contacts, zero website enquiries, zero migration runs, and zero signed agreements. No row values were read; the D1 query reported `rows_written=0` and `changed_db=false`.
- The deployed CRM code encrypts user profiles, contact identities/notes, activity text, and finance descriptions/references/notes/project free text in the PII vault. Login uses keyed email lookups; ordinary identity columns remain non-plaintext. Enquiry conversion is owner-only and writes encrypted contact/activity payloads with lookup hashes. Assignment reasons are fixed non-PII choices, and commission references/notes are not copied into plaintext ledger columns.
- The production review records the marketing Worker's `CRM_DB` binding as active, and the root Wrangler configuration includes that binding. No production enquiry has been submitted; a production intake and its email/Firestore side effects have not been verified. The API gate must remain closed until the website-to-CRM intake and owner workflow are approved and exercised.
- Audit/report-file data workflows are not implemented in the CRM Worker. Keep those routes unavailable; the vault schema by itself does not protect historical records or any future report/export path.

## Completed and verified work

- Test D1 migrations `0001`–`0009` were applied in order; production migrations `0004`–`0009` were later applied in order and verified in the migration ledger and schema metadata.
- An encrypted pre-migration production D1 snapshot was restore-verified in memory. Keep all backup copies intact; automated backup expiry/retention controls have not been verified.
- Test Worker enrollment, login, invitations, password resets, scrypt re-enrollment, replay rejection, authorized synthetic enquiry decryption, and role checks passed using synthetic records only. Test Worker URLs are disabled after testing.
- `cloudflare/storage.ts` encrypts Firestore enquiry/report payloads and fails closed on missing, corrupt or undecryptable payloads rather than silently omitting a record. The website-to-D1 intake path is covered by synthetic assertions for blank legacy PII columns, an encrypted envelope, keyed identity, and no plaintext fallback.
- Current local verification passed `npm.cmd test` (173/173), `npm.cmd run check:worker`, `npm.cmd run check` (0 errors; 0 hints), `npm.cmd run crm:dry-run`, and `npm.cmd run worker:dry-run`. These are code/build checks with synthetic data; they do not prove a production intake, owner login, restore, or legal release.

## Non-destructive historical-data hold

1. A read-only contact-import preflight was run at the owner's request. It read source records in memory but printed no PII and wrote no PII or source changes. The aggregate result was 2,755 ready contacts, zero quarantined, one duplicate-email excess, 74 duplicate-phone excesses, and five historical consent records. No production import has occurred. Do not print or copy contact values, or delete any local source/backup data.
2. Firestore history remains uninspected. Do not import, enumerate, print, or delete historical Firestore enquiry/report records as part of this release work.
3. Preserve the encrypted pre-migration D1 snapshot, current R2 objects, local database, and all existing backup archives. Do not infer permission to purge or expire a backup.
4. A complete backup-retention schedule and expiry setting have not been verified. Do not claim that one is configured or promise a fixed deletion date for historical copies.
5. Any later restore or migration requires a separately approved written procedure, verified backup integrity, minimum access, a synthetic rehearsal where possible, reconciliation and rollback steps, and explicit retention/deletion decisions. Until then, no-import/no-delete is the default.

## Required remaining release gates

1. Keep future audit/report/import/export routes unavailable until they have equivalent encryption, scoped reads, retention/deletion, and synthetic tests.
2. Expand synthetic verification to cover the full production D1 path, key rotation, role/tenant scoping, partial-page failure, and PII-free logs/errors. Do not use real customer or representative records.
3. Keep `CRM_PII_RELEASE_READY=false`. Before enabling the gate, exercise website intake, enquiry conversion, authenticated owner/representative workflows, and recovery on the approved synthetic D1; perform aggregate-only production checks.
4. Run a Firestore persistence and CRM-sync exercise in an isolated non-production project with test credentials. No production historical records may be used for that exercise.
5. Initial owner setup is complete and its one-time secret has been removed. The production workflow gate remains closed. Do not invite representatives until the release gates pass and each representative's signed commission agreement is verified.
6. Verify persistence-failure monitoring and recovery: website email acknowledgement can still occur if durable storage fails, so an email may arrive without a CRM copy.
7. Review POPIA cross-border safeguards, records-management requirements and the final retention schedule with the responsible owner/adviser. Production Firestore region and the mailbox's processing location have not been verified for this note; do not claim South African-only storage.

Production D1 aggregate checks most recently observed one owner and zero representatives, contacts, website enquiries, migration runs, and signed agreements. These counts are point-in-time metadata only; those production queries did not retrieve customer row values. No source or production customer data was printed, copied, migrated, or deleted. A zero count, successful dry run, key installation, or healthy Worker does not make the CRM ready for customer records.
