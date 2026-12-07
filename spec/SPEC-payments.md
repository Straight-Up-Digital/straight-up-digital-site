# Spec: Straight Up Digital Paystack Checkout — V1

## Status

**Proposed — requires owner approval before implementation, live plan creation, or production checkout changes.** The full live/local catalogue comparison is in `catalogue-reconciliation.md`.

## Objective

Connect the Straight Up Digital website to Paystack so customers can pay for owner-approved recurring plans and eligible fixed-price one-time services. The browser must never choose the payable amount. Paystack must authorize payment, while the Worker remains responsible for initialization, verification, webhook handling and idempotency.

## Live-site source-of-truth correction

A complete browser pass of the homepage, full menu, footer, Services index, every linked service-detail page, website packages, bundles, pricing, audit, process, company and policy pages found a larger live catalogue than the local repository contains. The live site includes `/bundles`, `/policies`, six individual `/services/...` routes, six priced website builds, three one-page starter bundles, five specialist/multi-page bundles, and a homepage product index.

The six live website-build prices are R1,500, R3,500, R3,950, R4,500, R5,500 and R7,500. Standalone builds are paid 50% to start and 50% at launch after preview. The eight live annual bundle totals are R2,650, R3,790, R5,690, R4,550, R4,980, R6,640, R7,590 and R11,390. Each bundle is paid in full once-off and includes the first hosting year; annual hosting renews after that year at R1,290, R2,490 or R4,490. The live site says online checkout is not active.

Current live enquiry keys include `website-one-page-starter`, `website-five-page-business`, `website-restaurant-cafe`, `website-guesthouse`, `website-booking-site`, `website-online-shop`, `bundle-starter-brand`, `bundle-business-pro`, `bundle-team-unlimited`, `bundle-build-five-page-business`, `bundle-build-restaurant-cafe`, `bundle-build-guesthouse`, `bundle-build-booking-site` and `bundle-build-online-shop`. These are enquiry selectors, not Paystack product identifiers.

All live commercial buttons lead to no-charge enquiries or anchors. Do not convert them to Paystack until the repository is synchronised with the live site, exact products are approved, and payment terms are designed for the stated 50/50 website-build flow and annual bundle flow.

## Recurring checkout candidates after synchronisation

The live pricing page confirms these fixed monthly products: Starter Brand R129, Business Pro R249, Team Unlimited R449, Basic Care R249, Local Visibility R449, Active Growth R699, Lead Builder R1,049 and Full Digital Desk R1,549. These eight products may become Paystack recurring plans only after explicit owner approval and confirmation that the written-order-first wording should lead into checkout.

Annual hosting is a recurring annual plan on the live site, not merely a non-renewing once-off transaction. A discounted annual bundle is different: its first hosting year is included in a single once-off bundle payment, then annual hosting renews after that included year. These must not be conflated in the implementation.

## Enquiry-only products in the current live experience

Website packages, annual website-plus-hosting bundles, audit fixes, additional domains, fixed edits, email migration, extra storage, hourly specialist work, custom builds, and all on-request or planned services are enquiry-first today. Website packages use 50%/50% staged payment language, while annual bundles are paid in full. The Small Online Shop explicitly excludes live Paystack checkout until end-to-end testing and owner confirmation.

The free six-category audit remains enquiry-only. Audit Fix Package pricing is R40 per verified missing point, but the final amount depends on findings and agreed scope. Additional domains start from R149/year and vary by extension. Hourly specialist work is R650/hour with a two-hour minimum estimate.

## User flows

1. Visitor selects an owner-approved product.
2. Website collects and validates customer email and required order details.
3. Worker maps the server-validated product key and billing mode to a fixed ZAR amount and, for recurring products, a configured Paystack plan code.
4. Worker initializes a Paystack transaction with a unique reference and an allowlisted callback URL.
5. Customer completes hosted Paystack checkout.
6. Callback is informational only; Worker verifies the transaction with Paystack.
7. Paystack webhook validates raw-body `x-paystack-signature` using HMAC-SHA512, verifies status/currency/amount, and records an idempotent payment event.
8. Fulfilment or activation notification is sent only after verified payment; no fulfilment occurs from a success-page visit alone.

Quote-only and confirmation-first products must continue using the enquiry form and must never accept a browser-supplied amount.

## Technical boundaries

- Paystack secret credentials live only in Cloudflare Worker secrets.
- Plan codes and non-secret product mappings live in server-side Worker configuration/source, not browser code.
- Never accept amount, plan, currency, callback URL or fulfilment status as authoritative from the browser.
- Require valid email and a known product key.
- Reject unknown products, amount mismatches, unsupported billing modes, invalid callback hosts, invalid signatures, duplicate events, and non-ZAR transactions.
- Do not create, edit, cancel, refund, charge or provision without an explicit approved product/order flow.
- Do not modify unrelated existing uncommitted CRM/documentation edits.

## Required configuration

- Paystack live secret securely configured on the selected production Worker.
- Only owner-approved recurring plan codes recorded and mapped to approved recurring products.
- Production Worker selected; current candidates are `straight-up-digital-migration` and `straight-up-digital-cloudflare` and their mismatch must be resolved.
- Callback and webhook URLs routed to the selected Worker.
- Payment storage/fulfilment destination defined. If no ledger exists, record verified events in the approved storage path or notify the owner without falsely claiming provisioning.

## Testing strategy

Add tests first for catalogue mapping, ZAR-to-kobo conversion, email/product validation, billing-mode validation, callback allowlisting, HMAC-SHA512 signatures, amount/currency checks and idempotency. Add Worker route tests for initialization, callback verification, webhook success, repeated webhook, invalid signature, mismatch, decline and missing configuration.

Run `npm test`, `npm run check`, `npm run check:worker`, `npm run build:cloudflare`, `npm run worker:dry-run` and `npm run test:links`. Use Paystack test mode before any live charge. A live smoke test requires explicit approval and must not make an unattended live purchase.

## Open questions requiring owner approval

1. Confirm that the live website is the intended source of truth and approve synchronising the repository with it.
2. Approve the eight monthly recurring products and confirm whether they should remain request-first until written availability/order confirmation.
3. Decide whether standalone website builds should ever use Paystack for the 50% deposit, final balance, or both.
4. Decide whether annual bundles should become one-time checkout products after the written quote, or remain enquiry-first.
5. Decide whether annual hosting renewals should become recurring Paystack plans after the included bundle year.
6. Select the production Worker and canonical checkout domain `https://straightupdigital.co.za`.
7. Confirm post-payment fulfilment: owner notification only or a defined activation/provisioning workflow.
8. Confirm test-mode transactions before live checkout is enabled.

## Success criteria

- The repository catalogue matches the live public catalogue or the live deployment is explicitly superseded.
- Paystack Live contains exactly the owner-approved recurring plans with matching names, intervals, ZAR amounts and recorded plan codes.
- Approved buttons reach hosted Paystack checkout initialized by the Worker.
- Fixed product-to-amount mapping is enforced server-side.
- Callback and webhook verification reject invalid, mismatched, unsigned, duplicate, declined and non-ZAR events.
- Website packages, bundles and variable-scope products remain enquiry-only unless separately approved.
- All verification commands pass and the deployed endpoint is smoke-tested without exposing secrets or making an unauthorized live charge.
