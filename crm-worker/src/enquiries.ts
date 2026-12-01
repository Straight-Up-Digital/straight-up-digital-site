type EnquirySession = { user: { id: string; role: string } };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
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
export async function enquiryApi(request: Request, path: string, method: string, session: EnquirySession, db: D1Database): Promise<Response | null> {
  const match = path.match(/^\/api\/admin\/enquiries\/([A-Za-z0-9_-]{1,128})\/assign$/u);
  if (!match) return null;
  if (method !== "POST") return fail(405, "Method not allowed");
  if (session.user.role !== "owner") return fail(403, "Owner access required");
  const parsed = await parse(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  if (Object.keys(b).some(key => !["userId", "leadSourceTier", "reason"].includes(key))
      || (b.userId !== "" && typeof b.userId !== "string") || typeof b.leadSourceTier !== "string"
      || !["unknown", "tier1", "tier2", "tier3"].includes(b.leadSourceTier)
      || (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 1000))) return fail(400, "Choose a valid representative and lead-source tier");
  const userId = typeof b.userId === "string" ? b.userId : "";
  if (userId) {
    const rep = await db.prepare("SELECT id FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=1").bind(TENANT, userId).first<{ id: string }>();
    if (!rep) return fail(400, "Only an active consultant can receive an enquiry");
  }
  const enquiryId = match[1];
  const enquiry = await db.prepare("SELECT id,linked_contact_id,assigned_user_id FROM crm_website_enquiries WHERE tenant_id=? AND id=?")
    .bind(TENANT, enquiryId).first<{ id: string; linked_contact_id: string; assigned_user_id: string }>();
  if (!enquiry) return fail(404, "Website enquiry not found");
  const contactId = enquiry.linked_contact_id || "";
  if (!contactId && b.leadSourceTier !== "unknown") return fail(400, "Set a lead tier only after the enquiry is linked to a contact");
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
      .bind(userId, b.leadSourceTier, b.leadSourceTier === "unknown" ? "" : now, now, TENANT, contactId, TENANT, enquiryId, userId));
  }
  statements.push(db.prepare(`INSERT INTO crm_lead_assignment_history (tenant_id,id,entity_type,entity_id,previous_user_id,new_user_id,actor_user_id,reason,created_at)
    SELECT ?,?,'website_enquiry',?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_website_enquiries WHERE tenant_id=? AND id=? AND assigned_user_id=?)`)
    .bind(TENANT, crypto.randomUUID(), enquiryId, enquiry.assigned_user_id || "", userId, session.user.id, typeof b.reason === "string" ? b.reason.trim() : "", now, TENANT, enquiryId, userId));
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
