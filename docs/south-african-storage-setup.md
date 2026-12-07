# CRM and website data storage status

## Current decision and release posture

The approved CRM architecture uses Cloudflare D1 with EU jurisdiction. The owner approved this cross-border choice subject to POPIA safeguards. It is not a claim of South African-only processing or legal certification. Production D1 migrations `0001` through `0009` have been applied. Production keyrings are installed on the website and CRM Workers; secret values are not stored in this repository.

The website enquiry path uses encrypted payloads. The historical plaintext intake columns are left blank by that path. This does not mean the whole CRM is protected: code review found remaining plaintext paths for CRM user identity, contact identity and notes, activities, finance fields, assignment reasons, commissions, and audit/report handling. Do not treat the CRM as ready for real customer records.

The current branch contains a fail-closed production API gate. Production requests, except health and setup-status diagnostics, are blocked unless `CRM_PII_RELEASE_READY` is exactly `true`; the checked-in production setting is `false`. This safety change has not been deployed. Do not enable the setting or deploy an unreviewed release. Owner onboarding and authenticated synthetic end-to-end verification are also incomplete.

## Records, backups, and historical-data hold

A local SQLite CRM database exists at `C:\Users\Saint\business_auditor\reports\straight_up_digital.sqlite3`. Prior schema-only mapping counted 2,755 contacts; customer row values were not inspected for this task. Historical Firestore contents have not been inspected. An encrypted D1 snapshot, R2 objects, and key archives are to be preserved.

No historical data was imported, deleted, or inspected as part of this work. Keep the local database and all historical Firestore, D1, R2, and key-archive material on a **no-import/no-delete hold** until a separately reviewed migration, retention schedule, recovery test, and authorized disposition are completed. Backup retention and expiry schedules are not verified; do not claim a configured retention period or automated backup policy without evidence.

## Data-flow and security notes

- Keep encryption and lookup key material in the authorized Worker secret/binding configuration only. Never place values in Git, logs, command output, public `.env` files, or chat.
- Use EU D1 only under the approved architecture and disclose relevant cross-border processing accurately in the privacy notice. Review the actual service-provider terms and processing roles before relying on this as a legal assessment.
- Website encryption at intake does not substitute for reviewing every CRM write, read, export, report, logging, and backup path.
- Do not enable `CRM_PII_RELEASE_READY`, create sales-representative accounts, import records, or expose customer data until every PII path is protected and verified, owner onboarding is complete through the secure HTTPS setup flow, and authenticated synthetic end-to-end tests pass.
- Never request or exchange the owner's password in chat. The owner must enter it directly through the HTTPS setup flow after release gates pass.

## Verification and change control

Use synthetic data only for tests. Tests must establish that blocked production routes do not touch D1, encrypted fields round-trip correctly, authorization boundaries hold, and all remaining identity, notes, activity, finance, assignment, commission, reporting, audit, logging, export, and recovery paths are covered.

The production API gate in this branch is not yet deployed. Do not perform a production deployment as part of documentation updates. Reassess this status from the repository, deployment configuration, and approved operational records before any launch decision.

This note is an operational status summary, not legal advice or a POPIA certification.
