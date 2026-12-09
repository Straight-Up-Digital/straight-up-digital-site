

## Automated subscription and revenue tracking — 2026-12-07

The payment Worker now has an isolated production D1 ledger for aggregate Paystack metrics. The ledger stores only event kind, Paystack reference or subscription code, plan code, ZAR amount in cents, and event timestamp. It does not store customer email, names, card data, or CRM identifiers.

Paystack webhook deliveries are the event source. Successful `charge.success` events are verified against the Live Transaction API before revenue is recorded. `subscription.create` events record a subscription sign-up. Both event types are idempotent, so duplicate webhook delivery does not double-count revenue or sign-ups. The production webhook route is `/api/paystack/webhook` and supports the dedicated `Paystack-Signature` secret, with legacy HMAC verification using the Live API secret as fallback.

The protected aggregate endpoint is `GET /api/paystack/metrics` with `Authorization: Bearer <PAYSTACK_METRICS_TOKEN>`. It returns total revenue in ZAR cents, successful charge count, subscription sign-up count, and plan-level aggregates. It never returns customer-level rows. Configure `PAYSTACK_METRICS_TOKEN` as a Cloudflare Worker secret; never commit or expose its value.

The production D1 binding is `PAYMENTS_DB`, database `straight-up-digital-payments-eu`, isolated from `CRM_DB`. Its schema is in `migrations/0001_paystack_metrics.sql`. Tracking readiness still requires the production Worker to have the live Paystack API/webhook secrets and the Paystack Dashboard webhook URL configured as `https://straightupdigital.co.za/api/paystack/webhook`. No live customer purchase is required for verification.

## Live checkout and paid-customer intake

Approved once-off and recurring fixed-price products are available through the public checkout. Website deposits, annual bundles and fixed-price edits are once-off; hosting and monthly support use the approved recurring Paystack plan codes. All plan codes and amounts are server-owned in `cloudflare/paystack.ts`; customer-supplied amounts are ignored. Checkout requires name, WhatsApp number and email. Paystack secrets are server-side only and are never sent to browser code.

After a successful Live `charge.success`, the Worker verifies the transaction, records aggregate revenue, and writes an inbound paid customer to the latest CRM D1 using the encrypted PII vault. The CRM record includes the customer identity, product, Paystack reference, amount in ZAR cents, paid timestamp, and once-off/recurring classification. Payment and CRM writes are idempotent by deterministic Paystack reference handling. No customer purchase is performed by synthetic verification.

## Hosting add-on catalogue

The optional hosting add-ons use the same server-owned catalogue as the main checkout. The pricing page renders both a Paystack button and a small enquiry link for each item. Customers must still provide their name, WhatsApp number and email before Paystack opens.

| Product ID | Customer-facing item | Amount | Billing | Paystack plan |
| --- | --- | ---: | --- | --- |
| `addon-email-migration` | Email migration | R450 | Once-off | Not applicable |
| `addon-extra-storage-monthly` | Extra 10 GB storage | R60 | Monthly recurring | `PLN_b7d1pqkggn0sp90` |
| `addon-extra-domain-annual` | Additional domain extension | From R149 | Annual recurring | `PLN_gl5zas18zw4dl5o` |

The recurring plan codes are public catalogue identifiers, not secrets. The Paystack API key, webhook signing secret and metrics token remain Cloudflare secrets and must never be committed or sent to browser code.

A successful add-on payment is verified by the Paystack webhook before CRM synchronization. Existing contacts are matched by the encrypted lookup hashes for email or WhatsApp. The sync does not overwrite an existing contact's source or pipeline stage, and deterministic payment, recurring-item and audit identifiers prevent duplicate records on webhook retries. Domain extensions are stored as `domain_renewal` recurring items; storage is stored as `hosting`; email migration is once-off only.
