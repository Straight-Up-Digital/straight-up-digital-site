-- Client report share links (only a hash of the link token is stored) and Google Maps checks.
CREATE TABLE IF NOT EXISTS crm_audit_shares (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  token_hash TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  audit_id TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_id, token_hash)
);
CREATE INDEX IF NOT EXISTS idx_crm_audit_shares_audit ON crm_audit_shares (tenant_id, audit_id);

CREATE TABLE IF NOT EXISTS crm_maps_checks (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  contact_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('listed', 'rank')),
  status TEXT NOT NULL CHECK (status IN ('listed', 'not_listed', 'ranked', 'not_ranked')),
  position INTEGER,
  rating REAL,
  reviews INTEGER,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, contact_id, kind),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES crm_contacts (tenant_id, id) ON DELETE CASCADE
);
