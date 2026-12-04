# Straight Up Digital launch status (updated 3 December 2026)

## Completed or present in the repository

- [x] Astro marketing website and Worker routes target Cloudflare; Netlify workflow/build configuration was removed from the code branch.
- [x] Public location copy is proudly South African and online-only. The street address is not public site data, footer content or Organization JSON-LD.
- [x] Website packages, pricing, 5% annual bundles, policies, SEO metadata and credited service imagery are present in the site source.
- [x] Website intake has server-side service validation, PII-minimal logs and synthetic email/storage tests.
- [x] New website D1 enquiry payloads are written to the encrypted PII vault with legacy plaintext columns blank; Firestore enquiry and report payloads are encrypted in the storage adapter.
- [x] Production D1 schema migrations `0001`–`0009` are applied; independent production PII keyrings are installed on the website and CRM Workers.
- [x] CRM API PII is encrypted for the implemented user, contact, activity, enquiry, and finance workflows; sensitive identity columns are not returned directly. Website enquiries can be converted to contacts with encrypted activity history.
- [x] The reviewed CRM Worker is deployed as `cf82ed14-67fa-432e-a90a-82f39cbb13ef` with `CRM_PII_RELEASE_READY=false`. Health is 200; owner setup is complete, the one-time setup secret is absent, and customer workflows return 503.
- [x] Current local checks passed: `npm.cmd test` (173/173), `npm.cmd run check:worker`, and `npm.cmd run check` (0 errors; 0 hints). CRM and website Worker test-environment dry runs also passed. These checks cover local code only.
- [x] CRM updates add 100-contact cursor pagination with load-more and paginated owner assignment, all-page billing selectors, manual renewal follow-up flags, escaped print/save-as-PDF invoices (not tax invoices), and role-scoped dashboard pipeline/fee aggregates. They are deployed in CRM Worker version `cf82ed14-67fa-432e-a90a-82f39cbb13ef`.
- [x] PR #2 was merged to `main` as `05e587ba2eb76033959af1ffbf25289b6a787c3d`. Website and CRM production-config Wrangler dry runs passed on 2 December. The CRM Worker was deployed on 3 December; the website Worker was not deployed.

## Must remain blocked before CRM customer use

- [ ] Keep `CRM_PII_RELEASE_READY=false`. Remaining CRM routes for reports/import/exports are intentionally unavailable; exercise all implemented flows against the approved synthetic D1 and verify key rotation, full-page failure, role scoping, and PII-free errors/logs before any release decision.
- [ ] The website Worker production config includes the EU CRM D1 binding. Do not deploy the website Worker until cross-border privacy and retention review is approved and synthetic intake-to-owner-to-representative validation is ready; the current live binding and intake behavior have not been independently verified.
- [x] Initial owner setup completed through the HTTPS flow. The one-time setup secret is absent from the current Worker; do not re-add or share it. Owner login and CRM workflows remain gated until release checks pass.
- [ ] Do not invite representatives until each person has a verified signed commission agreement and the owner workflow can record and enforce its terms. Do not import historical CRM data until a separate migration/retention procedure is approved.

## Historical data and backups: no-import/no-delete hold

- A read-only local contact preflight was run at the owner's request: 2,755 contacts were structurally ready, with zero quarantined; it printed no PII and made no source changes. No production import was run. Historical Firestore data, the encrypted D1 snapshot, R2 objects and local archives remain untouched. Do not delete any records/backups as part of this release work.
- Firestore history is uninspected. Backup expiry/retention settings are unverified; no fixed retention schedule is claimed. Restore or migration requires a separate approved controlled procedure.

## Other launch gates

- [ ] Verify production enquiry email arrival and encrypted CRM persistence end to end with synthetic data. Unit tests do not prove inbox arrival or CRM sync.
- [ ] Keep Paystack checkout and live credentials off until successful end-to-end checkout, webhook acknowledgement, cancellation/refund and lifecycle tests pass and the owner confirms activation. The public site currently says checkout is inactive.
- [ ] Confirm cross-border POPIA safeguards and configure/document lawful retention periods with the responsible owner/adviser. The D1 region is EU; the Firestore region and mail-processing locations have not been fully verified for this notice.
- [ ] Netlify code/workflow references have been removed from the branch; separately verify the Netlify dashboard project and build hooks before deleting them.
- [ ] After the remaining gates pass, deploy the reviewed website release to Cloudflare and verify public pages, canonical metadata, production domains, and intake behavior. CRM version `cf82ed14-67fa-432e-a90a-82f39cbb13ef` is deployed with its release gate closed; live health is 200, owner setup is complete, and contacts return 503. No production website deployment was performed.

For technical evidence and current blockers, see [`PII_ENCRYPTION_STEP2.md`](PII_ENCRYPTION_STEP2.md), [`CRM_PRODUCTION_MIGRATION_REVIEW.md`](CRM_PRODUCTION_MIGRATION_REVIEW.md), and [`PLACEHOLDERS.md`](PLACEHOLDERS.md).
