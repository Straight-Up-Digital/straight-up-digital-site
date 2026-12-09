// Opt-out and do-not-contact list. Only keyed hashes of emails and phone numbers are stored, never the values.
import { lookupIdentityCandidates } from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type SuppressionSession = { user: { id: string; role: string } };
type SuppressionEnv = PiiCryptoEnv & { CRM_DB: D1Database };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
export type Identity = { email?: string; phone?: string };

/** Every hash form of an identity, one per active and legacy key, so key rotation never un-suppresses anyone. */
export async function suppressionHashes(env: SuppressionEnv, identity: Identity): Promise<Array<{ hash: string; type: "email" | "phone" }>> {
  const out: Array<{ hash: string; type: "email" | "phone" }> = [];
  for (const kind of ["email", "phone"] as const) {
    const value = (identity[kind] || "").trim();
    if (!value) continue;
    for (const candidate of await lookupIdentityCandidates(env as never, TENANT, kind, kind === "email" ? value.toLowerCase() : value)) {
      out.push({ hash: `${kind}:${candidate.keyId}:${candidate.digest}`, type: kind });
    }
  }
  return out;
}

export async function isSuppressed(env: SuppressionEnv, identity: Identity): Promise<boolean> {
  for (const item of await suppressionHashes(env, identity)) {
    const row = await env.CRM_DB.prepare("SELECT 1 x FROM crm_suppression_hashes WHERE tenant_id=? AND identity_hash=? LIMIT 1").bind(TENANT, item.hash).first();
    if (row) return true;
  }
  return false;
}

export async function suppressionStatements(env: SuppressionEnv, identity: Identity, reason: string, now: string): Promise<D1PreparedStatement[]> {
  return (await suppressionHashes(env, identity)).map((item) => env.CRM_DB.prepare(
    "INSERT OR IGNORE INTO crm_suppression_hashes (tenant_id,identity_hash,identity_type,reason,created_at) VALUES(?,?,?,?,?)",
  ).bind(TENANT, item.hash, item.type, reason, now));
}

const REASONS = ["opted_out", "complaint", "wrong_number", "compliance_list", "other"];

export async function suppressionApi(request: Request, path: string, method: string, session: SuppressionSession, env: SuppressionEnv): Promise<Response | null> {
  if (path !== "/api/admin/suppression" && !/^\/api\/admin\/suppression\/\d{1,12}$/u.test(path)) return null;
  if (!["owner", "admin"].includes(session.user.role)) return fail(403, "Owner or admin access required");
  const db = env.CRM_DB;
  if (path === "/api/admin/suppression" && method === "GET") {
    const rows = await db.prepare("SELECT rowid id,identity_type,reason,created_at FROM crm_suppression_hashes WHERE tenant_id=? ORDER BY created_at DESC LIMIT 500").bind(TENANT).all();
    const total = await db.prepare("SELECT COUNT(*) n FROM crm_suppression_hashes WHERE tenant_id=?").bind(TENANT).first<{ n: number }>();
    return ok({ total: total?.n || 0, entries: rows.results || [] });
  }
  if (path === "/api/admin/suppression" && method === "POST") {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
    const text = await request.text();
    if (text.length > 200_000) return fail(413, "Request is too large");
    let body: unknown;
    try { body = JSON.parse(text); } catch { return fail(400, "Invalid request"); }
    const list = Array.isArray((body as { entries?: unknown })?.entries) ? (body as { entries: unknown[] }).entries : [body];
    if (list.length < 1 || list.length > 500) return fail(400, "Send between 1 and 500 entries");
    const now = new Date().toISOString();
    const statements: D1PreparedStatement[] = [];
    for (const raw of list) {
      const item = raw as { email?: unknown; phone?: unknown; reason?: unknown };
      const email = typeof item?.email === "string" ? item.email.trim() : "", phone = typeof item?.phone === "string" ? item.phone.trim() : "";
      const reason = typeof item?.reason === "string" && REASONS.includes(item.reason) ? item.reason : "compliance_list";
      if ((!email && !phone) || email.length > 254 || phone.length > 40) return fail(400, "Each entry needs an email or a phone number");
      if (phone && phone.replace(/\D/gu, "").length < 7) return fail(400, "Enter a valid phone number");
      statements.push(...await suppressionStatements(env, { email, phone }, reason, now));
    }
    statements.push(db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, "suppression.added", "suppression", "list", now, JSON.stringify({ entries: list.length })));
    await db.batch(statements);
    return ok({ ok: true, added: list.length }, 201);
  }
  const match = path.match(/^\/api\/admin\/suppression\/(\d{1,12})$/u);
  if (match && method === "DELETE") {
    await db.prepare("DELETE FROM crm_suppression_hashes WHERE tenant_id=? AND rowid=?").bind(TENANT, Number(match[1])).run();
    await db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, "suppression.removed", "suppression", match[1], new Date().toISOString(), "{}").run();
    return ok({ ok: true });
  }
  return fail(405, "Method not allowed");
}
