# Live Paystack checkout and CRM intake implementation plan

## Scope

Enable server-owned Paystack Live checkout for every approved fixed-price offering: website-package 50% start deposits, annual website bundles, monthly recurring support plans, annual recurring hosting plans, and fixed-price once-off edits. Keep audit pricing, launch balances, domains, shops, and variable-scope work enquiry-only where no approved fixed amount exists.

## Integration boundary

The website Worker already binds the latest CRM D1 (`CRM_DB`) and shares the CRM PII-vault keyring. The smallest compatible boundary is a website-side, server-to-server writer invoked only after Paystack Live verification. It writes the current CRM schema directly using the same encrypted `crm_pii_vault` payload shape and keyed email/phone lookup hashes used by Claude’s latest CRM Worker. It creates or reuses an inbound contact, records a Paystack payment, creates a recurring item when applicable, and writes an audit event. No CRM UI, authentication, migration, import, commission, or unrelated workflow is changed.

## Checkout contract

- Required browser fields: name, WhatsApp number, and email.
- Product and amount are selected only from a server-owned catalogue.
- Once-off products initialize a fixed ZAR transaction.
- Monthly and annual recurring products initialize a fixed transaction with the exact approved Paystack plan code, allowing Paystack to create the subscription during checkout.
- The callback verifies the Live transaction before reporting success.
- `charge.success` verifies the Live transaction again before revenue and CRM writes.
- Webhook delivery is idempotent by Paystack reference; CRM payment insertion is also guarded by the same reference.

## Resolved open questions

1. Clients may pay online for all approved fixed-price offerings; EFT invoices are not part of this launch.
2. Paid customers are written into the latest online CRM schema already deployed/maintained by Claude.
3. CRM records include name, WhatsApp number, email, product, Paystack reference, amount, currency, paid timestamp, and once-off/recurring classification. Sensitive contact values remain encrypted in the CRM PII vault.
4. Checkout requires name, WhatsApp number, and email.
5. Recurring checkout uses Paystack transaction initialization with the server-owned plan code because it keeps the customer in one checkout flow and preserves Paystack subscription creation.
6. No live customer purchase or test webhook purchase is performed by this implementation.

## Verification gates

Run focused Paystack/catalogue/CRM tests, then `npm test`, `npm run check:worker`, `npm run check`, `npm run build:cloudflare`, and `npx wrangler deploy --dry-run --env production`. The pre-existing missing `scripts/crm.ts` import remains a separately documented static-build blocker if it still fails; it must not be fixed through unrelated CRM edits.
