import {
  decryptPii,
  encryptedPiiKeyId,
  encryptPii,
  lookupCandidates,
  type LookupCandidate,
  type PiiContext,
  type PiiCryptoEnv,
} from "../../shared/pii-vault.mts";

export type VaultEntityType =
  | "user" | "contact" | "website_enquiry" | "activity" | "quote" | "invoice"
  | "payment" | "recurring_item" | "project" | "audit" | "report_file" | "legacy_record";

export type VaultEnv = PiiCryptoEnv;

export interface EncryptedVaultPayload {
  ciphertext: string;
  keyId: string;
}
export interface VaultWriteGuard {
  sql: string;
  bindings: Array<string | number>;
}

export function lookupToken(candidate: LookupCandidate): string {
  return `hmac:v1:${candidate.keyId}:${candidate.digest}`;
}

export async function encryptVaultPayload(
  env: VaultEnv,
  context: PiiContext,
  payload: unknown,
): Promise<EncryptedVaultPayload> {
  const ciphertext = await encryptPii(env, context, JSON.stringify(payload));
  return { ciphertext, keyId: encryptedPiiKeyId(ciphertext) };
}

export async function decryptVaultPayload<T>(
  env: VaultEnv,
  context: PiiContext,
  ciphertext: string,
): Promise<T> {
  const plaintext = await decryptPii(env, context, ciphertext);
  try {
    return JSON.parse(plaintext) as T;
  } catch {
    throw new Error("Stored CRM PII payload is invalid");
  }
}

export function vaultContext(tenantId: string, entityType: VaultEntityType, entityId: string): PiiContext {
  return { tenantId, entityType, entityId };
}

export function vaultUpsertStatement(
  db: D1Database,
  context: PiiContext,
  encrypted: EncryptedVaultPayload,
  now: string,
  guard?: VaultWriteGuard,
): D1PreparedStatement {
  const insert = guard
    ? `INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
      SELECT ?,?,?,?,?,1,?,? WHERE ${guard.sql}`
    : `INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
      VALUES(?,?,?,?,?,1,?,?)`;
  return db.prepare(`${insert}
    ON CONFLICT(tenant_id,entity_type,entity_id) DO UPDATE SET
      ciphertext=excluded.ciphertext,key_id=excluded.key_id,payload_version=excluded.payload_version,updated_at=excluded.updated_at`)
    .bind(context.tenantId, context.entityType, context.entityId, encrypted.ciphertext, encrypted.keyId, now, now, ...(guard?.bindings || []));
}

export async function lookupIdentityCandidates(
  env: VaultEnv,
  tenantId: string,
  kind: "email" | "phone",
  value: string,
): Promise<LookupCandidate[]> {
  return lookupCandidates(env, tenantId, kind, value);
}

export function lookupHashStatements(
  db: D1Database,
  context: PiiContext,
  kind: "email" | "phone",
  candidates: LookupCandidate[],
  createdAt: string,
  guard?: VaultWriteGuard,
): D1PreparedStatement[] {
  const insert = guard
    ? `INSERT INTO crm_pii_lookup_hashes (tenant_id,entity_type,entity_id,identity_type,key_id,lookup_hmac,created_at)
      SELECT ?,?,?,?,?,?,? WHERE ${guard.sql}`
    : `INSERT INTO crm_pii_lookup_hashes (tenant_id,entity_type,entity_id,identity_type,key_id,lookup_hmac,created_at)
      VALUES(?,?,?,?,?,?,?)`;
  return candidates.map((candidate) => db.prepare(`${insert}
    ON CONFLICT(tenant_id,entity_type,entity_id,identity_type,key_id) DO UPDATE SET
      lookup_hmac=excluded.lookup_hmac`)
    .bind(context.tenantId, context.entityType, context.entityId, kind, candidate.keyId, candidate.digest, createdAt, ...(guard?.bindings || [])));
}
