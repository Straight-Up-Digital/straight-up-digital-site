# Paystack Live Checkout Specification

Review `SPEC-paystack-live-checkout.md` before implementation. The feature is intentionally gated on confirmation of the catalogue boundary, CRM write contract, customer-field requirements, annual recurring checkout method, and deployment timing.

Known pre-existing blocker: the normal static build currently fails because `src/pages/crm/index.astro` imports missing `scripts/crm.ts`. This is outside payment implementation scope and must be resolved separately before production deployment.
