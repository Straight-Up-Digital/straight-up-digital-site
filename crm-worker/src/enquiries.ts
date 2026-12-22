import { isSuppressed } from "./suppression.ts";
import {
  decryptVaultPayload,
  encryptVaultPayload,
  lookupIdentityCandidates,
  vaultContext,
} from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type EnquirySession = { user: { id: string; role: string } };
type EnquiryEnv = PiiCryptoEnv & { CRM_DB: D1Database };
type EnquiryPii = { businessName: string; contactName: string; email: string; phone: string; message: string; serviceInterest: string; websiteUrl: string };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
function validEnquiryPii(value: unknown): value is EnquiryPii {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  const limits: Record<keyof EnquiryPii, number> = {
    businessName: 200, contactName: 120, email: 254, phone: 50, message: 2000, serviceInterest: 120, websiteUrl: 2048,
  };
  return Object.entries(limits).every(([key, max]) =>
    typeof payload[key] === "string" && (payload[key] as string).length <= max)
    && typeof payload.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(payload.email);
}
async function parse(request: Request): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return { response: fail(415, "JSON request required") };
  if (Number(request.headers.get("content-length") || 0) > 8192) return { response: fail(413, "Request is too large") };
  const raw = await request.text();
  if (raw.length > 8192) return { response: fail(413, "Request is too large") };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { response: fail(400, "Invalid request") }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { response: fail(400, "A JSON object is required") };
  return { body: value as Record<string, unknown> };
}
async function assignEnquiryApi(request: Request, path: string, method: string, session: EnquirySession, db: D1Database): Promise<Response | null> {
  const match = path.match(/^\/api\/admin\/enquiries\/([A-Za-z0-9_-]{1,128})\/assign$/u);
  if (!match) return null;
  if (method !== "POST") return fail(405, "Method not allowed");
  if (session.user.role !== "owner") return fail(403, "Owner access required");
  const parsed = await parse(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  const assignmentReasons = ["", "owner_review", "rep_capacity", "specialist_fit", "client_request"];
  if (Object.keys(b).some(key => !["userId", "leadSourceTier", "reason"].includes(key))
      || (b.userId !== "" && typeof b.userId !== "string")
      || (b.leadSourceTier !== undefined && (typeof b.leadSourceTier !== "string" || !["unknown", "tier1", "tier2", "tier3"].includes(b.leadSourceTier)))
      || (b.reason !== undefined && (typeof b.reason !== "string" || !assignmentReasons.includes(b.reason)))) return fail(400, "Choose a valid representative, lead-source tier, and assignment reason");
  const userId = typeof b.userId === "string" ? b.userId : "";
  const enquiryId = match[1];
  const enquiry = await db.prepare("SELECT id,linked_contact_id,assigned_user_id FROM crm_website_enquiries WHERE tenant_id=? AND id=?")
    .bind(TENANT, enquiryId).first<{ id: string; linked_contact_id: string; assigned_user_id: string }>();
  if (!enquiry) return fail(404, "Website enquiry not found");
  const contactId = enquiry.linked_contact_id || "";
  // Website enquiries are always tier 3 once they are linked to a contact.
  const tier = contactId ? "tier3" : "unknown";
  if (userId && !contactId) return fail(409, "Convert this enquiry to a contact before assigning a representative");
  if (userId) {
    const rep = await db.prepare("SELECT id FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=1").bind(TENANT, userId).first<{ id: string }>();
    if (!rep) return fail(400, "Only an active consultant can receive an enquiry");
  }
    if (contactId) {
    const contact = await db.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, contactId).first<{ id: string }>();
    if (!contact) return fail(409, "The linked contact is missing; resolve the enquiry link before assignment");
  }
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    contactId
      ? db.prepare("UPDATE crm_website_enquiries SET assigned_user_id=? WHERE tenant_id=? AND id=? AND EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)").bind(userId, TENANT, enquiryId, TENANT, contactId)
      : db.prepare("UPDATE crm_website_enquiries SET assigned_user_id=? WHERE tenant_id=? AND id=?").bind(userId, TENANT, enquiryId),
  ];
  if (contactId) {
    statements.push(db.prepare("UPDATE crm_contacts SET assigned_user_id=?,lead_source_tier=?,lead_source_set_at=?,updated_at=? WHERE tenant_id=? AND id=? AND EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND assigned_user_id=?)")
      .bind(userId, tier, tier === "unknown" ? "" : now, now, TENANT, contactId, TENANT, enquiryId, userId));
  }
  statements.push(db.prepare(`INSERT INTO crm_lead_assignment_history (tenant_id,id,entity_type,entity_id,previous_user_id,new_user_id,actor_user_id,reason,created_at)
    SELECT ?,?,'website_enquiry',?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND assigned_user_id=?)`)
    .bind(TENANT, crypto.randomUUID(), enquiryId, enquiry.assigned_user_id || "", userId, session.user.id, typeof b.reason === "string" ? b.reason : "", now, TENANT, enquiryId, userId));
  statements.push(db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    SELECT ?,?,?,'website_enquiry.assigned','website_enquiry',?,?,? WHERE EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND assigned_user_id=?)`)
    .bind(TENANT, crypto.randomUUID(), session.user.id, enquiryId, now, JSON.stringify({ previous_user_id: enquiry.assigned_user_id || "", new_user_id: userId, lead_source_tier: b.leadSourceTier, linked_contact: Boolean(contactId) }), TENANT, enquiryId, userId));
  const results = await db.batch(statements);
  if (results[0]?.meta?.changes !== 1) return fail(404, "Website enquiry not found");
  let historyIndex = 1;
  if (contactId) {
    if (results[1]?.meta?.changes !== 1) return fail(409, "The linked contact could not be assigned");
    historyIndex++;
  }
  if (results[historyIndex]?.meta?.changes !== 1) return fail(500, "Assignment history could not be saved");
  if (results[historyIndex + 1]?.meta?.changes !== 1) return fail(500, "Assignment could not be audited");
  return ok({ ok: true, enquiryId, contactId: contactId || null, assignedUserId: userId || null, leadSourceTier: b.leadSourceTier });
}

async function convertEnquiry(session: EnquirySession, env: EnquiryEnv, enquiryId: string): Promise<Response> {
  const db = env.CRM_DB;
  const enquiry = await db.prepare(`SELECT e.id,e.linked_contact_id,v.ciphertext
    FROM crm_website_enquiries e LEFT JOIN crm_pii_vault v
      ON v.tenant_id=e.tenant_id AND v.entity_type='website_enquiry' AND v.entity_id=e.id
    WHERE e.tenant_id=? AND e.id=?`).bind(TENANT, enquiryId).first<{ id: string; linked_contact_id: string; ciphertext: string | null }>();
  if (!enquiry) return fail(404, "Website enquiry not found");
  if (enquiry.linked_contact_id) return ok({ ok: true, contactId: enquiry.linked_contact_id, idempotent: true });
  if (typeof enquiry.ciphertext !== "string") return fail(409, "Enquiry data is unavailable for conversion");
  const payload = await decryptVaultPayload<unknown>(env, vaultContext(TENANT, "website_enquiry", enquiryId), enquiry.ciphertext);
  if (!validEnquiryPii(payload)) return fail(409, "Enquiry data does not meet contact validation requirements");

  if (await isSuppressed(env, { email: payload.email, phone: payload.phone })) return fail(409, "This person asked not to be contacted, so the enquiry cannot be converted to a lead");
  const emailCandidates = await lookupIdentityCandidates(env, TENANT, "email", payload.email);
  const phoneCandidates = payload.phone.trim() ? await lookupIdentityCandidates(env, TENANT, "phone", payload.phone) : [];
  for (const [kind, candidates] of [["email", emailCandidates], ["phone", phoneCandidates]] as const) {
    for (const candidate of candidates) {
      const duplicate = await db.prepare(`SELECT entity_id FROM crm_pii_lookup_hashes
        WHERE tenant_id=? AND entity_type='contact' AND identity_type=? AND key_id=? AND lookup_hmac=? LIMIT 1`)
        .bind(TENANT, kind, candidate.keyId, candidate.digest).first<{ entity_id: string }>();
      if (duplicate) return fail(409, "A matching contact already exists; resolve the duplicate before converting this enquiry");
    }
  }

  const contactId = crypto.randomUUID(), activityId = crypto.randomUUID(), now = new Date().toISOString();
  const contactContext = vaultContext(TENANT, "contact", contactId);
  const contactPii = await encryptVaultPayload(env, contactContext, {
    businessName: payload.businessName, firstName: payload.contactName, surname: "", email: payload.email, phone: payload.phone,
    location: "", town: "", websiteUrl: payload.websiteUrl, sector: "", notes: "",
  });
  const activityContext = vaultContext(TENANT, "activity", activityId);
  const activityPii = await encryptVaultPayload(env, activityContext, {
    summary: payload.message || `Website enquiry: ${payload.serviceInterest || "general"}`,
    outcome: payload.serviceInterest,
  });
  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO crm_contacts (tenant_id,id,business_name,lead_status,pipeline_stage,source,created_at,updated_at,lead_source_tier,lead_source_set_at)
      SELECT ?,?,'','new','new','website_inbound',?,?,'tier3',?
      WHERE EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND linked_contact_id='')`)
      .bind(TENANT, contactId, now, now, now, TENANT, enquiryId),
    db.prepare(`INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
      SELECT ?,'contact',?,?,?,1,?,? WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)`)
      .bind(TENANT, contactId, contactPii.ciphertext, contactPii.keyId, now, now, TENANT, contactId),
    ...[...emailCandidates.map(candidate => ({ kind: "email" as const, candidate })), ...phoneCandidates.map(candidate => ({ kind: "phone" as const, candidate }))]
      .map(({ kind, candidate }) => db.prepare(`INSERT INTO crm_pii_lookup_hashes
        (tenant_id,entity_type,entity_id,identity_type,key_id,lookup_hmac,created_at)
        SELECT ?,'contact',?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_pii_vault WHERE tenant_id=? AND entity_type='contact' AND entity_id=?)`)
        .bind(TENANT, contactId, kind, candidate.keyId, candidate.digest, now, TENANT, contactId)),
    db.prepare(`INSERT INTO crm_activities (tenant_id,id,contact_id,event_type,channel,direction,summary,outcome,created_at)
      SELECT ?,?,?,'message','email','inbound','','',? WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)`)
      .bind(TENANT, activityId, contactId, now, TENANT, contactId),
    db.prepare(`INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
      SELECT ?,'activity',?,?,?,1,?,? WHERE EXISTS (SELECT 1 FROM crm_activities WHERE tenant_id=? AND id=?)`)
      .bind(TENANT, activityId, activityPii.ciphertext, activityPii.keyId, now, now, TENANT, activityId),
    db.prepare("UPDATE crm_website_enquiries SET linked_contact_id=? WHERE tenant_id=? AND id=? AND linked_contact_id='' AND EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)")
      .bind(contactId, TENANT, enquiryId, TENANT, contactId),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'website_enquiry.converted','contact',?,?,? WHERE EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND linked_contact_id=?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, contactId, now, JSON.stringify({ source: "website_inbound" }), TENANT, enquiryId, contactId),
  ];
  const results = await db.batch(statements);
  if (results.some(result => result?.meta?.changes !== 1)) return fail(409, "The enquiry could not be converted; reload and check its current status");
  return ok({ ok: true, enquiryId, contactId }, 201);
}

export async function enquiryApi(request: Request, path: string, method: string, session: EnquirySession, env: EnquiryEnv): Promise<Response | null> {
  const db = env.CRM_DB;
  const convertMatch = path.match(/^\/api\/admin\/enquiries\/([A-Za-z0-9_-]{1,128})\/convert$/u);
  if (convertMatch) {
    if (method !== "POST") return fail(405, "Method not allowed");
    if (session.user.role !== "owner") return fail(403, "Owner access required");
    return convertEnquiry(session, env, convertMatch[1]);
  }
  return assignEnquiryApi(request, path, method, session, db);
}
