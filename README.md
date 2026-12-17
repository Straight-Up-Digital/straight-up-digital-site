# Straight Up Digital website and CRM

The public marketing site is an Astro static site served through Cloudflare Workers Static Assets. Straight Up Digital is proudly South African, online-only, and serves clients nationwide. It has no public street address.

## Current release status (3 December 2026)

The website is configured on the Cloudflare custom domains `straightupdigital.co.za` and `www.straightupdigital.co.za`. PR #2 was merged to `main` as `05e587ba2eb76033959af1ffbf25289b6a787c3d`. The CRM Worker was deployed as `cf82ed14-67fa-432e-a90a-82f39cbb13ef` with its production personal-data workflow gate still closed. The website Worker was not redeployed.

Website intake code validates and emails enquiries through the Zoho Mail API. New intake copies are encrypted before storage in Firestore and the EU-jurisdiction D1 intake table when those storage bindings and keys are available. Storage failures are logged without submitted contact details; email acknowledgement can still succeed when storage fails. Synthetic tests verify these code paths, but this does not prove an end-to-end production inbox/CRM workflow.

The CRM Worker is deployed at `https://crm.straightupdigital.co.za` and production D1 is in the EU jurisdiction with migrations `0001` through `0009` applied. Production PII keyrings are installed on the website and CRM Workers; key material is not stored in this repository. Initial owner setup is complete and its one-time secret has been removed. The active Worker has `CRM_PII_RELEASE_READY=false`, so login/data workflows remain gated; `/api/contacts` returns HTTP 503. Aggregate-only checks found one owner and zero representatives, contacts, website enquiries, migration runs, and commission agreements. The CRM is **not ready for real customer records** until the remaining protection, privacy/retention and synthetic verification gates pass.

A read-only local lead-import preflight was run at the owner's request: 2,755 contacts were structurally ready, zero were quarantined, with one duplicate-email excess and 74 duplicate-phone excesses. The preflight printed no PII and changed no source data; no production import has run. Historical Firestore data has not been inspected. Preserve the configured local SQLite database and all existing backup copies; retention and expiry controls for historical copies have not been verified. See [`PII_ENCRYPTION_STEP2.md`](PII_ENCRYPTION_STEP2.md) and [`CRM_PRODUCTION_MIGRATION_REVIEW.md`](CRM_PRODUCTION_MIGRATION_REVIEW.md) for evidence and blockers.

Approved fixed-price Paystack Live checkout is enabled for website deposits, annual bundles, fixed-price edits, hosting and fixed-price retainers. Checkout requires name, WhatsApp number and email; variable-scope work remains enquiry-only. Successful verified payments are recorded in the isolated payment ledger and handed to the CRM paid-customer intake with encrypted PII. See [`docs/paystack-setup.md`](docs/paystack-setup.md) and [`spec/SPEC-paystack-live-checkout.md`](spec/SPEC-paystack-live-checkout.md) for the catalogue and security boundary.

## Representative commission schedule

The CRM now offers the supplied draft schedule as prefilled proposed terms for each representative: 35% once-off, 30% annual hosting, 20% of every monthly hosting payment from the first one, 20% retainer trails (no commission on annual hosting renewals), a R200 Tier 1/2 audit-conversion bonus within 30 days, a 50% Tier 3 website-inbound multiplier, a 60-day clawback period and payout by the 7th. The supplied agreement is unsigned, so these values are not active until the owner verifies and records each representative's executed agreement.

For a discounted website-plus-first-year-hosting bundle, one payment is proportionally allocated by the build and annual-hosting list prices. VAT and third-party pass-through amounts are also allocated proportionally, then the signed once-off and annual-hosting rates are applied to separate ledger rows. The allocation does not turn the bundle into two payment records. Migration `0010_bundle_commission_allocation.sql` and this commission implementation are pending production deployment; the CRM personal-data release gate remains closed.

## Stack and local development

| Layer | Choice |
| --- | --- |
| Website | Astro static output, TypeScript and hand-written CSS |
| Hosting | Cloudflare Workers Static Assets and Worker routes |
| Enquiry email | Zoho Mail API |
| Enquiry copies and report payloads | Encrypted Firestore storage; separately encrypted EU D1 website-intake path |
| CRM | Cloudflare Worker and EU-jurisdiction D1 |
| Analytics | Disabled |
| Online audit/report publishing | Disabled in production |

Requires Node 22 or newer. From the repository root:

```bash
npm ci
npm run dev
```

| Script | Purpose |
| --- | --- |
| `npm run check` | Astro diagnostics |
| `npm test` | Website, Worker, CRM and synthetic security tests |
| `npm run check:worker` | Type-check Worker code |
| `npm run crm:dry-run` | Dry-run CRM Worker bundling for its test environment |
| `npm run build:cloudflare` | Build the website for Cloudflare |
| `npm run worker:dry-run` | Dry-run the website Worker test environment |

Do not deploy production from a dirty or unreviewed working tree. Production deployment remains subject to the CRM PII release gate for CRM UI/data workflows, plus the payment and email checks documented for the website Worker.

## Main project paths

- `src/data/site.ts`: public business identity and contact information.
- `src/data/pricing.ts`, `src/data/bundles.ts`: owner-confirmed package and bundle prices.
- `cloudflare/`: public website Worker routes, intake encryption, Firestore access and email adapters.
- `crm-worker/`: CRM Worker, D1 migrations and static CRM interface.
- `shared/pii-vault.mts`: shared authenticated-encryption and keyed-lookup primitives.
- `tests/`: synthetic website, email, storage and CRM route tests.
- `PII_ENCRYPTION_STEP2.md`: encryption rollout record, historical-data hold and current release gates.

Keep all secrets in Cloudflare Worker secret storage or the ignored local CRM `.env`. Never put passwords, API keys, encryption keys, customer records, SQLite databases or decrypted backup material in Git or chat. The CRM owner must choose their name, work email and password and enter them only through the authenticated HTTPS owner setup flow after that flow is approved for use.
