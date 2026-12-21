-- Rep audits wait for the owner to approve them before the rep may contact the lead.
-- Audits that already exist count as approved, and every existing lead is already cleared.
ALTER TABLE crm_audits ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE crm_audits ADD COLUMN run_by_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN reviewed_by_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN reviewed_at TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN review_note TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_contacts ADD COLUMN outreach_cleared INTEGER NOT NULL DEFAULT 0;
UPDATE crm_contacts SET outreach_cleared = 1;
CREATE INDEX IF NOT EXISTS idx_crm_audits_review ON crm_audits (tenant_id, review_status, created_at DESC);
