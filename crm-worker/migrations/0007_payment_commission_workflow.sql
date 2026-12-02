-- Record commission attribution at payment entry and the durable quote-acceptance timestamp.
-- Validated on the approved EU test D1 first. Applied to production on 2026-11-30 after explicit user authorization.
ALTER TABLE crm_payments ADD COLUMN commission_item_type TEXT NOT NULL DEFAULT ''
  CHECK (commission_item_type IN ('', 'once_off', 'annual_hosting', 'monthly_hosting_first', 'monthly_hosting_trail', 'retainer_trail'));
ALTER TABLE crm_payments ADD COLUMN commission_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_payments ADD COLUMN commission_source_tier TEXT NOT NULL DEFAULT 'unknown'
  CHECK (commission_source_tier IN ('tier1', 'tier2', 'tier3', 'unknown'));
ALTER TABLE crm_payments ADD COLUMN commission_source_type TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_quotes ADD COLUMN accepted_at TEXT NOT NULL DEFAULT '';
