-- Store bundle component list prices so a single payment can be split across
-- the signed once-off and annual-hosting commission rates.
ALTER TABLE crm_payments ADD COLUMN commission_bundle_build_list_cents INTEGER NOT NULL DEFAULT 0
  CHECK (commission_bundle_build_list_cents >= 0);
ALTER TABLE crm_payments ADD COLUMN commission_bundle_annual_hosting_list_cents INTEGER NOT NULL DEFAULT 0
  CHECK (commission_bundle_annual_hosting_list_cents >= 0);
