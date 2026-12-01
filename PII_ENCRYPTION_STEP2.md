# Website-enquiry PII encryption: Step 2 rollout note

## Scope

This code change protects **new website enquiries** persisted to Firestore and the website-to-CRM D1 intake path. Firestore enquiry fields are serialized into an authenticated AES-GCM envelope. New D1 rows keep the legacy PII columns blank and store the encrypted payload in `crm_pii_vault`; the intake idempotency identifier is keyed HMAC, not a plain hash of PII. The D1 CRM UI endpoint decrypts only after session authorization and omits ciphertext. The separate Firestore CRM-sync endpoint decrypts only after bearer-token authorization. Fail-closed behavior applies to encrypted database persistence: it prevents fallback to plaintext, but does not guarantee that email notification or acknowledgement is withheld when persistence fails.

This is encryption at rest for these storage paths only. It does not encrypt PII in email delivery, other CRM entities, backups, or historical records. Existing Firestore/D1 values have **not** been migrated or erased. Migration `0008_pii_vault.sql` creates the vault schema; it does not migrate legacy rows.

## Test rollout completed on 2026-11-29

- Applied migration `0008_pii_vault.sql` to the isolated EU test D1 database `straight-up-digital-crm-test-eu`. Its migration ledger records `0001` through `0008`. Wrangler stated that a backup would be captured after migration; the backup's availability was not separately verified.
- Deployed the website test Worker `straight-up-digital-migration-test` and CRM test Worker `straight-up-digital-crm-test`. Neither has a production route. Their `workers.dev` and preview URLs are disabled; the CRM test environment now also sets `workers_dev` and `preview_urls` to false so redeploying it will not intentionally enable those routes.
- Generated distinct random 32-byte test encryption and lookup keys. The matching test keyrings and active IDs are installed as Worker secrets on both test Workers, using active key ID `test20261129`. Secret values were not returned or saved in this file. The test keys must never be copied to production.
- Before testing, aggregate checks showed the sensitive test tables empty. One synthetic enquiry was submitted through the test website Worker while its test-only `workers.dev` address was temporarily enabled. The request returned HTTP 200 and used the test `console` email provider. D1 aggregate checks confirmed a keyed HMAC external ID, blank plaintext PII columns, and an `enc:v2:` vault envelope under the test key ID. The single synthetic enquiry and its vault row were then removed. After that initial intake test, aggregate checks confirmed the enquiry, vault, contact, user, legacy-record, activity, and audit tables empty. No row contents or customer records were read.
- The initial test CRM health check returned `ok` with `APP_ENV=test`, and unauthenticated `/api/enquiries` returned 401. Synthetic Cloudflare Worker tests confirmed that PBKDF2 above 100,000 iterations is not supported by the runtime. New credentials use versioned `scrypt_v1` hashes (`N=16384, r=8, p=5`), while migration `0009_password_hash_schemes.sql` labels existing hashes as `pbkdf2_sha256`. An owner-only consultant reset flow now issues hashed, single-use, 48-hour reset tokens; deactivates the account and revokes sessions; and requires scrypt re-enrollment. The Team Access UI asks for confirmation before reset and only displays the one-time link after issuance. Local tests cover owner authorization, hashing, expiry, one-use behavior, session revocation, successful login, UI safeguards, and non-PII auditing. A remote synthetic test-Worker run on 2026-11-30 passed owner bootstrap/login, consultant invitation and setup, password reset, scrypt re-enrollment, new-password login, and replay rejection. The test-only bootstrap secret was deleted. Aggregate cleanup checks returned zero users, sessions, setup tokens, audit events, contacts, website enquiries, and PII-vault rows. No production state was touched.

## Verification limits and remaining test gates

- The authenticated CRM decryption path was verified by local synthetic tests and isolated test-Worker verification: synthetic-owner login succeeded, the authorized response contained decrypted synthetic fields, and ciphertext/envelope fields were omitted. Missing/corrupt-key behavior is covered by local tests. The Firestore CRM-sync path uses bearer-token authorization; its listing now fails the entire page with a safe `FirestoreEnquiryPiiReadError` rather than silently omitting a row when metadata is missing or decryption/parsing fails. Regression tests cover wrong-key and malformed-payload cases and ensure no partial page or PII-bearing error is returned.
- **Legacy credential rollout remains a production gate.** The Worker verifier fails closed for PBKDF2 hashes above 100,000 iterations and never lowers the stored work factor. Those legacy consultants cannot log in until an owner issues the tested reset link and each person re-enrolls with a new password. The reset path is implemented and remotely verified on synthetic data only; it has not been run against production accounts. Do not silently weaken PBKDF2 or migrate/activate customer or representative records as part of this test.
- The test website Worker has no `GOOGLE_FIRESTORE_SERVICE_ACCOUNT_JSON` secret, so remote Firestore persistence was not exercised. Local synthetic tests verify encrypted Firestore writes, decrypt-on-read, missing-key failure before write, and explicit read failure for undecryptable/malformed records. For a remote Firestore test, use an isolated test project and narrowly scoped test credentials, not production credentials.
- Final local verification on 2026-11-30: `npm.cmd test` passed **141/141**, `npm.cmd run check:worker` passed, and `npm.cmd run crm:dry-run` passed for the test environment. The remote synthetic reset/re-enrollment run passed after the latest code was deployed. Remote test D1 migrations are current through `0009`. The temporary `workers.dev` URL returned HTTP 404 after test redeployment with `workers_dev=false` and `preview_urls=false`; `/api/setup/status` reported `configured=false` and `complete=false`. Production configuration and services were not deployed or changed.
- Read-only Cloudflare production metadata on 2026-11-29 showed that production D1 was in `EEUR` with migrations `0001`–`0003`; no CRM/customer tables were queried. The production website Worker lacks all four `CRM_PII_*` keyring/active-ID secrets, and the production CRM Worker does not exist. Migrations `0004`–`0009` remain pending in production. The scheduled R2 backup covers local SQLite, not production D1.
- On 2026-11-30, a separate pre-migration production D1 snapshot was encrypted before upload to EU R2 at `production-d1/straight-up-digital-crm-eu_20261130T095034Z_42296de1a29053e9.sud1` (13,617 encrypted bytes; SHA-256 `7bba78c0aa86a70da7f9d5dd72037a55443a7324265602f2854dc45680d7854c`). In-memory restore verification passed with `quick_check=ok`, zero foreign-key violations, and 18 tables. SQL was not written, printed, or inspected; row values were not returned. The matching recovery key is retained in the ACL-protected local D1 key directory. No production migration, secret, route, deployment, or customer record was changed.
- The repository working tree remains dirty with unrelated project work. Nothing was staged or committed.

## Required Worker settings

Configure these four as **Worker secrets** on both the website Worker and CRM Worker, separately for each environment:

- `CRM_PII_ENCRYPTION_KEYRING_JSON`
- `CRM_PII_ACTIVE_ENCRYPTION_KEY_ID`
- `CRM_PII_LOOKUP_KEYRING_JSON`
- `CRM_PII_ACTIVE_LOOKUP_KEY_ID`

The two `*_KEYRING_JSON` values are JSON objects mapping key IDs to base64url-encoded raw keys. Each raw key must be exactly 32 randomly generated bytes (43 base64url characters without padding). Each active-ID value must exactly match an ID in its corresponding keyring. The encryption and lookup keys must be distinct. Never put key material in source files, ordinary Worker variables, logs, chat, or Git.

Within a given environment, the website and CRM Workers must have the **same corresponding keyrings and active IDs**, so the CRM can decrypt website-written envelopes and calculate compatible HMAC lookups. Production must use independently generated keys. Keep old key IDs available while stored envelopes or lookup records still depend on them; remove them only through a planned rotation.

## Before any production release

1. Create and approve a controlled legacy-data migration and retention plan covering existing Firestore/D1 PII, rows without vault entries, backup copies, verification, rollback, access control, and deletion/retention obligations. The CRM read path intentionally does not fall back to legacy plaintext; historical rows without vault payloads are not made readable by this change.
2. Provision production-only keyrings and active IDs to both production Workers, separately from the test keys. This was **not** done.
3. **Completed 2026-11-30:** Production D1 received ordered migrations `0004`–`0009`, including `0008_pii_vault.sql`. This was schema-only; no row values were migrated or transformed.
4. The isolated synthetic authorized CRM decryption check and remote scrypt owner/consultant onboarding/reset test have passed. Before production release, verify the release candidate's authorized CRM path and determine whether any existing consultant credentials need owner-issued reset/re-enrollment; the synthetic verification does not authorize running resets against production accounts. Run an isolated Firestore persistence test using non-production credentials. Do not use customer records for these checks.
5. Verify monitoring and recovery for failed persistence. The website email path may still acknowledge/deliver an enquiry when durable database persistence fails, so missing or invalid keys can mean an emailed enquiry is not stored.

This step did not migrate historical PII, provision production secrets, deploy to production, send customer email, or inspect customer records. Broader CRM contacts/users/activities and PII in email and backups remain outside this encryption change. POPIA/legal review and retention decisions remain separate business/compliance gates.


## Production schema migration outcome — 30 November 2026, 14:45 SAST

This timestamped update supersedes earlier statements that production migrations `0004`–`0009` were pending. At the user's explicit request, Wrangler 4.163.0 applied all six migrations in order to production D1 `straight-up-digital-crm-eu` (`9aa8f292-532e-4e94-91cf-dfe79b4349ef`). Each migration reported success. A fresh ledger read confirms `0001` through `0009`; schema metadata confirms the PII vault and lookup tables and the migrated CRM tables/indexes. The separately encrypted pre-migration D1 snapshot in EU R2 was previously restore-verified. Wrangler's migration flow announced its own backup step, but availability of that separate automatic backup was not independently verified.

Aggregate-only production checks after migration returned 0 contacts, 0 website enquiries, 0 PII-vault records, 0 users, and 0 sessions. No customer row values were queried, printed, copied, or migrated. This count check covers D1 only; Firestore history was not inspected.

The CRM Worker was not deployed and its custom-domain route was not activated. A read-only secret-name listing for the existing production website Worker did not include any of the four required `CRM_PII_*` keyring/active-ID secrets; no secret values were retrieved or changed. Production-only keyrings and the CRM owner bootstrap secret remain unprovisioned. A production CRM bundle dry run passed, but it does not establish runtime readiness.

Before creating a usable production CRM, the remaining gates are: complete/review PII protection for all CRM entities beyond website enquiries (including user identity and free-text/finance/report paths); provision and recoverably archive independent production keyrings and install matching secrets on both Workers; resolve the treatment/retention of any historical Firestore data without reading customer values; configure and use the one-time owner setup flow; deploy the CRM Worker and verify authenticated synthetic health/onboarding without customer data; and test failure monitoring/recovery. Production schema migration completion alone does not make the CRM live.

Local verification previously passed `npm.cmd test` (141/141), `npm.cmd run check:worker`, and `npm.cmd run crm:dry-run`; the isolated test D1 is current through `0009`. No production Worker, route, secret, or customer row was changed during this schema migration.


## Production Worker and key provisioning update — 1 December 2026, 02:21 SAST

The production CRM Worker is now deployed at `https://crm.straightupdigital.co.za` (version `19b28931-05f2-43ce-86ec-049974f716aa`). Read-only smoke checks returned `GET /api/health` → HTTP 200 with `{"ok":true,"env":"production"}` and `GET /api/setup/status` → HTTP 200 with `{"complete":false,"configured":false}`. The setup response confirms that no owner account exists and no `CRM_OWNER_SETUP_SECRET` is currently configured. Do not treat the deployed Worker or successful health response as an onboarded or customer-ready CRM.

Production PII keyrings were independently generated for production and installed as Worker secrets on both `straight-up-digital-cloudflare` and `straight-up-digital-crm`. Secret listings verified names only; values were neither returned nor printed. Active IDs are `enc-prod-20261201` and `lookup-prod-20261201`. A recovery archive was read-back-verified in the protected local key directory and private EU R2 object `keyrings/production/crm-pii/production-crm-pii-20261201T001645Z.sudpii`. Its SHA-256 is `d02c943e2bbea21a3d4034de9e25882c0c64695b49996a3d20000ca78b353d79`. The archive contains encrypted key material; the recovery passphrase/root remains separately protected.

The post-migration aggregate-only production check previously observed zero contacts, website enquiries, PII-vault rows, users, and sessions. No customer row values were queried, printed, copied, or migrated during this continuation. Firestore history remains uninspected. These safeguards do not substitute for encrypting every CRM PII path.

### Release blockers found in the remaining CRM code review

The current vault integration protects the website-enquiry D1 intake and authorized enquiry read path, but the reviewed CRM API still stores or returns PII/free text outside the vault. Examples from source review (code only; no data rows were read):

- `crm-worker/src/index.ts:233-238` returns contact identity columns directly from `crm_contacts`; `index.ts:298-332` writes free-text contact notes in plaintext; `index.ts:334-353` persists activity summaries and outcomes in plaintext.
- `index.ts:63-99` stores owner email/name in `crm_users`; invitation and user-list routes also persist/return email and full name without vault protection.
- `crm-worker/src/finance.ts:43-51` returns free-text quote/invoice/payment/recurring/project fields, while its write routes persist descriptions, references, notes, domains, and project notes directly in D1.
- `crm-worker/src/enquiries.ts:52-57` stores an operator-supplied assignment reason as plaintext free text. Commission notes/reference fields and audit/report payloads also require an explicit sensitive-field inventory and safe read/write design before use.

The D1 table allow-list in `0008_pii_vault.sql` is not proof that those application paths encrypt. Contact, user, finance, activity, audit, and report handling still needs end-to-end vault integration (or an equally reviewed design), authorization checks, redacted error/log behavior, and synthetic tests. Historical Firestore retention/disposition and any backup copies also remain undecided and uninspected. Do not add real customer, representative, or owner records, import historical data, or describe the CRM as ready for customer records until these blockers are closed.

The provisioning helper was updated to decode Wrangler subprocess output as UTF-8 with replacement, avoiding the observed non-fatal Windows decode noise. Local `py_compile`, synthetic archive round-trip/wrong-key checks, and a UTF-8 replacement-decoding smoke test passed on 1 December 2026 using the established `business_auditor` virtual environment. Production provisioning was not rerun because the Worker secret names are already verified; no production key values were read or changed.

No owner bootstrap secret or account was created, no production data was changed, and no commit or push was made. The repository remains dirty. See the final migration/deployment addendum in `CRM_PRODUCTION_MIGRATION_REVIEW.md` for the concise deployment record.
