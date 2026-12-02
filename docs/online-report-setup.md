# Online audit-report status and operating notes

## Current release status

Public online report publication and client-response handling must remain disabled until the CRM release gates pass. The last recorded production status in the previous guide was `AUDIT_REPORTS_ENABLED=false`; live flag state has not been independently rechecked in this continuation. Do not enable the feature or publish a report as part of this work.

The CRM production API is hosted at `https://crm.straightupdigital.co.za`. Its checked-in release gate is fail-closed, but that gate has not been deployed. The production setup status was last recorded as incomplete and unconfigured. Owner onboarding and authenticated synthetic end-to-end verification remain outstanding. The CRM is not ready for real customer records.

The report implementation uses Firestore for website enquiry/report data. The CRM uses EU-jurisdiction Cloudflare D1. Website intake encryption and configured keyrings do not resolve the remaining plaintext CRM paths. Cross-border processing and provider terms must be described accurately; this document is not a POPIA assessment.

The business email provider is Zoho Mail API. End-to-end report-response delivery to the intended inbox has not been verified in this release state. Do not describe that path as tested.

## Intended customer journey (not yet released)

The public form does not run the complete local audit engine. Until an approved and secured integration is implemented, an owner would review a request and run the audit in the private Business Auditor application. A customer-safe report must be previewed for accuracy and disclosure safety before any publication.

A published report is intended to be a branded web page with a private, unguessable access link, expiry and revocation controls. Client choices are non-binding and must not be represented as an accepted quote or payment. Report response messages must be tested using synthetic data before enabling the flow.

The local CRM/audit application must remain bound to `127.0.0.1`; never expose it through a public tunnel. Treat report URLs as bearer credentials and share only with the intended recipient.

## Release gates before any future activation

1. Complete the CRM PII review for user identity, contact identity and notes, activities, finance fields, assignment reasons, commissions, reports, audit records, logs, exports, backups and recovery.
2. Deploy only a reviewed release that keeps the production API fail-closed until the gates are demonstrably complete. Do not set `CRM_PII_RELEASE_READY=true` prematurely.
3. Complete the owner setup through the secure HTTPS flow. The owner must choose and enter their own credentials there; never request or transmit a password in chat.
4. Verify authorization, report publication, browser rendering, client response, email delivery, revocation and expiry using synthetic data only. Confirm no internal scorecard, pricing or CRM-only data is exposed.
5. Verify privacy wording, the real provider configuration, and the actual retention/deletion behavior before production use. Backup retention remains unverified.
6. Preserve existing local, Firestore, D1, R2 and key-archive data. No historical import or deletion is authorized by this guide.

Until these gates pass, do not publish production customer reports or invite clients to submit personal information through an unverified audit flow.