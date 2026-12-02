import type { AgreementTerms } from "./commissions.ts";

type AgreementSession = { user: { id: string; role: string } };
const TENANT = "straight-up-digital";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: HEADERS });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: HEADERS });

function validDate(value: unknown, blank = false): value is string {
  if (blank && value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validTerms(value: unknown): value is AgreementTerms {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const terms = value as Record<string, unknown>;
  const keys = ["once_off_bps", "annual_hosting_bps", "monthly_hosting_first_bps", "monthly_hosting_trail_bps",
    "retainer_trail_bps", "audit_conversion_bonus_cents", "audit_conversion_days", "tier3_multiplier_bps",
    "clawback_days", "payout_day"];
  if (Object.keys(terms).length !== keys.length || keys.some(key => !Number.isSafeInteger(terms[key]))) return false;
  const rates = ["once_off_bps", "annual_hosting_bps", "monthly_hosting_first_bps", "monthly_hosting_trail_bps",
    "retainer_trail_bps", "tier3_multiplier_bps"];
  if (rates.some(key => (terms[key] as number) < 0 || (terms[key] as number) > 10_000)) return false;
  return (terms.audit_conversion_bonus_cents as number) >= 0 && (terms.audit_conversion_bonus_cents as number) <= 100_000_000
    && (terms.audit_conversion_days as number) >= 0 && (terms.audit_conversion_days as number) <= 3650
    && (terms.clawback_days as number) >= 0 && (terms.clawback_days as number) <= 3650
    && (terms.payout_day as number) >= 1 && (terms.payout_day as number) <= 28;
}

async function body(request: Request): Promise<Record<string, unknown> | Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
  if (Number(request.headers.get("content-length") || 0) > 8192) return fail(413, "Request is too large");
  const text = await request.text();
  if (text.length > 8192) return fail(413, "Request is too large");
  let value: unknown;
  try { value = JSON.parse(text); } catch { return fail(400, "Invalid request"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail(400, "A JSON object is required");
  return value as Record<string, unknown>;
}

async function listAgreements(db: D1Database): Promise<Response> {
  const rows = await db.prepare(`SELECT id,user_id,agreement_reference,agreement_version,effective_from,effective_to,
      verified_at,verified_by_user_id,active,terms_json,created_at
    FROM crm_commission_agreements WHERE tenant_id=? ORDER BY user_id,effective_from DESC,created_at DESC`).bind(TENANT).all();
  const agreements = [];
  for (const row of rows.results || []) {
    let stored: unknown;
    try { stored = JSON.parse(String(row.terms_json)); } catch { throw new Error("Commission agreement terms are invalid"); }
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) throw new Error("Commission agreement terms are invalid");
    const { signed_document_sha256: signedDocumentSha256, ...terms } = stored as Record<string, unknown>;
    if (!validTerms(terms) || typeof signedDocumentSha256 !== "string" || !/^[a-f0-9]{64}$/iu.test(signedDocumentSha256)) throw new Error("Commission agreement terms are invalid");
    const { terms_json: _termsJson, ...metadata } = row;
    agreements.push({ ...metadata, terms, signedDocumentSha256 });
  }
  return ok({ agreements });
}

async function closeAgreement(request: Request, session: AgreementSession, db: D1Database, agreementId: string): Promise<Response> {
  const parsed = await body(request);
  if (parsed instanceof Response) return parsed;
  if (Object.keys(parsed).length !== 1 || !validDate(parsed.effectiveTo)) return fail(400, "A valid agreement end date is required");
  const agreement = await db.prepare(`SELECT user_id,effective_from,effective_to FROM crm_commission_agreements
    WHERE tenant_id=? AND id=? AND active=1`).bind(TENANT, agreementId).first<{
      user_id: string; effective_from: string; effective_to: string;
    }>();
  if (!agreement) return fail(404, "Active agreement not found");
  const effectiveTo = parsed.effectiveTo;
  if (effectiveTo < agreement.effective_from || (agreement.effective_to && effectiveTo > agreement.effective_to)) {
    return fail(400, "Agreement end date must be within its effective period");
  }
  const now = new Date().toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE crm_commission_agreements SET effective_to=?
      WHERE tenant_id=? AND id=? AND active=1 AND effective_from<=?
        AND (effective_to='' OR effective_to>=?)`)
      .bind(effectiveTo, TENANT, agreementId, effectiveTo, effectiveTo),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'commission_agreement.closed','commission_agreement',?,?,?
      WHERE EXISTS (SELECT 1 FROM crm_commission_agreements WHERE tenant_id=? AND id=? AND effective_to=?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, agreementId, now, JSON.stringify({ effective_to: effectiveTo }),
        TENANT, agreementId, effectiveTo),
  ]);
  if (results[0]?.meta?.changes !== 1) return fail(409, "Agreement dates changed; reload and try again");
  if (results[1]?.meta?.changes !== 1) return fail(500, "Agreement closure could not be audited");
  return ok({ ok: true, agreementId, effectiveTo });
}

async function createAgreement(request: Request, session: AgreementSession, db: D1Database): Promise<Response> {
  const parsed = await body(request);
  if (parsed instanceof Response) return parsed;
  const allowed = ["userId", "reference", "version", "effectiveFrom", "effectiveTo", "terms", "signedDocumentSha256", "confirmSigned"];
  if (Object.keys(parsed).some(key => !allowed.includes(key))) return fail(400, "Unexpected agreement fields");
  const userId = parsed.userId;
  const reference = parsed.reference;
  const version = parsed.version;
  const effectiveFrom = parsed.effectiveFrom;
  const effectiveTo = parsed.effectiveTo;
  const signedHash = parsed.signedDocumentSha256;
  if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(userId)
      || typeof reference !== "string" || !/^[A-Za-z0-9._/-]{2,120}$/u.test(reference)
      || typeof version !== "string" || !/^[A-Za-z0-9._-]{1,60}$/u.test(version)
      || !validDate(effectiveFrom) || !validDate(effectiveTo, true) || (effectiveTo !== "" && effectiveTo < effectiveFrom)
      || !validTerms(parsed.terms) || typeof signedHash !== "string" || !/^[a-f0-9]{64}$/iu.test(signedHash)
      || parsed.confirmSigned !== true) return fail(400, "Enter valid agreement terms, dates, signed-document SHA-256, and confirm the signed copy was verified");

  const consultant = await db.prepare("SELECT id FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=1")
    .bind(TENANT, userId).first<{ id: string }>();
  if (!consultant) return fail(404, "Active representative not found");
  const endForOverlap = effectiveTo || "9999-12-31";
  const overlap = await db.prepare(`SELECT id FROM crm_commission_agreements
    WHERE tenant_id=? AND user_id=? AND active=1 AND effective_from<=?
      AND (effective_to='' OR effective_to>=?) LIMIT 1`)
    .bind(TENANT, userId, endForOverlap, effectiveFrom).first();
  if (overlap) return fail(409, "An active agreement overlaps these dates; close its effective period before adding another");

  const id = crypto.randomUUID(), now = new Date().toISOString();
  const terms = parsed.terms as AgreementTerms;
  const storedTerms = JSON.stringify({ ...terms, signed_document_sha256: signedHash });
  const results = await db.batch([
    db.prepare(`INSERT INTO crm_commission_agreements
      (tenant_id,id,user_id,agreement_reference,agreement_version,effective_from,effective_to,verified_at,verified_by_user_id,terms_json,active,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,1,? WHERE EXISTS (
        SELECT 1 FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=1
      ) AND NOT EXISTS (
        SELECT 1 FROM crm_commission_agreements WHERE tenant_id=? AND user_id=? AND active=1
          AND effective_from<=? AND (effective_to='' OR effective_to>=?)
      )`)
      .bind(TENANT, id, userId, reference, version, effectiveFrom, effectiveTo, now, session.user.id, storedTerms, now,
        TENANT, userId, TENANT, userId, endForOverlap, effectiveFrom),
    db.prepare(`UPDATE crm_users SET commission_agreement_id=?,updated_at=?
      WHERE tenant_id=? AND id=? AND role='consultant' AND active=1
        AND EXISTS (SELECT 1 FROM crm_commission_agreements WHERE tenant_id=? AND id=? AND user_id=?)`)
      .bind(id, now, TENANT, userId, TENANT, id, userId),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'commission_agreement.verified','commission_agreement',?,?,?
      WHERE EXISTS (SELECT 1 FROM crm_commission_agreements WHERE tenant_id=? AND id=? AND user_id=?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, id, now,
        JSON.stringify({ agreement_reference: reference, agreement_version: version, effective_from: effectiveFrom, effective_to: effectiveTo, signed_document_sha256: signedHash }),
        TENANT, id, userId),
  ]);
  if (results[0]?.meta?.changes !== 1) return fail(409, "Agreement could not be saved; reload and check the representative's agreement dates");
  if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1) return fail(500, "Agreement could not be fully linked and audited");
  return ok({ ok: true, agreementId: id }, 201);
}

export async function commissionAgreementApi(request: Request, path: string, method: string, session: AgreementSession, db: D1Database): Promise<Response | null> {
  const closeMatch = path.match(/^\/api\/admin\/commission-agreements\/([A-Za-z0-9_-]{1,128})\/close$/u);
  if (path !== "/api/admin/commission-agreements" && !closeMatch) return null;
  if (session.user.role !== "owner") return fail(403, "Owner access required");
  if (closeMatch) {
    if (method !== "POST") return fail(405, "Method not allowed");
    return closeAgreement(request, session, db, closeMatch[1]);
  }
  if (method === "GET") return listAgreements(db);
  if (method === "POST") return createAgreement(request, session, db);
  return fail(405, "Method not allowed");
}
