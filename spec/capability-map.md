# Capability Map: Straight Up Digital Live Checkout

| Module id | Responsibility | Depends on |
|---|---|---|
| paystack-plans | Create and reconcile live recurring Paystack plans from the website catalogue | — |
| checkout | Initialize fixed-amount Paystack transactions and redirect customers to hosted checkout | paystack-plans |
| payment-verification | Verify callbacks, signed webhooks, currency, amount, and idempotent payment state | checkout |
| pricing-ui | Replace eligible enquiry buttons with checkout choices while preserving quote-only safeguards | checkout, payment-verification |
| paid-customer-intake | Create or update one CRM inbound customer after independently verified payment, with retry-safe deduplication | payment-verification |
| deployment | Configure Worker secrets/routes, run tests, deploy the correct production Worker, and smoke-test public checkout | checkout, payment-verification, pricing-ui, paid-customer-intake |

Build order: paystack-plans → checkout → payment-verification → pricing-ui → paid-customer-intake → deployment
