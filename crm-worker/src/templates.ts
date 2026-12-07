// Message templates for WhatsApp and email drafts. Templates are our own wording and hold no personal data.
type TemplateSession = { user: { id: string; role: string } };
type TemplateEnv = { CRM_DB: D1Database };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const CHANNELS = ["whatsapp", "email"];
const PLACEHOLDER = /\{([a-z_]{1,30})\}/gu;
const ALLOWED_PLACEHOLDERS = new Set(["greeting", "first_name", "business", "finding", "town", "sender"]);

async function parse(request: Request): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return { response: fail(415, "JSON request required") };
  const raw = await request.text();
  if (raw.length > 8192) return { response: fail(413, "Request is too large") };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { response: fail(400, "Invalid request") }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { response: fail(400, "A JSON object is required") };
  return { body: value as Record<string, unknown> };
}

function validate(body: Record<string, unknown>, partial: boolean): { value: Record<string, string | number> } | { error: string } {
  const allowed = ["name", "channel", "subject", "body", "sortOrder"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return { error: "Unexpected template fields" };
  const out: Record<string, string | number> = {};
  if (!partial || "name" in body) {
    if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 80) return { error: "Name must be 2 to 80 characters" };
    out.name = body.name.trim();
  }
  if (!partial || "channel" in body) {
    if (typeof body.channel !== "string" || !CHANNELS.includes(body.channel)) return { error: "Channel must be whatsapp or email" };
    out.channel = body.channel;
  }
  if (!partial || "body" in body) {
    if (typeof body.body !== "string" || body.body.trim().length < 5 || body.body.length > 2000) return { error: "Message must be 5 to 2,000 characters" };
    out.body = body.body;
  }
  if ("subject" in body || !partial) {
    const subject = body.subject === undefined ? "" : body.subject;
    if (typeof subject !== "string" || subject.length > 200) return { error: "Subject must be at most 200 characters" };
    out.subject = subject;
  }
  if ("sortOrder" in body) {
    if (!Number.isInteger(body.sortOrder) || (body.sortOrder as number) < 0 || (body.sortOrder as number) > 1000) return { error: "Invalid sort order" };
    out.sortOrder = body.sortOrder as number;
  }
  for (const key of ["subject", "body"]) {
    const text = out[key];
    if (typeof text === "string") for (const match of text.matchAll(PLACEHOLDER)) {
      if (!ALLOWED_PLACEHOLDERS.has(match[1])) return { error: `Unknown placeholder {${match[1]}}. Use greeting, first_name, business, finding, town or sender.` };
    }
  }
  return { value: out };
}

export async function templatesApi(request: Request, path: string, method: string, session: TemplateSession, env: TemplateEnv): Promise<Response | null> {
  const match = path.match(/^\/api\/templates(?:\/([A-Za-z0-9_-]{1,64}))?$/u);
  if (!match) return null;
  const id = match[1];
  const db = env.CRM_DB;
  const canWrite = session.user.role === "owner" || session.user.role === "admin";
  if (!id && method === "GET") {
    const rows = await db.prepare(`SELECT id,name,channel,subject,body,sort_order,is_default,updated_at FROM crm_message_templates
      WHERE tenant_id=? ORDER BY sort_order,name LIMIT 100`).bind(TENANT).all();
    return ok({ templates: rows.results || [] });
  }
  if (!canWrite) return fail(403, "Owner or admin access required");
  const now = new Date().toISOString();
  if (!id && method === "POST") {
    const parsed = await parse(request);
    if ("response" in parsed) return parsed.response;
    const checked = validate(parsed.body, false);
    if ("error" in checked) return fail(400, checked.error);
    const count = await db.prepare("SELECT COUNT(*) n FROM crm_message_templates WHERE tenant_id=?").bind(TENANT).first<{ n: number }>();
    if ((count?.n || 0) >= 60) return fail(409, "Template limit reached");
    const newId = `tpl_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const v = checked.value;
    await db.batch([
      db.prepare(`INSERT INTO crm_message_templates (tenant_id,id,name,channel,subject,body,sort_order,is_default,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,0,?,?)`).bind(TENANT, newId, v.name, v.channel, v.subject, v.body, v.sortOrder ?? 100, now, now),
      db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
        VALUES(?,?,?,'template.created','template',?,?,'{}')`).bind(TENANT, crypto.randomUUID(), session.user.id, newId, now),
    ]);
    return ok({ ok: true, id: newId }, 201);
  }
  if (id && method === "PATCH") {
    const parsed = await parse(request);
    if ("response" in parsed) return parsed.response;
    const checked = validate(parsed.body, true);
    if ("error" in checked) return fail(400, checked.error);
    const columns: Record<string, string> = { name: "name", channel: "channel", subject: "subject", body: "body", sortOrder: "sort_order" };
    const keys = Object.keys(checked.value);
    if (!keys.length) return fail(400, "Nothing to update");
    const results = await db.batch([
      db.prepare(`UPDATE crm_message_templates SET ${keys.map((k) => `${columns[k]}=?`).join(",")},updated_at=? WHERE tenant_id=? AND id=?`)
        .bind(...keys.map((k) => checked.value[k]), now, TENANT, id),
      db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
        SELECT ?,?,?,'template.updated','template',?,?,? WHERE EXISTS (SELECT 1 FROM crm_message_templates WHERE tenant_id=? AND id=? AND updated_at=?)`)
        .bind(TENANT, crypto.randomUUID(), session.user.id, id, now, JSON.stringify({ fields: keys }), TENANT, id, now),
    ]);
    if (results[0]?.meta?.changes !== 1) return fail(404, "Template not found");
    return ok({ ok: true });
  }
  if (id && method === "DELETE") {
    if (session.user.role !== "owner") return fail(403, "Owner access required");
    const results = await db.batch([
      db.prepare("DELETE FROM crm_message_templates WHERE tenant_id=? AND id=? AND is_default=0").bind(TENANT, id),
      db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
        VALUES(?,?,?,'template.deleted','template',?,?,'{}')`).bind(TENANT, crypto.randomUUID(), session.user.id, id, now),
    ]);
    if (results[0]?.meta?.changes !== 1) return fail(404, "Only your own templates can be deleted");
    return ok({ ok: true });
  }
  return fail(405, "Method not allowed");
}
