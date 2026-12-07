# Spec: Paystack Live Checkout and Paid-Customer Intake — V1

## Objective

Enable clients to pay online for every approved fixed-price offering that is currently intended for checkout, using Paystack Live Mode, and create a CRM inbound customer marked as paid after Paystack independently confirms the payment. The implementation must be server-priced, signature-verified, idempotent, privacy-conscious, and safe to retry.

Success means:

- Approved recurring hosting plans can initialize Paystack subscriptions with the correct Live plan codes and ZAR amounts.
- Approved once-off offers can initialize fixed-amount ZAR transactions without trusting browser-supplied amounts.
- Website balances, audit-fix prices, hourly work, add-ons, variable-scope work, and any offer lacking an owner-approved fixed checkout amount remain enquiry-only.
- A successful Paystack event is verified against the Live Transaction API before revenue or CRM paid status is recorded.
- Duplicate callbacks/webhooks do not create duplicate orders, revenue events, or CRM customers.
- The CRM receives a paid inbound customer record using an approved existing CRM write contract, with only the minimum customer and payment metadata required by that contract.
- No payment secret, card data, or unnecessary customer PII is written to the payment metrics ledger or returned by public endpoints.

## Approved V1 catalogue

The initial checkout catalogue is limited to the previously approved Live scope:

- 8 monthly recurring plans: Starter Brand, Business Pro, Team Unlimited, Basic Care, Local Visibility, Active Growth, Lead Builder, and Full Digital Desk.
- 3 annual recurring hosting plans: Starter Brand Annual, Business Pro Annual, and Team Unlimited Annual.
- 6 website-package 50% start deposits, with the balance remaining enquiry-only until after preview authorization.
- 8 annual website bundles, paid in full once-off.

Once-off edits are included only if their fixed prices are explicitly confirmed for Live checkout in this change. Launch balances and variable-scope services are not checkout products.

## Tech Stack

- Astro static frontend.
- TypeScript Cloudflare Worker.
- Paystack Live API and webhook delivery.
- Cloudflare D1 isolated payment ledger.
- Existing CRM service/storage contract; no new CRM database is introduced by this spec.
- Node test runner, TypeScript compiler, Astro check, and Wrangler dry run.

## Commands

- Unit/integration tests: `npm test`
- Payment-focused tests: `node --test tests/paystack.test.mjs`
- Worker type check: `npm run check:worker`
- Astro validation: `npm run check`
- Cloudflare build: `npm run build:cloudflare`
- Production dry run: `npx wrangler deploy --dry-run --env production`
- Production deploy: `npm run deploy` only after explicit continuation and all verification gates pass.

## Project Structure

- `src/data/` — server/shared catalogue and approved pricing.
- `src/pages/` and `src/components/` — public payment controls and checkout UI.
- `cloudflare/paystack.ts` — Paystack initialization, callback, webhook verification, and order/reconciliation logic.
- `cloudflare/paystack-metrics-store.ts` — isolated aggregate payment metrics.
- `cloudflare/router.ts` — Worker route wiring.
- `cloudflare/types.ts` — Worker environment contracts.
- `cloudflare/` CRM integration boundary — the supported paid-customer write path, once identified and approved.
- `tests/` — payment, catalogue, webhook, and CRM synchronization tests.
- `docs/` — operational setup and runbook documentation.

## Code Style

Keep catalogue amounts and plan codes server-owned. A checkout request may contain only a product identifier and customer contact fields; it must never be allowed to set the amount, currency, plan code, or callback destination.

```ts
const product = LIVE_CATALOG[productId];
if (!product) return jsonResponse({ ok: false, code: "invalid_checkout_details" }, 422);

const payload = {
  email,
  amount: product.amountSubunit,
  currency: "ZAR",
  reference,
  ...(product.planCode ? { plan: product.planCode } : {}),
};
```

Use explicit validation, structured non-PII logs, constant-time signature checks, and compare-and-set/idempotent writes for payment and CRM transitions.

## Testing Strategy

- Catalogue tests assert every enabled product has the expected amount, currency, billing mode, and Live plan code.
- Initialization tests assert browser amounts and plan codes cannot override server values.
- Recurring checkout tests assert the correct Paystack plan code is sent for each monthly and annual plan.
- Once-off checkout tests assert fixed ZAR amounts and approved product identifiers.
- Callback/webhook tests assert Live transaction verification, signature rejection, amount/currency mismatch handling, retry safety, and duplicate suppression.
- CRM tests assert a verified payment creates one inbound paid customer and repeated delivery does not create another; failed/unverified events create none.
- Privacy tests assert no secret, card data, or unnecessary customer PII appears in payment metrics responses or logs.
- Full repository tests, Worker type checking, Astro check, and production Wrangler dry run are required before deployment.

## Boundaries

- Always: keep Live secrets server-side; use the exact approved catalogue; verify Paystack independently; make payment and CRM writes idempotent; preserve CRM data integrity; keep launch balances and variable-scope services enquiry-only.
- Ask first: changing the approved catalogue, changing prices or plan codes, adding a new CRM write contract, changing CRM schema, changing deployment configuration, or making a live customer purchase.
- Never: commit secrets; trust browser-supplied amounts; record a payment as paid from a callback alone; create duplicate CRM customers from retries; store card data; modify unrelated CRM implementation or preserved CRM/documentation edits without explicit approval.

## Success Criteria

- Every approved checkout button resolves to a server-owned product identifier and a working Paystack Live initialization route.
- All approved monthly/annual plan codes and once-off amounts are covered by tests.
- A signed Paystack event with a matching successful Live transaction records metrics and creates/updates one paid inbound CRM customer.
- Invalid signatures, failed transactions, mismatched amounts/currency, unknown products, and duplicate deliveries are safely handled.
- The public site does not expose Paystack secret values or customer-level payment rows.
- Verification commands pass; deployment is blocked if the pre-existing missing `scripts/crm.ts` import still prevents the normal static build.

## Out of Scope (Deferred)

- Website launch-balance collection before preview authorization.
- Hourly work, audit-fix package, hosting add-ons, variable-scope services, and enquiry-only offerings.
- Customer self-service billing management, refunds, chargebacks, and subscription cancellation UI.
- Any CRM schema redesign or broad CRM UI work.
- Live customer purchase for verification.

## Open Questions

1. Confirm whether the 4 fixed-price once-off edits should be enabled for Live checkout now or remain enquiry-only.
2. Confirm the exact existing CRM write endpoint/module that should receive paid inbound customers; the current public Worker only exposes enquiry listing/deletion, not a paid-customer creation contract.
3. Confirm the CRM field mapping for name, email, phone, product, Paystack reference, paid amount, currency, and paid timestamp.
4. Confirm whether a client must provide name and phone before checkout, or whether email-only Paystack checkout is acceptable for CRM intake.
5. Confirm whether annual hosting plans should use Paystack recurring subscriptions directly, or remain on the already-created published subscription pages.
6. Confirm whether activating checkout should be deployed immediately after verification or prepared for a separate explicit deployment step.
