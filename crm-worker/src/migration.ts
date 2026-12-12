import { isSuppressed } from "./suppression.ts";
import { encryptVaultPayload, lookupIdentityCandidates, lookupToken, vaultContext } from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

const TENANT = "straight-up-digital";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_BATCH_SIZE = 10;
const MAX_EXPECTED_CONTACTS = 100_000;
const IMPORT_RUN_NOTE = "Owner-authenticated encrypted contact import";

type MigrationEnv = PiiCryptoEnv & { CRM_DB: D1Database };
type MigrationSession = { user: { id: string; role: string } };
type ContactPii = {
  businessName: string;
  firstName: string;
  surname: string;
  email: string;
  phone: string;
  location: string;
  town: string;
  websiteUrl: string;
  sector: string;
  notes: string;
  legacySource: string;
  legacyAuditDate: string;
  legacyNextFollowUpDate: string;
  legacyMarketingConsent: boolean;
  legacyConsentRecordedAt: string;
};
type ContactRecord = {
  sourceId: string;
  pii: ContactPii;
  indexEmail: boolean;
  indexPhone: boolean;
  leadStatus: string;
  pipelineStage: string;
  auditScore: number | null;
  auditDate: string;
  nextFollowUpDate: string;
  quoteAmountCents: number | null;
  monthlyFeeCents: number | null;
  hostingEnabled: boolean;
  marketingConsent: boolean;
  consentRecordedAt: string;
  createdAt: string;
  updatedAt: string;
};
type PreparedContact = {
  record: ContactRecord;
  id: string;
  ciphertext: string;
  keyId: string;
  emailCandidates: Awaited<ReturnType<typeof lookupIdentityCandidates>>;
  phoneCandidates: Awaited<ReturnType<typeof lookupIdentityCandidates>>;
  emailToken: string;
  phoneToken: string;
};

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function validDate(value: unknown, allowBlank = false): value is string {
  if (value === "" && allowBlank) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length >= 10 && value.length <= 64
    && /^\d{4}-\d{2}-\d{2}/u.test(value) && Number.isFinite(Date.parse(value));
}

function validCents(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 0);
}

function validContactRecord(value: unknown): value is ContactRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const fields = [
    "sourceId", "pii", "indexEmail", "indexPhone", "leadStatus", "pipelineStage", "auditScore", "auditDate",
    "nextFollowUpDate", "quoteAmountCents", "monthlyFeeCents", "hostingEnabled", "marketingConsent",
    "consentRecordedAt", "createdAt", "updatedAt",
  ];
  if (!hasOnlyKeys(row, fields) || typeof row.sourceId !== "string" || !/^[1-9]\d{0,19}$/u.test(row.sourceId)) return false;
  if (typeof row.pii !== "object" || row.pii === null || Array.isArray(row.pii)) return false;
  const pii = row.pii as Record<string, unknown>;
  const piiKeys = [
    "businessName", "firstName", "surname", "email", "phone", "location", "town", "websiteUrl", "sector",
    "notes", "legacySource", "legacyAuditDate", "legacyNextFollowUpDate", "legacyMarketingConsent", "legacyConsentRecordedAt",
  ];
  if (!hasOnlyKeys(pii, piiKeys)
      || typeof pii.businessName !== "string" || typeof pii.firstName !== "string" || typeof pii.surname !== "string"
      || typeof pii.email !== "string" || typeof pii.phone !== "string" || typeof pii.location !== "string"
      || typeof pii.town !== "string" || typeof pii.websiteUrl !== "string" || typeof pii.sector !== "string"
      || typeof pii.notes !== "string" || typeof pii.legacySource !== "string"
      || typeof pii.legacyAuditDate !== "string" || typeof pii.legacyNextFollowUpDate !== "string"
      || typeof pii.legacyMarketingConsent !== "boolean" || typeof pii.legacyConsentRecordedAt !== "string") return false;
  const contactPii: ContactPii = {
    businessName: pii.businessName, firstName: pii.firstName, surname: pii.surname, email: pii.email,
    phone: pii.phone, location: pii.location, town: pii.town, websiteUrl: pii.websiteUrl, sector: pii.sector,
    notes: pii.notes, legacySource: pii.legacySource, legacyAuditDate: pii.legacyAuditDate,
    legacyNextFollowUpDate: pii.legacyNextFollowUpDate, legacyMarketingConsent: pii.legacyMarketingConsent,
    legacyConsentRecordedAt: pii.legacyConsentRecordedAt,
  };
  if (contactPii.businessName.length < 1 || contactPii.businessName.length > 120 || contactPii.firstName.length > 120
      || contactPii.surname.length > 120 || contactPii.email.length > 254 || contactPii.phone.length > 40
      || contactPii.location.length > 200 || contactPii.town.length > 120 || contactPii.websiteUrl.length > 300
      || contactPii.sector.length > 120 || contactPii.notes.length > 5000 || contactPii.legacySource.length > 120
      || contactPii.legacyAuditDate.length > 120 || contactPii.legacyNextFollowUpDate.length > 120
      || contactPii.legacyConsentRecordedAt.length > 64) return false;
  if (contactPii.legacyMarketingConsent
      ? !validTimestamp(contactPii.legacyConsentRecordedAt)
      : contactPii.legacyConsentRecordedAt !== "") return false;
  if (typeof row.indexEmail !== "boolean" || typeof row.indexPhone !== "boolean") return false;
  if (row.indexEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(contactPii.email)) return false;
  if (row.indexPhone && (contactPii.phone.replace(/\D/gu, "").length < 7 || contactPii.phone.replace(/\D/gu, "").length > 15)) return false;
  if (typeof row.leadStatus !== "string" || !["new", "contacted", "qualified", "proposal_sent", "active_client", "not_interested", "do_not_contact"].includes(row.leadStatus)) return false;
  if (typeof row.pipelineStage !== "string" || !["new", "contacted", "quoted", "accepted", "live", "lost"].includes(row.pipelineStage)) return false;
  if (row.auditScore !== null && (!Number.isInteger(row.auditScore) || (row.auditScore as number) < 0 || (row.auditScore as number) > 100)) return false;
  if (!validDate(row.auditDate, true) || !validDate(row.nextFollowUpDate, true)) return false;
  if (!validCents(row.quoteAmountCents) || !validCents(row.monthlyFeeCents)) return false;
  if (typeof row.hostingEnabled !== "boolean" || typeof row.marketingConsent !== "boolean") return false;
  if (row.marketingConsent || row.consentRecordedAt !== "") return false;
  return validTimestamp(row.createdAt) && validTimestamp(row.updatedAt);
}

async function readBody(request: Request): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return { response: reply({ error: "JSON request required" }, 415) };
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) return { response: reply({ error: "Request is too large" }, 413) };
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return { response: reply({ error: "Request is too large" }, 413) };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { response: reply({ error: "Invalid request" }, 400) }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { response: reply({ error: "A JSON object is required" }, 400) };
  return { body: value as Record<string, unknown> };
}

async function candidateCollision(
  db: D1Database,
  kind: "email" | "phone",
  candidates: Awaited<ReturnType<typeof lookupIdentityCandidates>>,
  entityId: string,
): Promise<boolean> {
  for (const candidate of candidates) {
    const row = await db.prepare(`SELECT entity_id FROM crm_pii_lookup_hashes
      WHERE tenant_id=? AND entity_type='contact' AND identity_type=? AND key_id=? AND lookup_hmac=? AND entity_id<>? LIMIT 1`)
      .bind(TENANT, kind, candidate.keyId, candidate.digest, entityId).first();
    if (row) return true;
  }
  return false;
}

function activeToken(
  env: MigrationEnv,
  candidates: Awaited<ReturnType<typeof lookupIdentityCandidates>>,
): string {
  const candidate = candidates.find((item) => item.keyId === env.CRM_PII_ACTIVE_LOOKUP_KEY_ID);
  return candidate ? lookupToken(candidate) : "";
}

function contactStatements(
  db: D1Database,
  actorId: string,
  runId: string,
  sourceHash: string,
  expectedContactCount: number,
  item: PreparedContact,
  now: string,
): { statements: D1PreparedStatement[]; insertedStatementIndex: number } {
  const { record, id, ciphertext, emailCandidates, phoneCandidates, emailToken, phoneToken } = item;
  const statements: D1PreparedStatement[] = [];
  const insertedStatementIndex = 0;
  statements.push(db.prepare(`INSERT INTO crm_contacts
      (tenant_id,id,business_name,email,phone,lead_status,pipeline_stage,source,audit_score,audit_date,next_follow_up_date,
       quote_amount_cents,monthly_fee_cents,hosting_enabled,marketing_consent,consent_text_version,consent_recorded_at,
       created_at,updated_at,assigned_user_id,lead_source_tier)
      SELECT ?,?, '', ?, ?, ?, ?, 'legacy_import', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, '', 'unknown'
      WHERE EXISTS (SELECT 1 FROM crm_migration_runs
        WHERE id=? AND source_sha256=? AND status IN ('started','complete')
          AND json_extract(counts_json,'$.expectedContactCount')=?)
      ON CONFLICT(tenant_id,id) DO NOTHING`)
    .bind(TENANT, id, emailToken, phoneToken, record.leadStatus, record.pipelineStage, record.auditScore, record.auditDate,
      record.nextFollowUpDate, record.quoteAmountCents, record.monthlyFeeCents, record.hostingEnabled ? 1 : 0,
      0, "", record.createdAt, record.updatedAt, runId, sourceHash, expectedContactCount));
  statements.push(db.prepare(`INSERT INTO crm_pii_vault
      (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
      SELECT ?, 'contact', ?, ?, ?, 1, ?, ?
      WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)
      ON CONFLICT(tenant_id,entity_type,entity_id) DO NOTHING`)
    .bind(TENANT, id, ciphertext, item.keyId, now, now, TENANT, id));

  for (const [kind, candidates] of [["email", emailCandidates], ["phone", phoneCandidates]] as const) {
    for (const candidate of candidates) {
      statements.push(db.prepare(`INSERT INTO crm_pii_lookup_hashes
          (tenant_id,entity_type,entity_id,identity_type,key_id,lookup_hmac,created_at)
          SELECT ?, 'contact', ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM crm_pii_vault WHERE tenant_id=? AND entity_type='contact' AND entity_id=?)
          ON CONFLICT DO NOTHING`)
        .bind(TENANT, id, kind, candidate.keyId, candidate.digest, now, TENANT, id));
    }
  }

  const eventId = `legacy_contact_import_${record.sourceId}`;
  statements.push(db.prepare(`INSERT INTO crm_audit_events
      (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?, 'contact.legacy_import', 'contact', ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)
      ON CONFLICT(tenant_id,id) DO NOTHING`)
    .bind(TENANT, eventId, actorId, id, now, JSON.stringify({ source_sha256: sourceHash }), TENANT, id));

  return { statements, insertedStatementIndex };
}

export async function migrationApi(
  request: Request,
  path: string,
  method: string,
  session: MigrationSession,
  env: MigrationEnv,
): Promise<Response | null> {
  if (path !== "/api/admin/migration/contacts" || method !== "POST") return null;
  if (session.user.role !== "owner") return reply({ error: "Owner access required" }, 403);
  const parsed = await readBody(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body;
  const allowedFields = ["sourceSha256", "expectedContactCount", "contacts", "complete"];
  if (!hasOnlyKeys(body, allowedFields)
      || typeof body.sourceSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(body.sourceSha256)
      || typeof body.expectedContactCount !== "number" || !Number.isSafeInteger(body.expectedContactCount)
      || body.expectedContactCount < 1 || body.expectedContactCount > MAX_EXPECTED_CONTACTS
      || !Array.isArray(body.contacts) || body.contacts.length < 1 || body.contacts.length > MAX_BATCH_SIZE
      || (body.complete !== undefined && typeof body.complete !== "boolean")
      || !body.contacts.every(validContactRecord)) {
    return reply({ error: "Invalid migration batch" }, 400);
  }
  const sourceIds = (body.contacts as ContactRecord[]).map((row) => row.sourceId);
  if (new Set(sourceIds).size !== sourceIds.length) return reply({ error: "Duplicate source contact IDs in batch" }, 400);

  const db = env.CRM_DB, sourceHash = body.sourceSha256, expectedContactCount = body.expectedContactCount;
  const runId = "legacy_contacts", now = new Date().toISOString();
  const existingRun = await db.prepare(`SELECT source_sha256,status,counts_json FROM crm_migration_runs WHERE id=?`)
    .bind(runId).first<{ source_sha256: string; status: string; counts_json: string }>();
  if (existingRun) {
    let manifest: unknown;
    try { manifest = JSON.parse(existingRun.counts_json); } catch { return reply({ error: "Migration manifest is invalid; owner review is required" }, 409); }
    if (existingRun.source_sha256 !== sourceHash || !manifest || typeof manifest !== "object"
        || (manifest as Record<string, unknown>).expectedContactCount !== expectedContactCount
        || !["started", "complete"].includes(existingRun.status)) {
      return reply({ error: "Migration source does not match the recorded run; owner review is required" }, 409);
    }
  } else {
    const priorRun = await db.prepare(`SELECT id,source_sha256 FROM crm_migration_runs
      WHERE notes=? AND id<>? LIMIT 1`).bind(IMPORT_RUN_NOTE, runId).first<{ id: string; source_sha256: string }>();
    if (priorRun) return reply({ error: "A different contact import exists; owner reconciliation is required" }, 409);
  }
  let optedOutCount = 0;
  const prepared: PreparedContact[] = [];
  for (const row of body.contacts as ContactRecord[]) {
    const id = `legacy_contacts_${row.sourceId}`;
    // People on the opt-out list still come across (so the counts reconcile) but are locked as do-not-contact.
    const optedOut = await isSuppressed(env, { email: row.pii.email, phone: row.pii.phone });
    if (optedOut) optedOutCount++;
    const emailCandidates = row.indexEmail ? await lookupIdentityCandidates(env, TENANT, "email", row.pii.email) : [];
    const phoneCandidates = row.indexPhone ? await lookupIdentityCandidates(env, TENANT, "phone", row.pii.phone) : [];
    const emailCollision = emailCandidates.length ? await candidateCollision(db, "email", emailCandidates, id) : false;
    const phoneCollision = phoneCandidates.length ? await candidateCollision(db, "phone", phoneCandidates, id) : false;
    const context = vaultContext(TENANT, "contact", id);
    const encrypted = await encryptVaultPayload(env, context, row.pii);
    prepared.push({
      record: optedOut ? { ...row, leadStatus: "do_not_contact" } : row,
      id,
      ciphertext: encrypted.ciphertext,
      keyId: encrypted.keyId,
      emailCandidates: emailCollision ? [] : emailCandidates,
      phoneCandidates: phoneCollision ? [] : phoneCandidates,
      emailToken: emailCollision ? "" : activeToken(env, emailCandidates),
      phoneToken: phoneCollision ? "" : activeToken(env, phoneCandidates),
    });
  }

  const candidateOwners = new Map<string, Set<string>>();
  for (const item of prepared) {
    for (const [kind, candidates] of [["email", item.emailCandidates], ["phone", item.phoneCandidates]] as const) {
      for (const candidate of candidates) {
        const key = `${kind}:${candidate.keyId}:${candidate.digest}`;
        const owners = candidateOwners.get(key) || new Set<string>();
        owners.add(item.id);
        candidateOwners.set(key, owners);
      }
    }
  }
  for (const item of prepared) {
    const emailKey = item.emailCandidates.map((candidate) => `email:${candidate.keyId}:${candidate.digest}`);
    const phoneKey = item.phoneCandidates.map((candidate) => `phone:${candidate.keyId}:${candidate.digest}`);
    if (emailKey.some((key) => (candidateOwners.get(key)?.size || 0) > 1)) {
      item.emailCandidates = [];
      item.emailToken = "";
    }
    if (phoneKey.some((key) => (candidateOwners.get(key)?.size || 0) > 1)) {
      item.phoneCandidates = [];
      item.phoneToken = "";
    }
  }

  const statements = [db.prepare(`INSERT INTO crm_migration_runs
      (id,source_sha256,started_at,completed_at,status,counts_json,file_count,notes)
      VALUES(?,?,?,'','started',?,0,?)
      ON CONFLICT(id) DO NOTHING`).bind(runId, sourceHash, now, JSON.stringify({ expectedContactCount }), IMPORT_RUN_NOTE)];
  const contactInsertIndexes: number[] = [];
  for (const item of prepared) {
    const built = contactStatements(db, session.user.id, runId, sourceHash, expectedContactCount, item, now);
    contactInsertIndexes.push(statements.length + built.insertedStatementIndex);
    statements.push(...built.statements);
  }
  const results = await db.batch(statements);
  const persistedRun = await db.prepare(`SELECT source_sha256,status,counts_json FROM crm_migration_runs WHERE id=?`)
    .bind(runId).first<{ source_sha256: string; status: string; counts_json: string }>();
  let persistedManifest: unknown;
  try { persistedManifest = JSON.parse(persistedRun?.counts_json || ""); } catch { return reply({ error: "Migration manifest changed during import; owner review is required" }, 409); }
  if (!persistedRun || persistedRun.source_sha256 !== sourceHash
      || !persistedManifest || typeof persistedManifest !== "object"
      || (persistedManifest as Record<string, unknown>).expectedContactCount !== expectedContactCount
      || !["started", "complete"].includes(persistedRun.status)) {
    return reply({ error: "Migration source changed during import; owner review is required" }, 409);
  }
  const inserted = contactInsertIndexes.reduce((sum, index) => sum + (results[index]?.meta?.changes === 1 ? 1 : 0), 0);
  const result = {
    processed: prepared.length,
    lockedAsOptedOut: optedOutCount,
    inserted,
    alreadyPresent: prepared.length - inserted,
    identityCollisionsPreservedUnindexed: prepared.reduce((sum, item) =>
      sum + Number(item.record.indexEmail && item.emailCandidates.length === 0)
        + Number(item.record.indexPhone && item.phoneCandidates.length === 0), 0),
    complete: body.complete === true,
  };

  if (body.complete === true) {
    const total = await db.prepare(`SELECT COUNT(*) AS count FROM crm_contacts
      WHERE tenant_id=? AND id GLOB 'legacy_contacts_[0-9]*'`).bind(TENANT).first<{ count: number }>();
    const legacyContacts = Number(total?.count || 0);
    if (legacyContacts !== expectedContactCount) {
      return reply({ error: "Imported contact count does not match the source manifest; migration remains incomplete" }, 409);
    }
    const completion = await db.prepare(`UPDATE crm_migration_runs SET status='complete',completed_at=?,counts_json=?
      WHERE id=? AND source_sha256=? AND status IN ('started','complete')
        AND json_extract(counts_json,'$.expectedContactCount')=?`)
      .bind(new Date().toISOString(), JSON.stringify({ expectedContactCount, legacyContacts }), runId, sourceHash, expectedContactCount).run();
    if (completion.meta?.changes !== 1) return reply({ error: "Migration manifest changed before completion; owner review is required" }, 409);
  }
  return reply(result, 200);
}
