-- One commission choice per product: a percentage of the sale, a fixed rand amount, or none.
-- A product with no row here keeps using the percentage in the rep's signed agreement.
CREATE TABLE IF NOT EXISTS crm_product_commission (
  tenant_id TEXT NOT NULL DEFAULT 'straight-up-digital',
  product_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('percent', 'rand', 'none')),
  percent_bps INTEGER NOT NULL DEFAULT 0 CHECK (percent_bps >= 0 AND percent_bps <= 10000),
  rand_cents INTEGER NOT NULL DEFAULT 0 CHECK (rand_cents >= 0 AND rand_cents <= 10000000),
  updated_by_user_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, product_id)
);
ALTER TABLE crm_payments ADD COLUMN commission_product_id TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_commissions ADD COLUMN calc_mode TEXT NOT NULL DEFAULT 'percent';
ALTER TABLE crm_commissions ADD COLUMN fixed_amount_cents INTEGER NOT NULL DEFAULT 0;
-- Lead tiers now follow where the lead came from: yours and reps' leads are tier 1, sweeps tier 2, website tier 3.
UPDATE crm_contacts SET lead_source_tier = 'tier3', lead_source_set_at = created_at WHERE lead_source_tier = 'unknown' AND source = 'website_inbound';
UPDATE crm_contacts SET lead_source_tier = 'tier2', lead_source_set_at = created_at WHERE lead_source_tier = 'unknown' AND source = 'sweep';
UPDATE crm_contacts SET lead_source_tier = 'tier1', lead_source_set_at = created_at WHERE lead_source_tier = 'unknown' AND source IN ('crm_manual', 'manual', 'csv_import', 'legacy_import');
