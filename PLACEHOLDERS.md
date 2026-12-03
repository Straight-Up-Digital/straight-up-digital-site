# Owner details and current launch checklist

**Updated:** 3 December 2026. This file records verified project status and separates code readiness from production readiness. Straight Up Digital is a sole-proprietor trading identity, not described as a registered company.

## Public business details

| Item | Current information |
| --- | --- |
| Business identity | St. John Ritchie trading as Straight Up Digital. |
| Public presence | Proudly South African, online-only, serving clients nationwide. No public street address or walk-in store. |
| Contact | `Hello@straightupdigital.co.za` and `+27 62 065 3503`. |
| Website | Cloudflare Worker custom domains are configured for the apex and `www` hostnames. |
| Analytics | Tracking is disabled. |
| Online audit reports | Disabled in production; reports require owner review before publication. |
| Paystack | Checkout is not active on the public website. Do not enter live keys or promise live checkout before the remaining payment gates pass. |

## Website and CRM status

The Astro website and enquiry Worker are hosted on Cloudflare. Enquiry code is covered by synthetic validation, encryption and Zoho API tests. The website code's production config binds the EU CRM D1 database and its production intake code can write enquiries there; the impact of deploying the current code on production intake has not been tested end to end. A synthetic test does not prove a production message reached the inbox or that the complete production CRM sync is operating end to end. Do not send real enquiries as tests without explicit coordination.

The CRM Worker is deployed at `https://crm.straightupdigital.co.za`. Production D1 is in the EU jurisdiction and has schema migrations `0001`–`0009`. Production encryption and lookup keyrings are installed on the website and CRM Workers; key values must remain out of Git, chat and this document. The first owner setup is complete and the one-time setup secret is absent from the current Worker. The CRM is not ready for real customer records.

The CRM's public production workflow APIs remain behind the fail-closed `CRM_PII_RELEASE_READY=false` gate. After the latest deployment on 3 December, checks returned HTTP 200 from `/api/health`, `complete:true, configured:false` from `/api/setup/status`, and HTTP 503 from `/api/contacts`. The current CRM Worker version is `cf82ed14-67fa-432e-a90a-82f39cbb13ef`. Aggregate-only production checks found one owner, zero representatives, zero contacts, zero website enquiries, zero migration runs, and zero signed commission agreements. Do not enable the flag, invite representatives, or import customer records until the remaining controls are verified.

## Historical data and backups: non-destructive hold

- Do not import, transform, inspect row values from, or delete the historical local SQLite database.
- Firestore history has not been inspected. Do not import or delete historical Firestore records as part of this release work.
- Preserve existing encrypted D1/R2 backup copies and local archives. Do not expire or remove backups as an assumed cleanup step.
- A complete retention schedule and backup expiry configuration have not been verified. Do not claim one is configured.
- Any later restore or migration requires a separately approved controlled procedure, an intact backup verification, access controls, and a documented rollback plan.

## Remaining launch gates

| Gate | Current status / action |
| --- | --- |
| CRM PII coverage | Open. Encrypt or keep unavailable every listed path; verify authorized decrypt, fail-closed key errors, role scoping, ciphertext at rest, and PII-free errors/logs using synthetic data only. |
| Production API release barrier | Active on CRM version `cf82ed14-67fa-432e-a90a-82f39cbb13ef`: the live contacts endpoint returns 503 and `CRM_PII_RELEASE_READY=false`. Keep it closed until a reviewed release proves complete coverage. |
| Owner onboarding | First-owner setup is complete. The one-time setup secret is absent. Login/workflows remain unavailable while the release gate is closed. |
| Representative accounts | None exist. No rep access until the release gate is cleared and each signed commission agreement is verified. |
| Historical data | A read-only preflight found 2,755 structurally ready contacts and zero quarantined, without printing or writing PII. No production import was run. Firestore remains uninspected and backups are preserved. |
| Enquiry end-to-end | Unit and synthetic tests pass; production inbox arrival and CRM processing still need a controlled synthetic end-to-end check after the relevant routes are safe. |
| Paystack | Public checkout and live credentials remain off. Complete end-to-end payment, webhook, cancellation/refund and lifecycle verification before requesting live activation. |
| Netlify | Netlify code/workflow references were removed on the Cloudflare branch. Dashboard project and build-hook cleanup has not been verified. |
| Release | PR #2 was merged to `main` as `05e587ba2eb76033959af1ffbf25289b6a787c3d`. CRM version `cf82ed14-67fa-432e-a90a-82f39cbb13ef` was deployed on 3 December with the API gate closed; the website Worker was not deployed and remains on version `e2495171-94c7-47f8-9dfa-335e64d11044`. Keep code deployment separate from the release-gate activation; do not enable customer workflows while privacy, agreement, migration, and smoke-test gates remain open. |

See [`TODO.md`](TODO.md), [`PII_ENCRYPTION_STEP2.md`](PII_ENCRYPTION_STEP2.md), and [`CRM_PRODUCTION_MIGRATION_REVIEW.md`](CRM_PRODUCTION_MIGRATION_REVIEW.md) for the implementation record and detailed evidence.
