# Straight Up Digital launch status (updated 1 December 2026)

## Completed or present in the repository

- [x] Astro marketing website and Worker routes target Cloudflare; Netlify workflow/build configuration was removed from the code branch.
- [x] Public location copy is proudly South African and online-only. The street address is not public site data, footer content or Organization JSON-LD.
- [x] Website packages, pricing, 5% annual bundles, policies, SEO metadata and credited service imagery are present in the site source.
- [x] Website intake has server-side service validation, PII-minimal logs and synthetic email/storage tests.
- [x] New website D1 enquiry payloads are written to the encrypted PII vault with legacy plaintext columns blank; Firestore enquiry and report payloads are encrypted in the storage adapter.
- [x] Production D1 schema migrations `0001`–`0009` are applied; independent production PII keyrings are installed on the website and CRM Workers.
- [x] CRM API PII is encrypted for the implemented user, contact, activity, enquiry, and finance workflows; sensitive identity columns are not returned directly. Website enquiries can be converted to contacts with encrypted activity history.
- [x] The CRM Worker is deployed at `crm.straightupdigital.co.za` with a production fail-closed API gate (`CRM_PII_RELEASE_READY=false`). Health is 200; setup reports no owner account and no setup secret; workflow APIs return 503.
- [x] Current local checks passed: `npm.cmd test` (173/173), `npm.cmd run check:worker`, and `npm.cmd run check` (0 errors; 0 hints). CRM and website Worker test-environment dry runs also passed. These checks cover local code only.
- [x] Local-only CRM updates add 100-contact cursor pagination with load-more and paginated owner assignment, all-page billing selectors, manual renewal follow-up flags, escaped print/save-as-PDF invoices (not tax invoices), and role-scoped dashboard pipeline/fee aggregates. The production Worker has not been redeployed with these updates.
- [ ] PR #2 is open from `launch-cleanup` to `main`. The worktree contains uncommitted and unpushed changes; review, commit, push, PR review, and merge remain separate release steps. The production website D1 binding is active, but no production synthetic enquiry has been run.

## Must remain blocked before CRM customer use

- [ ] Keep `CRM_PII_RELEASE_READY=false`. Remaining CRM routes for reports/import/exports are intentionally unavailable; exercise all implemented flows against the approved synthetic D1 and verify key rotation, full-page failure, role scoping, and PII-free errors/logs before any release decision.
- [ ] Keep the website-to-CRM production D1 binding off until the cross-border privacy and retention review is approved and the synthetic intake-to-owner-to-representative flow is validated.
- [ ] Configure the one-time owner setup secret only after the preceding gates pass. The owner enters their own name, work email, and password through HTTPS; never send or store credentials in chat.
- [ ] Do not invite representatives until each person has a verified signed commission agreement and the owner workflow can record and enforce its terms. Do not import historical CRM data until a separate migration/retention procedure is approved.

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
