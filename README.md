# Straight Up Digital website and CRM

The public marketing site is an Astro static site served through Cloudflare Workers Static Assets. Straight Up Digital is proudly South African, online-only, and serves clients nationwide. It has no public street address.

## Current release status (1 December 2026)

The website is configured on the Cloudflare custom domains `straightupdigital.co.za` and `www.straightupdigital.co.za`. The working release branch is `launch-cleanup`; its current changes are under pull request #2 and still require review, merge, and a controlled production deployment. Do not assume the latest branch changes are already live.

Website intake code validates and emails enquiries through the Zoho Mail API. New intake copies are encrypted before storage in Firestore and the EU-jurisdiction D1 intake table when those storage bindings and keys are available. Storage failures are logged without submitted contact details; email acknowledgement can still succeed when storage fails. Synthetic tests verify these code paths, but this does not prove an end-to-end production inbox/CRM workflow.

The CRM Worker is deployed at `https://crm.straightupdigital.co.za` and production D1 is in the EU jurisdiction with migrations `0001` through `0009` applied. Production PII keyrings are installed on the website and CRM Workers; key material is not stored in this repository. The owner bootstrap secret and owner account are not configured. The CRM is **not ready for real customer records**: source review found plaintext paths in contacts, user identity, activity text, finance free text, assignment reasons, commissions, and audit/report handling. This branch adds a production fail-closed API gate, defaulting to not ready, but it has not been deployed. Only after every PII path has been protected and synthetic verification passes may an authorized release explicitly enable that gate.

Historical data has not been imported, transformed, or deleted. Firestore history has not been inspected. Preserve the configured local SQLite database and all existing backup copies; retention and expiry controls for those historical copies have not been verified. Restore or migration must wait for a controlled, approved procedure. See [`PII_ENCRYPTION_STEP2.md`](PII_ENCRYPTION_STEP2.md) and [`CRM_PRODUCTION_MIGRATION_REVIEW.md`](CRM_PRODUCTION_MIGRATION_REVIEW.md) for evidence and blockers.

Paystack checkout is not active on the public website. Test-mode work does not establish production payment readiness. Do not configure live payment keys or represent checkout as available until end-to-end verification and explicit owner approval are complete.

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

Do not deploy production from a dirty or unreviewed working tree. Production deployment remains subject to the PII release gate and all payment/email checks.

## Main project paths

- `src/data/site.ts`: public business identity and contact information.
- `src/data/pricing.ts`, `src/data/bundles.ts`: owner-confirmed package and bundle prices.
- `cloudflare/`: public website Worker routes, intake encryption, Firestore access and email adapters.
- `crm-worker/`: CRM Worker, D1 migrations and static CRM interface.
- `shared/pii-vault.mts`: shared authenticated-encryption and keyed-lookup primitives.
- `tests/`: synthetic website, email, storage and CRM route tests.
- `PII_ENCRYPTION_STEP2.md`: encryption rollout record, historical-data hold and current release gates.

Keep all secrets in Cloudflare Worker secret storage or the ignored local CRM `.env`. Never put passwords, API keys, encryption keys, customer records, SQLite databases or decrypted backup material in Git or chat. The CRM owner must choose their name, work email and password and enter them only through the authenticated HTTPS owner setup flow after that flow is approved for use.
