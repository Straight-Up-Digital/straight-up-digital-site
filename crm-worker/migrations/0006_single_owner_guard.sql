-- The initial bootstrap creates one primary owner; this protects it from
-- concurrent first-run requests even if request-level checks race.
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_users_one_owner_per_tenant
  ON crm_users (tenant_id)
  WHERE role = 'owner';
