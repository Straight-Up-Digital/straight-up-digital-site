PRAGMA foreign_keys = ON;

ALTER TABLE crm_sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_crm_sessions_user_expiry ON crm_sessions (user_id, expires_at);

ALTER TABLE crm_contacts ADD COLUMN assigned_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_contacts ADD COLUMN legacy_payload_json TEXT NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_crm_contacts_assigned ON crm_contacts (tenant_id, assigned_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS crm_users (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'consultant')),
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_iterations INTEGER NOT NULL DEFAULT 310000 CHECK (password_iterations BETWEEN 100000 AND 1000000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_users_email ON crm_users (tenant_id, lower(email));
CREATE INDEX IF NOT EXISTS idx_crm_users_role ON crm_users (tenant_id, role, active);

CREATE TABLE IF NOT EXISTS crm_audit_events (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_crm_audit_events_entity ON crm_audit_events (tenant_id, entity_type, entity_id, created_at DESC);

CREATE TABLE IF NOT EXISTS crm_commissions (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT NOT NULL DEFAULT '',
  commission_amount_cents INTEGER NOT NULL CHECK (commission_amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'ZAR' CHECK (currency = 'ZAR'),
  status TEXT NOT NULL DEFAULT 'owed' CHECK (status IN ('owed', 'paid', 'hold', 'void')),
  agreement_reference TEXT NOT NULL DEFAULT '',
  earned_at TEXT NOT NULL,
  paid_at TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES crm_users (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES crm_contacts (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_crm_commissions_user_status ON crm_commissions (tenant_id, user_id, status, earned_at DESC);

CREATE TABLE IF NOT EXISTS crm_website_enquiries (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  business_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  service_interest TEXT NOT NULL DEFAULT '',
  form_type TEXT NOT NULL DEFAULT 'contact',
  source TEXT NOT NULL DEFAULT 'website',
  received_at TEXT NOT NULL,
  consent_given INTEGER NOT NULL DEFAULT 0 CHECK (consent_given IN (0, 1)),
  consent_text_version TEXT NOT NULL DEFAULT '',
  consent_timestamp TEXT NOT NULL DEFAULT '',
  linked_contact_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'converted', 'dismissed')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_website_enquiries_status ON crm_website_enquiries (tenant_id, status, received_at DESC);

CREATE TABLE IF NOT EXISTS crm_report_files (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  file_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('application/pdf', 'application/json')),
  content_length INTEGER NOT NULL CHECK (content_length >= 0),
  sha256 TEXT NOT NULL,
  data BLOB NOT NULL,
  contact_id TEXT NOT NULL DEFAULT '',
  audit_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, file_key)
);
CREATE INDEX IF NOT EXISTS idx_crm_report_files_contact ON crm_report_files (tenant_id, contact_id, created_at DESC);

ALTER TABLE crm_audits ADD COLUMN google_status TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN google_rating REAL;
ALTER TABLE crm_audits ADD COLUMN google_review_count INTEGER;
ALTER TABLE crm_audits ADD COLUMN quote_amount_cents INTEGER;
ALTER TABLE crm_audits ADD COLUMN coverage_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE crm_audits ADD COLUMN full_audit_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE crm_audits ADD COLUMN scope_items_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE crm_audits ADD COLUMN report_file_key TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN client_report_url TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_audits ADD COLUMN client_report_published_at TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS crm_legacy_records (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  source_table TEXT NOT NULL,
  source_id TEXT NOT NULL,
  record_json TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, source_table, source_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_legacy_records_source ON crm_legacy_records (tenant_id, source_table);

CREATE TABLE IF NOT EXISTS crm_migration_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source_sha256 TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('started', 'complete', 'failed')),
  counts_json TEXT NOT NULL DEFAULT '{}',
  file_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT ''
);
