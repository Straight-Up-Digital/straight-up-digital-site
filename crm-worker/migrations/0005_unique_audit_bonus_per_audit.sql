-- Store the verified audit record that anchors a one-time conversion bonus.
-- This prevents separate cleared instalments from earning the same bonus twice.
ALTER TABLE crm_commissions ADD COLUMN audit_conversion_id TEXT NOT NULL DEFAULT '';
-- Run after 0004_crm_auth_commissions_queues.sql, which adds audit_bonus_cents.
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_commissions_one_bonus_per_audit
  ON crm_commissions (tenant_id, audit_conversion_id)
  WHERE audit_bonus_cents > 0 AND audit_conversion_id <> '';
