-- Web search checks: where a business's own website ranks for its trade, and which platforms it shows up on.
-- No business names or links are stored here, only platform names and numbers.
CREATE TABLE IF NOT EXISTS crm_web_checks (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  contact_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('web_rank', 'platforms')),
  status TEXT NOT NULL CHECK (status IN ('ranked', 'not_ranked', 'no_website', 'found', 'not_found')),
  position INTEGER,
  platforms TEXT NOT NULL DEFAULT '',
  rating REAL,
  reviews INTEGER,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, contact_id, kind),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES crm_contacts (tenant_id, id) ON DELETE CASCADE
);
