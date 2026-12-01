PRAGMA foreign_keys = ON;

-- Identity and session hardening. Existing sessions are empty; old sessions are invalidated by the CRM release.
ALTER TABLE crm_sessions ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital';
ALTER TABLE crm_sessions ADD COLUMN csrf_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_users ADD COLUMN email_normalized TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_users ADD COLUMN commission_agreement_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_users ADD COLUMN created_by_user_id TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_users_tenant_email_normalized
  ON crm_users (tenant_id, email_normalized);

CREATE TABLE IF NOT EXISTS crm_password_setup_tokens (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  token_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
  created_by_user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES crm_users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_crm_setup_tokens_expiry
  ON crm_password_setup_tokens (tenant_id, expires_at);

-- The agreement is stored per representative. A missing verified row means no commission may be calculated.
CREATE TABLE IF NOT EXISTS crm_commission_agreements (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agreement_reference TEXT NOT NULL,
  agreement_version TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL,
  verified_by_user_id TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, agreement_version),
  FOREIGN KEY (tenant_id, user_id) REFERENCES crm_users (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_crm_commission_agreements_user_active
  ON crm_commission_agreements (tenant_id, user_id, active, effective_from);

-- Commission rows are immutable calculation snapshots, with reversible linkage for refunds/clawbacks.
ALTER TABLE crm_commissions ADD COLUMN item_type TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE crm_commissions ADD COLUMN source_tier TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE crm_commissions ADD COLUMN rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (rate_bps >= 0);
ALTER TABLE crm_commissions ADD COLUMN source_multiplier_bps INTEGER NOT NULL DEFAULT 0 CHECK (source_multiplier_bps >= 0);
ALTER TABLE crm_commissions ADD COLUMN net_collected_cents INTEGER NOT NULL DEFAULT 0 CHECK (net_collected_cents >= 0);
ALTER TABLE crm_commissions ADD COLUMN vat_excluded_cents INTEGER NOT NULL DEFAULT 0 CHECK (vat_excluded_cents >= 0);
ALTER TABLE crm_commissions ADD COLUMN pass_through_excluded_cents INTEGER NOT NULL DEFAULT 0 CHECK (pass_through_excluded_cents >= 0);
ALTER TABLE crm_commissions ADD COLUMN audit_bonus_cents INTEGER NOT NULL DEFAULT 0 CHECK (audit_bonus_cents >= 0);
ALTER TABLE crm_commissions ADD COLUMN agreement_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN agreement_version TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN payment_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN payment_reference TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN payout_due_on TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN clawback_until TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN clawback_of_id TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_commissions_payment_user_item
  ON crm_commissions (tenant_id, payment_id, user_id, item_type)
  WHERE payment_id <> '';
CREATE INDEX IF NOT EXISTS idx_crm_commissions_user_earned
  ON crm_commissions (tenant_id, user_id, earned_at DESC, status);

-- A payment is commission-eligible only when an owner records cleared funds and the deductions are explicit.
ALTER TABLE crm_payments ADD COLUMN vat_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (vat_amount_cents >= 0);
ALTER TABLE crm_payments ADD COLUMN pass_through_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (pass_through_amount_cents >= 0);
ALTER TABLE crm_payments ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unverified' CHECK (payment_status IN ('unverified', 'cleared', 'refunded', 'reversed'));
ALTER TABLE crm_payments ADD COLUMN cleared_at TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_crm_payments_status_cleared
  ON crm_payments (tenant_id, payment_status, cleared_at);

-- A website enquiry can be assigned without granting the rep access to any other lead.
ALTER TABLE crm_website_enquiries ADD COLUMN assigned_user_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_crm_enquiries_assigned_status
  ON crm_website_enquiries (tenant_id, assigned_user_id, status, received_at DESC);
ALTER TABLE crm_contacts ADD COLUMN lead_source_tier TEXT NOT NULL DEFAULT 'unknown' CHECK (lead_source_tier IN ('tier1', 'tier2', 'tier3', 'unknown'));
ALTER TABLE crm_contacts ADD COLUMN lead_source_set_at TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_crm_contacts_assigned_updated
  ON crm_contacts (tenant_id, assigned_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS crm_lead_assignment_history (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('contact', 'website_enquiry')),
  entity_id TEXT NOT NULL,
  previous_user_id TEXT NOT NULL DEFAULT '',
  new_user_id TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

-- Queue/status equivalents keep the local CRM's durable audit and sweep operations representable in D1.
CREATE TABLE IF NOT EXISTS crm_audit_jobs (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  error_log TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_audit_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, job_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES crm_contacts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_crm_audit_jobs_status
  ON crm_audit_jobs (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS crm_sweep_jobs (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  town TEXT NOT NULL,
  trade TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  error_log TEXT NOT NULL DEFAULT '',
  result_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, job_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_sweep_jobs_status
  ON crm_sweep_jobs (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS crm_suppression_hashes (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  identity_hash TEXT NOT NULL,
  identity_type TEXT NOT NULL CHECK (identity_type IN ('email', 'phone', 'place_id')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, identity_hash)
);

CREATE TABLE IF NOT EXISTS crm_next_action_state (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  task_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
  snoozed_until TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, task_key)
);
CREATE TABLE IF NOT EXISTS crm_next_action_history (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  task_key TEXT NOT NULL,
  task_title TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('completed', 'snoozed', 'reopened')),
  snoozed_until TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_crm_next_action_history_date
  ON crm_next_action_history (tenant_id, created_at DESC);
