# Production CRM D1 Migration Compatibility Review

**Review date:** 2026-11-30
**Scope:** Production migrations `0004` through `0009`
**Database:** `straight-up-digital-crm-eu` (`9aa8f292-532e-4e94-91cf-dfe79b4349ef`), D1 region `EEUR`
**Current verdict (1 December 2026):** Migrations `0001`–`0009` are applied; the CRM Worker and fail-closed API gate are deployed with `CRM_PII_RELEASE_READY=false`. The owner setup secret/account remain absent. The website Worker's EU D1 binding is active, but no production synthetic enquiry was sent; privacy/retention, historical-data migration, owner bootstrap, and representative onboarding remain outstanding. The CRM is not ready for customer records; see the latest addendum below.

## Pre-execution summary (historical; superseded by execution addenda)

The production migration ledger records `0001_crm.sql`, `0002_secure_crm.sql`, and `0003_enquiry_website_url.sql` as applied. Migrations `0004` through `0009` are pending. The live D1 schema contains the referenced baseline tables, and the captured columns/keys generally support the additive changes. The main rollout stop is `0007_payment_commission_workflow.sql`, whose own comment says to use the approved EU test D1 first and not apply it to production yet. Do not skip `0007` and apply later migrations out of order.

There is no unconditional schema blocker identified for `0004`, `0005`, `0006`, `0008`, or `0009`, but they have material preflight and runtime-validation requirements. The captured production baseline lacks `audit_bonus_cents`, but migration `0004` adds it with a zero default. Therefore `0005` is compatible when applied in ledger order after `0004`; it must not be run standalone against the `0001`-`0003` baseline. Verify the post-`0004` schema and check for partial-apply state before applying `0005`.

## Production evidence and privacy boundary

The review queried Cloudflare D1 schema metadata and the migration ledger using SELECT-only statements. The schema query read `sqlite_schema`; no customer row values were queried. Aggregate-only checks observed zero CRM users, zero sessions, and zero owners at the time of review. These are point-in-time observations and are not guarantees about the state at migration time.

The snapshot shows `crm_users` with composite primary key `(tenant_id,id)` and an existing unique index on `(tenant_id, lower(email))`; `crm_sessions` currently lacks `tenant_id` and `csrf_hash`; `crm_commissions` and `crm_payments` have their baseline composite-key schemas; `crm_website_enquiries` lacks `assigned_user_id`; `crm_contacts` already has `assigned_user_id`; `crm_quotes` lacks `accepted_at`; and the PII vault tables do not yet exist. No production migration was executed, no schema was changed, and no customer data was migrated.

Detailed schema evidence and the exact read-only queries are saved in the [production schema snapshot](/C:/Users/Saint/Documents/Manus/2026-11-24/QEAIw9/production-d1-schema-snapshot.txt).

## Per-migration assessment

| Migration | Assessment | Key compatibility result |
|---|---|---|
| `0004_crm_auth_commissions_queues.sql` | **Compatible with conditions** | Targets existing tables. Added non-null fields have defaults that satisfy their checks, and the newly declared composite foreign keys match existing `(tenant_id,id)` parent keys. The unique normalized-email index needs a just-in-time duplicate preflight and application writes must always populate canonical `email_normalized`. Verify D1 migration-runner transaction and `PRAGMA foreign_keys` behavior. |
| `0005_unique_audit_bonus_per_audit.sql` | **Compatible in order after `0004`** | `0004` adds `audit_bonus_cents` with default `0`, satisfying the index dependency when the migrations run in order. Do not apply `0005` standalone to the current baseline. Check for partial-apply state and index-name conflicts before any retry. |
| `0006_single_owner_guard.sql` | **Compatible with conditions** | Uses existing `crm_users.tenant_id` and `role` columns. The owner-only partial unique index is structurally appropriate, but recheck for duplicate owners and index-name occupancy immediately before application, and validate D1 acceptance of the partial index. |
| `0007_payment_commission_workflow.sql` | **Blocked for production** | The migration itself says it is for the approved EU test D1 first and “do not apply to production yet.” Its added columns and defaults are structurally compatible with the captured `crm_payments` and `crm_quotes` tables, but that does not override the explicit production restriction. Resolve or formally revise the restriction before production rollout. |
| `0008_pii_vault.sql` | **Compatible with conditions** | Creates absent tables; the lookup table's composite foreign key matches the composite primary key created on the vault table. Validate D1 constraint behavior and ensure application encryption, key handling, polymorphic entity validation, and identity-hash uniqueness semantics are ready before enabling writes or importing customer data. |
| `0009_password_hash_schemes.sql` | **Compatible with conditions** | `crm_users.password_scheme` is absent in the captured schema, and the `pbkdf2_sha256` default satisfies the new CHECK. Apply only after `0004` through `0008`, then confirm no earlier pending migration introduced the column. |

## Findings requiring action before any production rollout

### Critical: production restriction in `0007`

Do not apply `0007` to production as written. It explicitly limits initial use to the approved EU test D1 and says not to apply to production yet. Because the production migration ledger requires ordered application, do not skip `0007` to apply `0008` or `0009`. The restriction needs to be resolved before proceeding.

### Major: unique-index and partial-application preflights

For `0004`, `email_normalized` is added with an empty-string default before a unique index is created on `(tenant_id,email_normalized)`. More than one existing user per tenant with that default would prevent index creation. The aggregate snapshot observed no users, but recheck immediately before applying and control writes through the change. Afterward, every user create or email change must write a canonical, non-empty normalized value consistent with the existing `lower(email)` uniqueness constraint.

For `0005`, migration `0004` already adds `audit_bonus_cents` as `INTEGER NOT NULL DEFAULT 0 CHECK (audit_bonus_cents >= 0)`, so the index prerequisite is met when `0005` follows `0004`. Check whether `audit_conversion_id` was already added and whether the intended index name is occupied before retrying: the column addition is not guarded by `IF NOT EXISTS`, so a partially applied run may not be safely rerunnable. The payment-clear code supplies a verified audit ID for an audit bonus, and the unique index protects against duplicate positive bonuses for the same audit.

For `0006`, recheck that no tenant has multiple owners immediately before creating the partial unique index. Coordinate owner-creation writes through index installation, and confirm that any existing same-name index has the intended definition.

### Major: D1 runtime and migration-runner behavior not proven

The schema snapshot establishes the current D1 schema, not whether every pending statement has been accepted by the production D1 runtime. In particular, validate the exact partial-index statements, the `0004` `PRAGMA foreign_keys` line, transaction handling, and enforcement of the declared CHECK, foreign-key, and cascade behavior through the approved target-equivalent migration path. Do not treat structural SQLite compatibility as proof of production execution.

### Major: PII-vault application controls

`0008` is additive DDL and does not import or transform data. Its ciphertext prefix check does not prove that payloads are encrypted or that keys are correct, and its polymorphic entity reference is not tied by a foreign key to every CRM entity table. Before enabling writes or importing records, verify that application code encrypts before storage, handles key IDs and rotation, validates entity references, and deliberately handles duplicate lookup hashes and multiple identities.

## Recommended sequence and gates

1. Keep production unchanged while the `0007` test-only restriction remains unresolved.
2. Before any authorized application, re-read the migration ledger and schema metadata. Take the normal production backup and use the approved migration runner.
3. Apply in ledger order only. Verify the schema after `0004`; confirm `audit_bonus_cents` and the expected index state before `0005`. Recheck normalized-email and owner uniqueness conditions immediately before the relevant indexes are created.
4. Apply `0007` to production only after its test-only restriction is formally resolved. Do not skip it to reach later migrations.
5. Before `0008`-related application writes or data import, verify the application-level encryption and identity lookup controls. Before `0009`, verify `password_scheme` is still absent.
6. After each migration, confirm the migration ledger and intended table/index definitions using metadata-only inspection. This review did not authorize or perform any migration.

## Review notes

The production evidence was captured on 2026-11-30. User/session counts can change between review and deployment; rerun the required aggregate-only checks immediately before any migration that depends on them. No code changes, migration applications, or production data changes were made for this review. The report is a compatibility assessment, not authorization to deploy and not a substitute for validating the target D1 migration runner.


## Production execution addendum — 30 November 2026, 14:45 SAST

This addendum supersedes the preflight's pending-migration status above. The user explicitly requested production deployment. Wrangler 4.163.0 applied `0004_crm_auth_commissions_queues.sql`, `0005_unique_audit_bonus_per_audit.sql`, `0006_single_owner_guard.sql`, `0007_payment_commission_workflow.sql`, `0008_pii_vault.sql`, and `0009_password_hash_schemes.sql` in order to the production D1 database. All six reported success. A fresh D1 ledger read confirms `0001`–`0009`; metadata-only schema inspection confirms the expected CRM, PII-vault, lookup-hash, and index objects. The independent encrypted pre-migration snapshot in EU R2 was already restore-verified. Wrangler's command indicated its automatic backup step, but that separate backup's availability was not independently verified.

Post-migration aggregate-only counts returned zero for `crm_contacts`, `crm_website_enquiries`, `crm_pii_vault`, `crm_users`, and `crm_sessions`. No customer row values were queried, printed, or migrated. The query says nothing about historical Firestore records.

The CRM Worker has not been deployed, and `crm.straightupdigital.co.za` has not been activated. The existing production website Worker's read-only secret-name inventory did not include the four required PII keyring/active-ID secrets. No production secrets were provisioned or changed, and no CRM owner account was created. A production CRM `wrangler deploy --dry-run` bundled successfully; this was not a deployment.

**Migration conclusion:** production D1 schema compatibility is now proven for this environment by successful ordered execution, not just inferred from SQLite structure. `0007`'s test-first comment was reconciled in the local migration source; its executable SQL was unchanged.

**CRM release remains blocked:** provision recoverable production-only PII keyrings and matching Worker secrets; finish/review encryption across non-enquiry CRM PII paths; resolve historical Firestore-data treatment/retention; configure and execute one-time owner bootstrap; deploy the CRM Worker/route; then run authenticated synthetic smoke tests and failure-recovery checks. Do not mistake the schema migration for a live CRM release. Local tests passed 141/141, Worker check passed, CRM dry-run passed, and test D1 is current through `0009`. The project working tree remains dirty; nothing was staged, committed, or pushed.


## Production CRM Worker deployment addendum — 1 December 2026, 02:21 SAST

Superseding the pre-deployment status in the earlier addenda: the CRM Worker has been deployed to `https://crm.straightupdigital.co.za`, version `19b28931-05f2-43ce-86ec-049974f716aa`. Read-only health and setup checks returned HTTP 200. Health reported production; setup returned `complete:false, configured:false`, confirming no owner account and no configured one-time setup secret. Production PII keyring secrets are installed on both the website and CRM Workers; only secret names were checked, never their values. The encrypted recovery archive was verified in the protected local directory and private EU R2 bucket, SHA-256 `d02c943e2bbea21a3d4034de9e25882c0c64695b49996a3d20000ca78b353d79`; active key IDs are `enc-prod-20261201` and `lookup-prod-20261201`.

The production D1 migration ledger remains verified through `0009`. The aggregate-only post-migration check observed zero contacts, website enquiries, vault rows, users, and sessions. No customer row values were queried or changed during this continuation, and no Firestore history was inspected.

**Current release verdict: deployed, but not ready for customer records or representative onboarding.** Source-only review found remaining unencrypted application paths: `crm_contacts` identity columns and contact notes, activity summary/outcome text, `crm_users` email/full name, finance descriptions/references/notes/project fields, assignment reason, and unresolved audit/report payload paths. Relevant reviewed paths include `crm-worker/src/index.ts:63-99,233-238,298-353`, `crm-worker/src/enquiries.ts:52-57`, and `crm-worker/src/finance.ts:43-51,54-186`. The vault schema permits entity types but does not automatically protect those paths. The next code release must encrypt or otherwise safely eliminate these plaintext reads/writes, cover every read/report/export path, and pass synthetic tests before real records are entered.

The one-time owner setup secret and owner account have deliberately not been created while the reviewed PII blockers remain open. Historical Firestore records and backup retention/disposition remain uninspected and require a separately controlled plan. Do not import customer records, issue representative logins, or claim customer-ready status. The full path findings and privacy boundary are recorded in `PII_ENCRYPTION_STEP2.md`. No commit or push was made; the working tree remains dirty.


Local verification on 1 December 2026 passed `npm.cmd test` (141/141), `npm.cmd run check:worker`, and `npm.cmd run crm:dry-run` against the test environment. The provisioning helper's `py_compile`, synthetic archive round-trip/wrong-key checks, and UTF-8 replacement-decoding smoke test also passed using the established `business_auditor` virtual environment. No production provisioning command was rerun, and no production secret values were read or changed.

## CRM PII protection and locked deployment addendum — 1 December 2026

The CRM Worker was redeployed as version `d2078ae6-776d-4f78-9642-6af7817faec9`. Production checks after deployment returned HTTP 200 for `/api/health`, `complete:false, configured:false` for `/api/setup/status`, and HTTP 503 for `/api/contacts`. The workflow gate remains closed. The production secret-name inventory still contains the four encryption/lookup key settings but no `CRM_OWNER_SETUP_SECRET`; secret values were not read or changed.

The deployed code encrypts user profiles, contact identity/notes, activity text, enquiry conversion payloads, and finance free text. Login uses keyed email digests; contact conversion is owner-only and idempotent; arbitrary assignment reasons are replaced with a fixed set of non-PII choices. Commission references and notes are no longer copied into plaintext ledger columns. Audit/report-file/import/export workflows remain unavailable rather than being represented as protected.

The website Worker's production `CRM_DB` binding is active. Encrypted intake was validated against the isolated EU test D1 using synthetic data, then the test records were deleted and zero counts verified. No production synthetic enquiry was submitted because it would send a real email and write a Firestore record requiring authenticated cleanup. No local SQLite or Firestore history was migrated or deleted. The historical-data hold and the need for POPIA cross-border/retention review remain in force.

Current verification passed `npm.cmd test` (147/147), `npm.cmd run check:worker`, `npm.cmd run crm:dry-run`, a production CRM dry run, and `npm.cmd run worker:dry-run`. These used synthetic/local data and did not verify production website intake, owner login, representative commission agreements, backup retention, or legal compliance. The working tree remains dirty; edits were not committed, pushed, or merged.

## Local-only commission agreement workflow update

The local CRM source now includes owner-only commission agreement creation/listing and effective-period closure, including terms validation, overlap protection, a signed-document SHA-256 reference, and audit events. The Team Access UI requires the owner to enter the terms, fingerprint, and an explicit signed-copy verification confirmation; it does not upload or attest to a legal document. Commission clearing selects the verified agreement effective on the payment's cleared date, preserving historical terms rather than requiring the user's current agreement pointer.

Verification on this local change set passed `npm.cmd test` (155/155), `npm.cmd run check:worker`, `npm.cmd run crm:dry-run`, and `npm.cmd run worker:dry-run`. Focused agreement/payment tests passed 10/10 and owner UI JavaScript syntax checks passed. These changes remain local and have not been deployed. The production gate remains closed; this work does not establish a local-data migration, owner setup, representative onboarding, complete local feature parity, backup/restore readiness, or POPIA compliance.

## CRM Worker gated deployment — 1 December 2026, 18:59 SAST

The tested CRM Worker and owner UI assets were deployed to `crm.straightupdigital.co.za` as version `d29cac97-7444-4bb6-a298-813a77fa2c66`. The production configuration still sets `CRM_PII_RELEASE_READY=false`. Read-only verification returned HTTP 200 from `/api/health`, `complete:false, configured:false` from `/api/setup/status`, and HTTP 503 from `/api/contacts`. The new owner lead and agreement assets returned HTTP 200. No production setup secret was provisioned, no owner or representative accounts were created, and no production D1 rows were written.

An aggregate-only query against production D1 returned zero users, sessions, contacts, website enquiries, PII-vault rows, audits, audit jobs, sweep jobs, invoices, and migration runs. It reported `changed_db=false` and `rows_written=0`; no record values were selected. The EU test D1 also had zero contacts, vault rows, audits, jobs, invoices, legacy rows, or migration runs before migration work. Production and test Worker PII secret names were checked without reading their values.

Preflight on the local SQLite source confirmed integrity and matching current encrypted-backup counts. Email/phone values were normalized in memory solely for aggregate duplicate detection; none were displayed or migrated. The source has one duplicate-email excess row and 74 duplicate-phone excess rows, requiring an explicit non-merging policy before identity lookup indexes can be populated. The source also has five explicitly consented rows with timestamps; no consent is inferred for others. No data migration has been run. The production gate stays closed until identity handling, importer rehearsal, remaining parity and privacy/retention review, owner bootstrap, and actual representative agreements are verified.

## One-time owner bootstrap while workflow gate is closed — 1 December 2026

The setup deadlock was corrected: `POST /api/setup/complete` is handled before the general production PII workflow gate, but still requires the separate `CRM_OWNER_SETUP_SECRET` (minimum 32 characters), a same-origin request, and the existing atomic first-owner safeguards. All other CRM workflows remain gated. The CRM Worker was redeployed as `2a9fd1bb-097c-4cac-b677-2b9cbc4910a5` with `CRM_PII_RELEASE_READY=false`. Live checks returned health 200, setup `complete:false, configured:false`, contacts 503, and setup-without-secret 403. Thus owner bootstrap is technically possible once an authorized one-time secret is provisioned, but has not been configured or used. Production D1 aggregate counts remain zero.

The full suite now passes 156/156, including a regression proving that a configured one-time secret can create the owner while normal CRM routes remain blocked. Worker type-check and a production-config dry-run passed before deployment.

## Legacy contact import implementation — 2 December 2026

Added an owner-session- and CSRF-protected contact-import API plus `scripts/import_crm_contacts.py`. The API is behind the existing production PII gate. It writes deterministic `legacy_contacts_<source-id>` IDs, leaves ambiguous email/phone identities unindexed instead of merging records, encrypts contact payloads before D1 writes, and does not overwrite existing contact/vault rows on repeat runs. Because the source has no consent-notice version, historical consent flags/timestamps are preserved only inside the encrypted payload and are not activated as marketing consent. Each run records the expected source count; completion requires a matching count, and a different source fingerprint is blocked pending reconciliation. Source-only context and invalid legacy dates are preserved inside the encrypted contact payload; invalid dates are omitted from structured date fields. The local script opens the source database read-only, writes no PII files, defaults to dry-run, and requires an explicit confirmation plus owner login before any production request.

The 2 December dry-run matched the recorded source fingerprint and found 2,755 contacts ready, zero quarantined, one duplicate-email excess row, 74 duplicate-phone excess rows, one invalid phone, 14 invalid audit-date values preserved encrypted, and five explicitly consented contacts. The dry-run printed aggregate counts only. No contact rows were sent to Cloudflare, no production D1 rows were written, and the importer has not been deployed.

Synthetic Worker tests cover encrypted writes, owner-only access, non-merging duplicate handling, idempotency, and protection from overwriting cloud-edited vault data. Production remains gated; the importer is only a contact migration path and does not complete audit-history/files, queues, invoice documents, retention/erasure, reporting, or remaining local feature parity. Owner setup, real representative agreements, privacy/retention review, and authenticated production smoke tests remain outstanding.

## Local contact-pagination update — 2 December 2026

The local CRM Worker now returns contacts in 100-record pages using a stable `(created_at, id)` cursor, with consultant assignment filtering applied before pagination. The leads view includes a “Load more leads” control and preserves owner assignment controls for appended rows. The billing and owner-lead selectors now follow every cursor page rather than silently limiting choices to the first 100 contacts. The owner billing view now flags overdue and next-30-day recurring items for manual follow-up; it sends no reminders and processes no payments. Owner invoice records can be opened in an escaped, print-ready document and saved via the browser's PDF printer; the document explicitly is not a tax invoice, and delivery/payment processing are not enabled. The dashboard adds stage counts, conversion, weighted/unweighted pipeline, and live monthly-fee summaries using role-scoped aggregate SQL; town/sector breakdowns and saved-audit monthly reports remain unimplemented.

Synthetic regressions verify tied timestamps, cursor progression across 105 assigned contacts, owner-wide pagination, exclusion of another representative's contact, rejection of malformed cursors, complete client-side page traversal, renewal-date boundaries, owner/consultant dashboard scoping, and invoice-document escaping/balance display. Verification passed `npm.cmd run check:worker`, `npm.cmd run check` (0 errors; 0 hints), `npm.cmd test` (173/173), all changed browser-script syntax checks, the synthetic SQLite pipeline-query check, and the CRM test-environment Wrangler dry run (10 public assets packaged). This is a local code change only: the production Worker has not been redeployed, and the production release gate remains closed.

## Read-only production gate check — 2 December 2026

Before the 3 December deployment, read-only GET checks returned `{"ok":true,"env":"production"}` from `/api/health`, `{"complete":false,"configured":false}` from `/api/setup/status`, and HTTP 503 from `/api/contacts`. No login was attempted and no production D1 rows were read or changed. This confirmed the live workflow gate was closed; it did not establish CRM readiness.

## Merged release and deployment status — 3 December 2026

PR #2 was merged to `main` at `05e587ba2eb76033959af1ffbf25289b6a787c3d`. Website and CRM Wrangler production dry runs both passed. On 3 December, the reviewed CRM Worker was redeployed with Wrangler 4.163.0 as version `cf82ed14-67fa-432e-a90a-82f39cbb13ef`; the deployment retained `CRM_PII_RELEASE_READY=false` and did not apply migrations. Post-deployment read-only checks returned HTTP 200 from `/api/health`, `{"complete":true,"configured":false}` from `/api/setup/status`, and HTTP 503 from `/api/contacts`. Aggregate-only D1 checks showed one owner, zero representatives, zero contacts, zero website enquiries, zero migration runs, and zero signed commission agreements (`rows_written=0`, `changed_db=false`). The owner account exists; login and data workflows remain gated. The website was not deployed because its production config binds EU CRM D1 and its intake code writes enquiries there; privacy/retention approval and controlled intake validation remain outstanding. The website Worker remains on version `e2495171-94c7-47f8-9dfa-335e64d11044`. Deployment does not establish customer readiness.

## Local pre-release review fixes — 2 December 2026

A read-only review of the uncommitted changes identified and the local code now addresses four issues: contact pagination uses immutable `(created_at, id)` ordering; invoice payment inserts atomically recheck remaining balance and guard their vault/audit writes; contact migration records one expected-count manifest, refuses incomplete completion, and blocks a changed source pending reconciliation; historical consent without a source notice version is retained only inside the encrypted contact payload and is not activated as marketing consent.

Focused regression tests cover concurrent invoice payments, partial/changed migration manifests, legacy-consent preservation, and contact updates during pagination. The full suite passed 173/173; Worker type-check, Astro diagnostics (0 errors/hints), test-environment dry runs, synthetic SQLite execution of the manifest/payment SQL, and a synthetic importer consent-preservation check passed. A read-only local importer preflight was subsequently run at the owner's request: 2,755 contacts were ready, none were quarantined, and no PII was printed or written; no production import was run. The fixes are deployed in Worker version `cf82ed14-67fa-432e-a90a-82f39cbb13ef` with the production gate closed. Representative agreements, legal/retention decisions, and authenticated production smoke tests remain outstanding.
