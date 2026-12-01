# Straight Up Digital launch status (updated 1 December 2026)

## Completed or present in the repository

- [x] Astro marketing website and Worker routes target Cloudflare; Netlify workflow/build configuration was removed from the code branch.
- [x] Public location copy is proudly South African and online-only. The street address is not public site data, footer content or Organization JSON-LD.
- [x] Website packages, pricing, 5% annual bundles, policies, SEO metadata and credited service imagery are present in the site source.
- [x] Website intake has server-side service validation, PII-minimal logs and synthetic email/storage tests.
- [x] New website D1 enquiry payloads are written to the encrypted PII vault with legacy plaintext columns blank; Firestore enquiry and report payloads are encrypted in the storage adapter.
- [x] Production D1 schema migrations `0001`–`0009` are applied; independent production PII keyrings are installed on the website and CRM Workers.
- [x] PR #2 is open from `launch-cleanup` to `main`. Current edits must still be tested, committed, pushed, reviewed, merged and deployed before they are live.

## Must remain blocked before CRM customer use

- [ ] Complete PII protection across user identities, contacts/notes, activities, finance, assignment reasons, commission, audit and report paths, including all reads and exports.
- [ ] Keep the new production CRM API gate at `CRM_PII_RELEASE_READY=false`. It is on the branch but has not been deployed. Do not set it to true until the full PII inventory and synthetic tests pass.
- [ ] Add and pass synthetic tests for ciphertext-at-rest, authorized decrypt, role scoping, missing/corrupt keys, and PII-free errors/logs. The last full test run predates the current gate/copy changes and must be repeated before merge.
- [ ] Run authenticated production smoke tests with synthetic records only after the safe release is deployed. Do not inspect customer row values.
- [ ] Configure the one-time owner setup secret and create the owner account only after the preceding gates pass. The owner must enter their own name, work email and password through HTTPS; do not send passwords in chat.
- [ ] Do not invite representatives or import the historical CRM until the owner flow, permissions, commission agreement checks, backup/restore and retention controls are verified.

## Historical data and backups: no-import/no-delete hold

- The local SQLite CRM, historical Firestore data, the encrypted D1 snapshot, R2 objects and local archives remain untouched. Do not read or copy customer row values, migrate them, or delete any records/backups as part of this release work.
- Firestore history is uninspected. Backup expiry/retention settings are unverified; no fixed retention schedule is claimed. Restore or migration requires a separate approved controlled procedure.

## Other launch gates

- [ ] Verify production enquiry email arrival and encrypted CRM persistence end to end with synthetic data. Unit tests do not prove inbox arrival or CRM sync.
- [ ] Keep Paystack checkout and live credentials off until successful end-to-end checkout, webhook acknowledgement, cancellation/refund and lifecycle tests pass and the owner confirms activation. The public site currently says checkout is inactive.
- [ ] Confirm cross-border POPIA safeguards and configure/document lawful retention periods with the responsible owner/adviser. The D1 region is EU; the Firestore region and mail-processing locations have not been fully verified for this notice.
- [ ] Netlify code/workflow references have been removed from the branch; separately verify the Netlify dashboard project and build hooks before deleting them.
- [ ] After approval and merge, deploy the reviewed website/CRM release to Cloudflare and verify public pages, canonical metadata, production domains and the expected CRM hold state. Deployment is not part of this code-only follow-up.

For technical evidence and current blockers, see [`PII_ENCRYPTION_STEP2.md`](PII_ENCRYPTION_STEP2.md), [`CRM_PRODUCTION_MIGRATION_REVIEW.md`](CRM_PRODUCTION_MIGRATION_REVIEW.md), and [`PLACEHOLDERS.md`](PLACEHOLDERS.md).
