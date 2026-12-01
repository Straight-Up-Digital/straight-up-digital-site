-- Additive PII vault schema. This migration does not transform existing values.
-- Plaintext must not be copied into these tables; application code must encrypt
-- before writes and blank legacy plaintext columns before any customer import.
CREATE TABLE IF NOT EXISTS crm_pii_vault (
  tenant_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN (
    'user', 'contact', 'website_enquiry', 'activity', 'quote', 'invoice',
    'payment', 'recurring_item', 'project', 'audit', 'report_file', 'legacy_record'
  )),
  entity_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL CHECK (substr(ciphertext, 1, 7) = 'enc:v2:'),
  key_id TEXT NOT NULL,
  payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS crm_pii_lookup_hashes (
  tenant_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('user', 'contact', 'website_enquiry')),
  entity_id TEXT NOT NULL,
  identity_type TEXT NOT NULL CHECK (identity_type IN ('email', 'phone')),
  key_id TEXT NOT NULL,
  lookup_hmac TEXT NOT NULL CHECK (length(lookup_hmac) = 64),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, entity_type, entity_id, identity_type, key_id),
  UNIQUE (tenant_id, entity_type, identity_type, key_id, lookup_hmac),
  FOREIGN KEY (tenant_id, entity_type, entity_id)
    REFERENCES crm_pii_vault (tenant_id, entity_type, entity_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_crm_pii_lookup
  ON crm_pii_lookup_hashes (tenant_id, identity_type, key_id, lookup_hmac);
