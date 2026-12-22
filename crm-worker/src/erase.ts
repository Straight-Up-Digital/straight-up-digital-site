// Erase a contact (POPIA right to deletion). Owner only, and the owner must type DELETE.
// A contact with money records (quotes, invoices, payments, commissions, recurring items, projects) cannot be removed
// outright because those records must be kept for tax, so such a contact is anonymised instead: every personal detail goes,
// the money rows stay. Either way the person's email and phone are added to the do-not-contact list as one-way hashes.
import { decryptVaultPayload, encryptVaultPayload, vaultContext, vaultUpsertStatement } from "./vault.ts";
import { suppressionStatements } from "./suppression.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type EraseSession = { user: { id: string; role: string } };
type EraseEnv = PiiCryptoEnv & { CRM_DB: D1Database };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const MONEY_TABLES = ["crm_quotes", "crm_invoices", "crm_payments", "crm_commissions", "crm_recurring_items", "crm_projects"];
const FINANCE_PII = [
  { table: "crm_quotes", entityType: "quote", payload: { description: "" } },
  { table: "crm_invoices", entityType: "invoice", payload: { description: "" } },
  { table: "crm_payments", entityType: "payment", payload: { reference: "", notes: "" } },
  { table: "crm_recurring_items", entityType: "recurring_item", payload: { description: "" } },
  { table: "crm_projects", entityType: "project", payload: { domain: "", hostingNotes: "", projectNotes: "", nextMilestone: "" } },
] as const;

export async function eraseApi(request: Request, path: string, method: string, session: EraseSession, env: EraseEnv): Promise<Response | null> {
  const match = path.match(/^\/api\/admin\/contacts\/([A-Za-z0-9_-]{1,128})\/erase$/u);
  if (!match || method !== "POST") return null;
  if (session.user.role !== "owner") return fail(403, "Only the owner can erase a contact");
  const id = match[1], db = env.CRM_DB;
  let body: { confirm?: unknown } = {};
  try { body = await request.json() as { confirm?: unknown }; } catch { /* handled below */ }
  if (body?.confirm !== "DELETE") return fail(400, "Type DELETE to confirm");
  const row = await db.prepare("SELECT v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id WHERE c.tenant_id=? AND c.id=?").bind(TENANT, id).first<{ ciphertext: string | null }>();
  if (!row) return fail(404, "Contact not found");
  // Never erase when the identity vault is missing or unreadable. Without the
  // original identity we cannot reliably create the required do-not-contact hashes.
  if (typeof row.ciphertext !== "string" || !row.ciphertext.startsWith("enc:v2:")) {
    return fail(409, "Contact identity data is unavailable. Erasure was not performed.");
  }
  let pii: Record<string, unknown>;
  try {
    const decrypted = await decryptVaultPayload<unknown>(env as never, vaultContext(TENANT, "contact", id), row.ciphertext);
    if (!decrypted || typeof decrypted !== "object" || Array.isArray(decrypted)) throw new Error("Invalid contact payload");
    pii = decrypted as Record<string, unknown>;
  } catch {
    return fail(409, "Contact identity data could not be verified. Erasure was not performed.");
  }
  const email = typeof pii.email === "string" ? pii.email.trim() : "";
  const phone = typeof pii.phone === "string" ? pii.phone.trim() : "";
  let hasMoney = false;
  for (const table of MONEY_TABLES) {
    if (await db.prepare(`SELECT 1 x FROM ${table} WHERE tenant_id=? AND contact_id=? LIMIT 1`).bind(TENANT, id).first()) { hasMoney = true; break; }
  }
  const now = new Date().toISOString(), mode = hasMoney ? "anonymised" : "deleted";
  const financePiiStatements: D1PreparedStatement[] = [];
  if (hasMoney) {
    // Financial rows remain for accounting, but their encrypted descriptive fields
    // are replaced with empty values so they no longer retain the person's details.
    for (const item of FINANCE_PII) {
      const records = await db.prepare(`SELECT id FROM ${item.table} WHERE tenant_id=? AND contact_id=?`).bind(TENANT, id).all<{ id: string }>();
      for (const record of records.results || []) {
        const context = vaultContext(TENANT, item.entityType, record.id);
        const encrypted = await encryptVaultPayload(env as never, context, item.payload);
        financePiiStatements.push(vaultUpsertStatement(db, context, encrypted, now));
      }
    }
  }
  const activityIds = "SELECT id FROM crm_activities WHERE tenant_id=? AND contact_id=?";
  const enquiryIds = "SELECT id FROM crm_website_enquiries WHERE tenant_id=? AND linked_contact_id=?";
  const statements: D1PreparedStatement[] = [
    ...await suppressionStatements(env as never, { email, phone }, "erased", now),
    ...financePiiStatements,
    db.prepare(`DELETE FROM crm_pii_vault WHERE tenant_id=? AND entity_type='activity' AND entity_id IN (${activityIds})`).bind(TENANT, TENANT, id),
    db.prepare(`DELETE FROM crm_pii_vault WHERE tenant_id=? AND entity_type='audit' AND entity_id IN (SELECT id FROM crm_audits WHERE tenant_id=? AND contact_id=?)`).bind(TENANT, TENANT, id),
    // Remove the enquiry rows as well as their vault records. Keeping an enquiry
    // without its ciphertext would make the enquiry list fail closed for everyone.
    db.prepare(`DELETE FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='website_enquiry' AND entity_id IN (${enquiryIds})`).bind(TENANT, TENANT, id),
    db.prepare(`DELETE FROM crm_pii_vault WHERE tenant_id=? AND entity_type='website_enquiry' AND entity_id IN (${enquiryIds})`).bind(TENANT, TENANT, id),
    db.prepare(`DELETE FROM crm_website_enquiries WHERE tenant_id=? AND linked_contact_id=?`).bind(TENANT, id),
    db.prepare("DELETE FROM crm_report_files WHERE tenant_id=? AND (contact_id=? OR audit_id IN (SELECT id FROM crm_audits WHERE tenant_id=? AND contact_id=?))").bind(TENANT, id, TENANT, id),
    db.prepare("DELETE FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='contact' AND entity_id=?").bind(TENANT, id),
    db.prepare("DELETE FROM crm_activities WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
    db.prepare("DELETE FROM crm_audits WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
    db.prepare("DELETE FROM crm_audit_shares WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
    db.prepare("DELETE FROM crm_maps_checks WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
    db.prepare("DELETE FROM crm_web_checks WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
  ];
  if (hasMoney) {
    // Keep accounting rows and identifiers, but strip contact and descriptive PII.
    const placeholder = await encryptVaultPayload(env as never, vaultContext(TENANT, "contact", id), { businessName: "Erased contact" });
    statements.push(
      db.prepare("UPDATE crm_contacts SET business_name='Erased contact',first_name='',surname='',email='',phone='',location='',town='',website_url='',sector='',notes='',legacy_payload_json='{}',marketing_consent=0,consent_text_version='',consent_recorded_at='',updated_at=? WHERE tenant_id=? AND id=?").bind(now, TENANT, id),
      db.prepare("UPDATE crm_quotes SET description='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      db.prepare("UPDATE crm_invoices SET description='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      db.prepare("UPDATE crm_payments SET reference='',notes='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      db.prepare("UPDATE crm_recurring_items SET description='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      db.prepare("UPDATE crm_projects SET domain='',hosting_notes='',project_notes='',next_milestone='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      db.prepare("UPDATE crm_commissions SET agreement_reference='',notes='' WHERE tenant_id=? AND contact_id=?").bind(TENANT, id),
      vaultUpsertStatement(db, vaultContext(TENANT, "contact", id), placeholder, now),
    );
  } else {
    statements.push(
      db.prepare("DELETE FROM crm_pii_vault WHERE tenant_id=? AND entity_type='contact' AND entity_id=?").bind(TENANT, id),
      db.prepare("DELETE FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, id),
    );
  }
  statements.push(db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)")
    .bind(TENANT, crypto.randomUUID(), session.user.id, "contact.erased", "contact", id, now, JSON.stringify({ mode })));
  await db.batch(statements);
  return ok({ ok: true, mode, kept: hasMoney ? "Money records were kept without any personal details." : "" });
}
