import { clearPaymentApi } from "./payment-clear.ts";
import {
  decryptVaultPayload,
  encryptVaultPayload,
  vaultContext,
  vaultUpsertStatement,
} from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type FinanceSession = { user: { id: string; role: string } };
const TENANT = "straight-up-digital";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: HEADERS });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: HEADERS });
const PAYMENT_METHODS = ["manual", "eft", "paystack", "cash", "card", "other"];

async function jsonBody(request: Request): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return { response: fail(415, "JSON request required") };
  if (Number(request.headers.get("content-length") || 0) > 8192) return { response: fail(413, "Request is too large") };
  const text = await request.text();
  if (text.length > 8192) return { response: fail(413, "Request is too large") };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { response: fail(400, "Invalid request") }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { response: fail(400, "A JSON object is required") };
  return { body: parsed as Record<string, unknown> };
}
function onlyKeys(body: Record<string, unknown>, keys: string[]): boolean { return Object.keys(body).every(key => keys.includes(key)); }
function validDate(value: unknown, allowBlank = false): value is string {
  if (allowBlank && value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validCents(value: unknown, allowZero = false): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0) && value <= 100_000_000_000;
}
async function contactExists(db: D1Database, contactId: string): Promise<boolean> {
  const row = await db.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, contactId).first<{ id: string }>();
  return Boolean(row);
}
function auditStatement(db: D1Database, actor: string, action: string, entityType: string, entityId: string, now: string, metadata: Record<string, unknown>) {
  return db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)")
    .bind(TENANT, crypto.randomUUID(), actor, action, entityType, entityId, now, JSON.stringify(metadata));
}
async function audited(db: D1Database, actor: string, action: string, entityType: string, entityId: string, now: string, metadata: Record<string, unknown>, statement: D1PreparedStatement, extraStatements: D1PreparedStatement[] = []): Promise<boolean> {
  const results = await db.batch([statement, ...extraStatements, auditStatement(db, actor, action, entityType, entityId, now, metadata)]);
  return results.every((result) => result?.meta?.changes === 1);
}
function ownerOnly(session: FinanceSession): boolean { return session.user.role === "owner"; }
type FinanceEnv = PiiCryptoEnv;
type FinancePii = Partial<Record<
  "description" | "reference" | "notes" | "domain" | "hostingNotes" | "projectNotes" | "nextMilestone" | "businessName",
  string
>>;
type FinanceDbRow = Record<string, unknown> & {
  id: string;
  contact_id: string;
  ciphertext: unknown;
  contact_ciphertext: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readFinancePii(env: FinanceEnv, entityType: "quote" | "invoice" | "payment" | "recurring_item" | "project" | "contact", id: string, ciphertext: unknown): Promise<FinancePii> {
  if (typeof ciphertext !== "string") throw new Error("Finance PII vault record is missing");
  const pii = await decryptVaultPayload<unknown>(env, vaultContext(TENANT, entityType, id), ciphertext);
  if (!isRecord(pii) || Object.values(pii).some((value) => typeof value !== "string")) {
    throw new Error("Finance PII payload is invalid");
  }
  return {
    description: typeof pii.description === "string" ? pii.description : undefined,
    reference: typeof pii.reference === "string" ? pii.reference : undefined,
    notes: typeof pii.notes === "string" ? pii.notes : undefined,
    domain: typeof pii.domain === "string" ? pii.domain : undefined,
    hostingNotes: typeof pii.hostingNotes === "string" ? pii.hostingNotes : undefined,
    projectNotes: typeof pii.projectNotes === "string" ? pii.projectNotes : undefined,
    nextMilestone: typeof pii.nextMilestone === "string" ? pii.nextMilestone : undefined,
    businessName: typeof pii.businessName === "string" ? pii.businessName : undefined,
  };
}

async function financeRows<T extends { id: string; contact_id?: string; ciphertext: unknown; contact_ciphertext?: unknown }>(
  env: FinanceEnv,
  rows: T[],
  entityType: "quote" | "invoice" | "payment" | "recurring_item" | "project",
): Promise<Array<Omit<T, "ciphertext" | "contact_ciphertext"> & FinancePii & { business_name?: string }>> {
  return Promise.all(rows.map(async (row) => {
    const pii = await readFinancePii(env, entityType, row.id, row.ciphertext);
    const { ciphertext: _ciphertext, contact_ciphertext: contactCiphertext, ...fields } = row;
    if (typeof row.contact_id !== "string") return { ...fields, ...pii };
    const contactPii = await readFinancePii(env, "contact", row.contact_id, contactCiphertext);
    if (typeof contactPii.businessName !== "string") throw new Error("Contact PII payload is invalid");
    return { ...fields, ...pii, business_name: contactPii.businessName };
  }));
}

async function listFinance(db: D1Database, env: FinanceEnv): Promise<Response> {
  const [quotes, invoices, payments, recurring, projects] = await Promise.all([
    db.prepare(`SELECT q.id,q.contact_id,cipher.ciphertext,contact_cipher.ciphertext contact_ciphertext,q.quote_number,q.amount_cents,q.status,q.sent_at,q.due_at,q.created_at
      FROM crm_quotes q JOIN crm_contacts c ON c.tenant_id=q.tenant_id AND c.id=q.contact_id
      LEFT JOIN crm_pii_vault cipher ON cipher.tenant_id=q.tenant_id AND cipher.entity_type='quote' AND cipher.entity_id=q.id
      LEFT JOIN crm_pii_vault contact_cipher ON contact_cipher.tenant_id=c.tenant_id AND contact_cipher.entity_type='contact' AND contact_cipher.entity_id=c.id
      WHERE q.tenant_id=? ORDER BY q.created_at DESC LIMIT 500`).bind(TENANT).all<FinanceDbRow>(),
    db.prepare(`SELECT i.id,i.contact_id,cipher.ciphertext,contact_cipher.ciphertext contact_ciphertext,i.quote_id,i.invoice_number,i.amount_cents,i.issued_on,i.due_on,i.status,i.created_at,
      COALESCE(SUM(CASE WHEN p.payment_status NOT IN ('refunded','reversed') THEN p.amount_cents ELSE 0 END),0) recorded_amount_cents,
      COALESCE(SUM(CASE WHEN p.payment_status='cleared' THEN p.amount_cents ELSE 0 END),0) cleared_amount_cents
      FROM crm_invoices i JOIN crm_contacts c ON c.tenant_id=i.tenant_id AND c.id=i.contact_id
      LEFT JOIN crm_pii_vault cipher ON cipher.tenant_id=i.tenant_id AND cipher.entity_type='invoice' AND cipher.entity_id=i.id
      LEFT JOIN crm_pii_vault contact_cipher ON contact_cipher.tenant_id=c.tenant_id AND contact_cipher.entity_type='contact' AND contact_cipher.entity_id=c.id
      LEFT JOIN crm_payments p ON p.tenant_id=i.tenant_id AND p.invoice_id=i.id
      WHERE i.tenant_id=? GROUP BY i.tenant_id,i.id ORDER BY i.issued_on DESC LIMIT 500`).bind(TENANT).all<FinanceDbRow>(),
    db.prepare(`SELECT p.id,p.contact_id,p.invoice_id,cipher.ciphertext,contact_cipher.ciphertext contact_ciphertext,p.amount_cents,p.paid_on,p.method,p.payment_status,p.cleared_at,p.created_at,p.commission_item_type,p.commission_source_tier,
      p.commission_bundle_build_list_cents,p.commission_bundle_annual_hosting_list_cents,
      CASE WHEN p.commission_bundle_build_list_cents>0 AND p.commission_bundle_annual_hosting_list_cents>0 THEN
        EXISTS (SELECT 1 FROM crm_commissions c WHERE c.tenant_id=p.tenant_id AND c.payment_id=p.id AND c.item_type='once_off')
        AND EXISTS (SELECT 1 FROM crm_commissions c WHERE c.tenant_id=p.tenant_id AND c.payment_id=p.id AND c.item_type='annual_hosting')
      ELSE EXISTS (SELECT 1 FROM crm_commissions c WHERE c.tenant_id=p.tenant_id AND c.payment_id=p.id) END commission_recorded
      FROM crm_payments p JOIN crm_contacts c ON c.tenant_id=p.tenant_id AND c.id=p.contact_id
      LEFT JOIN crm_pii_vault cipher ON cipher.tenant_id=p.tenant_id AND cipher.entity_type='payment' AND cipher.entity_id=p.id
      LEFT JOIN crm_pii_vault contact_cipher ON contact_cipher.tenant_id=c.tenant_id AND contact_cipher.entity_type='contact' AND contact_cipher.entity_id=c.id
      WHERE p.tenant_id=? ORDER BY p.paid_on DESC LIMIT 500`).bind(TENANT).all<FinanceDbRow>(),
    db.prepare(`SELECT r.id,r.contact_id,r.item_type,cipher.ciphertext,contact_cipher.ciphertext contact_ciphertext,r.amount_cents,r.frequency,r.next_due_on,r.last_paid_on,r.active
      FROM crm_recurring_items r JOIN crm_contacts c ON c.tenant_id=r.tenant_id AND c.id=r.contact_id
      LEFT JOIN crm_pii_vault cipher ON cipher.tenant_id=r.tenant_id AND cipher.entity_type='recurring_item' AND cipher.entity_id=r.id
      LEFT JOIN crm_pii_vault contact_cipher ON contact_cipher.tenant_id=c.tenant_id AND contact_cipher.entity_type='contact' AND contact_cipher.entity_id=c.id
      WHERE r.tenant_id=? ORDER BY r.next_due_on LIMIT 500`).bind(TENANT).all<FinanceDbRow>(),
    db.prepare(`SELECT p.id,p.contact_id,p.status,cipher.ciphertext,contact_cipher.ciphertext contact_ciphertext,p.started_on,p.go_live_on,p.next_milestone_on,p.updated_at
      FROM crm_projects p JOIN crm_contacts c ON c.tenant_id=p.tenant_id AND c.id=p.contact_id
      LEFT JOIN crm_pii_vault cipher ON cipher.tenant_id=p.tenant_id AND cipher.entity_type='project' AND cipher.entity_id=p.id
      LEFT JOIN crm_pii_vault contact_cipher ON contact_cipher.tenant_id=c.tenant_id AND contact_cipher.entity_type='contact' AND contact_cipher.entity_id=c.id
      WHERE p.tenant_id=? ORDER BY p.updated_at DESC LIMIT 500`).bind(TENANT).all<FinanceDbRow>(),
  ]);
  const [quoteRows, invoiceRows, paymentRows, recurringRows, projectRows] = await Promise.all([
    financeRows(env, quotes.results || [], "quote"),
    financeRows(env, invoices.results || [], "invoice"),
    financeRows(env, payments.results || [], "payment"),
    financeRows(env, recurring.results || [], "recurring_item"),
    financeRows(env, projects.results || [], "project"),
  ]);
  return ok({ quotes: quoteRows, invoices: invoiceRows, payments: paymentRows, recurring: recurringRows, projects: projectRows });
}

async function createQuote(request: Request, session: FinanceSession, db: D1Database, env: FinanceEnv): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  if (!onlyKeys(b, ["contactId", "description", "amountCents", "dueAt"]) || typeof b.contactId !== "string" || b.contactId.length > 128
      || typeof b.description !== "string" || !b.description.trim() || b.description.length > 2000 || !validCents(b.amountCents, true)
      || !validDate(b.dueAt ?? "", true)) return fail(400, "Enter a contact, quote description, valid amount in cents, and optional expiry date");
  if (!await contactExists(db, b.contactId)) return fail(404, "Contact not found");
  const id = crypto.randomUUID(), now = new Date().toISOString(), quoteNumber = `SUD-Q-${now.slice(0, 7).replace("-", "")}-${id.slice(0, 8).toUpperCase()}`;
  const context = vaultContext(TENANT, "quote", id);
  const encrypted = await encryptVaultPayload(env, context, { description: b.description.trim() });
  const statement = db.prepare("INSERT INTO crm_quotes (tenant_id,id,contact_id,quote_number,description,amount_cents,status,sent_at,due_at,created_at,updated_at) VALUES(?,?,?,?,?,?,'draft','',?,?,?)")
    .bind(TENANT, id, b.contactId, quoteNumber, "", b.amountCents, b.dueAt || "", now, now);
  if (!await audited(db, session.user.id, "quote.created", "quote", id, now, { status: "draft" }, statement, [vaultUpsertStatement(db, context, encrypted, now)])) return fail(500, "Quote could not be saved");
  return ok({ ok: true, quoteId: id, quoteNumber, status: "draft" }, 201);
}
async function setQuoteStatus(request: Request, session: FinanceSession, db: D1Database, quoteId: string): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body, status = b.status;
  if (!onlyKeys(b, ["status"]) || typeof status !== "string" || !["draft", "sent", "accepted", "declined", "expired"].includes(status)) return fail(400, "Invalid quote status");
  const now = new Date().toISOString();
  const statement = db.prepare("UPDATE crm_quotes SET status=?,accepted_at=CASE WHEN ?='accepted' AND accepted_at='' THEN ? ELSE accepted_at END,sent_at=CASE WHEN ?='sent' AND sent_at='' THEN ? ELSE sent_at END,updated_at=? WHERE tenant_id=? AND id=?")
    .bind(status, status, now, status, now, now, TENANT, quoteId);
  const audit = db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    SELECT ?,?,?,'quote.status_changed','quote',?,?,? WHERE EXISTS (SELECT 1 FROM crm_quotes WHERE tenant_id=? AND id=?)`)
    .bind(TENANT, crypto.randomUUID(), session.user.id, quoteId, now, JSON.stringify({ status }), TENANT, quoteId);
  const results = await db.batch([statement, audit]);
  if (results[0]?.meta?.changes !== 1) return fail(404, "Quote not found");
  if (results[1]?.meta?.changes !== 1) return fail(500, "Quote status could not be audited");
  return ok({ ok: true, status });
}
async function createInvoice(request: Request, session: FinanceSession, db: D1Database, env: FinanceEnv): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  if (!onlyKeys(b, ["contactId", "quoteId", "description", "amountCents", "dueOn"]) || typeof b.contactId !== "string" || b.contactId.length > 128
      || (b.quoteId !== undefined && b.quoteId !== "" && typeof b.quoteId !== "string") || typeof b.description !== "string" || !b.description.trim() || b.description.length > 2000
      || !validCents(b.amountCents) || !validDate(b.dueOn)) return fail(400, "Enter a contact, description, positive amount in cents, and valid due date");
  if (!await contactExists(db, b.contactId)) return fail(404, "Contact not found");
  const quoteId = typeof b.quoteId === "string" && b.quoteId ? b.quoteId : null;
  if (quoteId) {
    const quote = await db.prepare("SELECT id FROM crm_quotes WHERE tenant_id=? AND id=? AND contact_id=?").bind(TENANT, quoteId, b.contactId).first<{ id: string }>();
    if (!quote) return fail(404, "Quote not found for this contact");
  }
  const id = crypto.randomUUID(), now = new Date().toISOString(), issuedOn = now.slice(0, 10), invoiceNumber = `SUD-${now.slice(0, 7).replace("-", "")}-${id.slice(0, 8).toUpperCase()}`;
  const context = vaultContext(TENANT, "invoice", id);
  const encrypted = await encryptVaultPayload(env, context, { description: b.description.trim() });
  const statement = db.prepare("INSERT INTO crm_invoices (tenant_id,id,contact_id,quote_id,invoice_number,description,amount_cents,issued_on,due_on,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,'issued',?)")
    .bind(TENANT, id, b.contactId, quoteId, invoiceNumber, "", b.amountCents, issuedOn, b.dueOn, now);
  if (!await audited(db, session.user.id, "invoice.created", "invoice", id, now, { status: "issued" }, statement, [vaultUpsertStatement(db, context, encrypted, now)])) return fail(500, "Invoice could not be saved");
  return ok({ ok: true, invoiceId: id, invoiceNumber, status: "issued", pdfReady: false }, 201);
}
async function recordPayment(request: Request, session: FinanceSession, db: D1Database, env: FinanceEnv): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  const commissionItemType = typeof b.commissionItemType === "string" ? b.commissionItemType : "";
  const vatAmountCents = b.vatAmountCents === undefined ? 0 : b.vatAmountCents;
  const passThroughAmountCents = b.passThroughAmountCents === undefined ? 0 : b.passThroughAmountCents;
  const bundleBuildListAmountCents = b.bundleBuildListAmountCents === undefined ? 0 : b.bundleBuildListAmountCents;
  const bundleAnnualHostingListAmountCents = b.bundleAnnualHostingListAmountCents === undefined ? 0 : b.bundleAnnualHostingListAmountCents;
  const hasBundleComponents = (typeof bundleBuildListAmountCents === "number" && bundleBuildListAmountCents > 0)
    || (typeof bundleAnnualHostingListAmountCents === "number" && bundleAnnualHostingListAmountCents > 0);
  if (!onlyKeys(b, ["contactId", "invoiceId", "amountCents", "paidOn", "method", "reference", "notes", "commissionItemType", "vatAmountCents", "passThroughAmountCents", "bundleBuildListAmountCents", "bundleAnnualHostingListAmountCents"]) || typeof b.contactId !== "string" || b.contactId.length > 128
      || (b.invoiceId !== undefined && b.invoiceId !== "" && typeof b.invoiceId !== "string") || !validCents(b.amountCents) || !validDate(b.paidOn)
      || (b.commissionItemType !== undefined && typeof b.commissionItemType !== "string") || !["", "once_off", "annual_hosting", "monthly_hosting_first", "monthly_hosting_trail", "retainer_trail"].includes(commissionItemType)
      || !validCents(vatAmountCents, true) || !validCents(passThroughAmountCents, true) || vatAmountCents + passThroughAmountCents > b.amountCents
      || (commissionItemType !== "" && vatAmountCents + passThroughAmountCents >= b.amountCents)
      || (b.bundleBuildListAmountCents !== undefined && !validCents(bundleBuildListAmountCents, true))
      || (b.bundleAnnualHostingListAmountCents !== undefined && !validCents(bundleAnnualHostingListAmountCents, true))
      || (hasBundleComponents && (commissionItemType !== "once_off" || !validCents(bundleBuildListAmountCents) || !validCents(bundleAnnualHostingListAmountCents)))
      || (b.method !== undefined && (typeof b.method !== "string" || !PAYMENT_METHODS.includes(b.method))) || (b.reference !== undefined && (typeof b.reference !== "string" || b.reference.length > 200))
      || (b.notes !== undefined && (typeof b.notes !== "string" || b.notes.length > 2000))) return fail(400, "Enter a contact, positive amount in cents, valid payment date, and valid optional details");
  const contact = await db.prepare("SELECT id,assigned_user_id,lead_source_tier,source FROM crm_contacts WHERE tenant_id=? AND id=?")
    .bind(TENANT, b.contactId).first<{ id: string; assigned_user_id: string; lead_source_tier: string; source: string }>();
  if (!contact) return fail(404, "Contact not found");
  const invoiceId = typeof b.invoiceId === "string" && b.invoiceId ? b.invoiceId : null;
  if (invoiceId) {
    const invoice = await db.prepare("SELECT amount_cents,status FROM crm_invoices WHERE tenant_id=? AND id=? AND contact_id=?").bind(TENANT, invoiceId, b.contactId).first<{ amount_cents: number; status: string }>();
    if (!invoice || invoice.status === "void") return fail(404, "Valid invoice not found for this contact");
    const paid = await db.prepare("SELECT COALESCE(SUM(amount_cents),0) total FROM crm_payments WHERE tenant_id=? AND invoice_id=? AND payment_status NOT IN ('refunded','reversed')").bind(TENANT, invoiceId).first<{ total: number }>();
    if ((paid?.total || 0) + b.amountCents > invoice.amount_cents) return fail(400, "Payment would exceed the remaining invoice balance");
  }
  const id = crypto.randomUUID(), now = new Date().toISOString();
  const context = vaultContext(TENANT, "payment", id);
  const encrypted = await encryptVaultPayload(env, context, { reference: b.reference || "", notes: b.notes || "" });
  const paymentBindings = [TENANT, id, b.contactId, invoiceId, b.amountCents, b.paidOn, b.method || "manual", "", "", now,
    vatAmountCents, passThroughAmountCents, commissionItemType, commissionItemType ? (contact.assigned_user_id || "") : "",
    commissionItemType ? contact.lead_source_tier : "unknown", commissionItemType ? contact.source : "",
    bundleBuildListAmountCents, bundleAnnualHostingListAmountCents] as const;
  const paymentInsert = invoiceId
    ? db.prepare(`INSERT INTO crm_payments (tenant_id,id,contact_id,invoice_id,amount_cents,paid_on,method,reference,notes,created_at,
        vat_amount_cents,pass_through_amount_cents,commission_item_type,commission_user_id,commission_source_tier,commission_source_type,
        commission_bundle_build_list_cents,commission_bundle_annual_hosting_list_cents,payment_status)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'unverified'
      WHERE EXISTS (
        SELECT 1 FROM crm_invoices i
        WHERE i.tenant_id=? AND i.id=? AND i.contact_id=? AND i.status<>'void'
          AND i.amount_cents - COALESCE((
            SELECT SUM(p.amount_cents) FROM crm_payments p
            WHERE p.tenant_id=i.tenant_id AND p.invoice_id=i.id
              AND p.payment_status NOT IN ('refunded','reversed')
          ),0) >= ?
      )`)
      .bind(...paymentBindings, TENANT, invoiceId, b.contactId, b.amountCents)
    : db.prepare(`INSERT INTO crm_payments (tenant_id,id,contact_id,invoice_id,amount_cents,paid_on,method,reference,notes,created_at,
        vat_amount_cents,pass_through_amount_cents,commission_item_type,commission_user_id,commission_source_tier,commission_source_type,
        commission_bundle_build_list_cents,commission_bundle_annual_hosting_list_cents,payment_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'unverified')`)
      .bind(...paymentBindings);
  const paymentVault = vaultUpsertStatement(db, context, encrypted, now, {
    sql: "EXISTS (SELECT 1 FROM crm_payments WHERE tenant_id=? AND id=?)",
    bindings: [TENANT, id],
  });
  const paymentAudit = db.prepare(`INSERT INTO crm_audit_events
      (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_payments WHERE tenant_id=? AND id=?)`)
    .bind(TENANT, crypto.randomUUID(), session.user.id, "payment.recorded_unverified", "payment", id, now,
      JSON.stringify({ payment_status: "unverified", invoice_id: invoiceId }), TENANT, id);
  const results = await db.batch([paymentInsert, paymentVault, paymentAudit]);
  if (results[0]?.meta?.changes !== 1) {
    return invoiceId
      ? fail(409, "Invoice balance changed; refresh and try again")
      : fail(500, "Payment record could not be saved");
  }
  if (!results.every((result) => result?.meta?.changes === 1)) return fail(500, "Payment record could not be saved");
  return ok({ ok: true, paymentId: id, paymentStatus: "unverified", commissionable: false }, 201);
}
async function saveRecurring(request: Request, session: FinanceSession, db: D1Database, env: FinanceEnv): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  if (!onlyKeys(b, ["contactId", "itemType", "description", "amountCents", "frequency", "nextDueOn"]) || typeof b.contactId !== "string" || b.contactId.length > 128
      || typeof b.itemType !== "string" || !["hosting", "retainer", "domain_renewal", "other"].includes(b.itemType)
      || typeof b.description !== "string" || b.description.length > 500 || !validCents(b.amountCents, true)
      || typeof b.frequency !== "string" || !["monthly", "annual"].includes(b.frequency) || !validDate(b.nextDueOn ?? "", true)) return fail(400, "Invalid recurring item details");
  if (!await contactExists(db, b.contactId)) return fail(404, "Contact not found");
  const id = crypto.randomUUID(), now = new Date().toISOString();
  const context = vaultContext(TENANT, "recurring_item", id);
  const encrypted = await encryptVaultPayload(env, context, { description: b.description });
  const statement = db.prepare("INSERT INTO crm_recurring_items (tenant_id,id,contact_id,item_type,description,amount_cents,frequency,next_due_on,last_paid_on,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'',1,?,?)")
    .bind(TENANT, id, b.contactId, b.itemType, "", b.amountCents, b.frequency, b.nextDueOn || "", now, now);
  if (!await audited(db, session.user.id, "recurring_item.created", "recurring_item", id, now, { frequency: b.frequency }, statement, [vaultUpsertStatement(db, context, encrypted, now)])) return fail(500, "Recurring item could not be saved");
  return ok({ ok: true, itemId: id }, 201);
}
function addMonthsIso(value: string, count: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const index = month - 1 + count, targetYear = year + Math.floor(index / 12), targetMonth = index % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}
async function markRecurringPaid(request: Request, session: FinanceSession, db: D1Database, itemId: string): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  if (!onlyKeys(parsed.body, ["paidOn"]) || (parsed.body.paidOn !== undefined && !validDate(parsed.body.paidOn))) return fail(400, "Enter a valid payment date");
  const row = await db.prepare("SELECT frequency,next_due_on FROM crm_recurring_items WHERE tenant_id=? AND id=? AND active=1").bind(TENANT, itemId).first<{ frequency: string; next_due_on: string }>();
  if (!row) return fail(404, "Active recurring item not found");
  const paidOn = typeof parsed.body.paidOn === "string" ? parsed.body.paidOn : new Date().toISOString().slice(0, 10), due = validDate(row.next_due_on) ? row.next_due_on : paidOn;
  const frequencyMonths = row.frequency === "annual" ? 12 : 1;
  const nextDue = due <= paidOn ? addMonthsIso(due, frequencyMonths) : due;
  const now = new Date().toISOString();
  const statement = db.prepare("UPDATE crm_recurring_items SET last_paid_on=?,next_due_on=?,updated_at=? WHERE tenant_id=? AND id=? AND active=1")
    .bind(paidOn, nextDue, now, TENANT, itemId);
  const audit = db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    SELECT ?,?,?,'recurring_item.marked_paid','recurring_item',?,?,? WHERE EXISTS (SELECT 1 FROM crm_recurring_items WHERE tenant_id=? AND id=? AND active=1)`)
    .bind(TENANT, crypto.randomUUID(), session.user.id, itemId, now, JSON.stringify({ next_due_on: nextDue }), TENANT, itemId);
  const results = await db.batch([statement, audit]);
  if (results[0]?.meta?.changes !== 1) return fail(404, "Active recurring item not found");
  if (results[1]?.meta?.changes !== 1) return fail(500, "Recurring item update could not be audited");
  return ok({ ok: true, paidOn, nextDueOn: nextDue, processedPayment: false });
}
async function saveProject(request: Request, session: FinanceSession, db: D1Database, env: FinanceEnv): Promise<Response> {
  const parsed = await jsonBody(request); if ("response" in parsed) return parsed.response;
  const b = parsed.body;
  const textFields = ["domain", "hostingNotes", "projectNotes", "nextMilestone"] as const;
  if (!onlyKeys(b, ["contactId", "status", ...textFields, "startedOn", "goLiveOn", "nextMilestoneOn"]) || typeof b.contactId !== "string" || b.contactId.length > 128
      || typeof b.status !== "string" || !["waiting_content", "in_design", "in_build", "review", "live", "paused"].includes(b.status)
      || textFields.some((key, i) => typeof b[key] !== "string" || (b[key] as string).length > [255, 4000, 4000, 500][i])
      || !validDate(b.startedOn ?? "", true) || !validDate(b.goLiveOn ?? "", true) || !validDate(b.nextMilestoneOn ?? "", true)) return fail(400, "Invalid project details");
  if (!await contactExists(db, b.contactId)) return fail(404, "Contact not found");
  const existing = await db.prepare("SELECT id FROM crm_projects WHERE tenant_id=? AND contact_id=?").bind(TENANT, b.contactId).first<{ id: string }>();
  const id = existing?.id || crypto.randomUUID(), now = new Date().toISOString();
  const context = vaultContext(TENANT, "project", id);
  const encrypted = await encryptVaultPayload(env, context, {
    domain: b.domain, hostingNotes: b.hostingNotes, projectNotes: b.projectNotes, nextMilestone: b.nextMilestone,
  });
  const statement = db.prepare(`INSERT INTO crm_projects (tenant_id,id,contact_id,status,domain,hosting_notes,project_notes,started_on,go_live_on,next_milestone,next_milestone_on,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,contact_id) DO UPDATE SET status=excluded.status,domain=excluded.domain,hosting_notes=excluded.hosting_notes,project_notes=excluded.project_notes,started_on=excluded.started_on,go_live_on=excluded.go_live_on,next_milestone=excluded.next_milestone,next_milestone_on=excluded.next_milestone_on,updated_at=excluded.updated_at`)
    .bind(TENANT, id, b.contactId, b.status, "", "", "", b.startedOn || "", b.goLiveOn || "", "", b.nextMilestoneOn || "", now);
  if (!await audited(db, session.user.id, "project.saved", "contact_project", b.contactId, now, { status: b.status }, statement, [vaultUpsertStatement(db, context, encrypted, now)])) return fail(500, "Project could not be saved");
  return ok({ ok: true, contactId: b.contactId });
}

export async function financeApi(request: Request, path: string, method: string, session: FinanceSession, env: FinanceEnv & { CRM_DB: D1Database }): Promise<Response | null> {
  const db = env.CRM_DB;
  const financePath = path === "/api/admin/finance" || path.startsWith("/api/admin/quotes") || path === "/api/admin/invoices" || path === "/api/admin/payments" || path.startsWith("/api/admin/payments/") || path === "/api/admin/recurring" || path.startsWith("/api/admin/recurring/") || path === "/api/admin/projects";
  if (!financePath) return null;
  if (!ownerOnly(session)) return fail(403, "Owner access required");
  if (path === "/api/admin/finance" && method === "GET") return listFinance(db, env);
  if (path === "/api/admin/quotes" && method === "POST") return createQuote(request, session, db, env);
  const quoteMatch = path.match(/^\/api\/admin\/quotes\/([A-Za-z0-9_-]{1,128})$/u);
  if (quoteMatch && method === "PATCH") return setQuoteStatus(request, session, db, quoteMatch[1]);
  if (path === "/api/admin/invoices" && method === "POST") return createInvoice(request, session, db, env);
  if (path === "/api/admin/payments" && method === "POST") return recordPayment(request, session, db, env);
  const clearMatch = path.match(/^\/api\/admin\/payments\/([A-Za-z0-9_-]{1,128})\/clear$/u);
  if (clearMatch && method === "POST") return clearPaymentApi(request, session, db, clearMatch[1]);
  if (path === "/api/admin/recurring" && method === "POST") return saveRecurring(request, session, db, env);
  const paidMatch = path.match(/^\/api\/admin\/recurring\/([A-Za-z0-9_-]{1,128})\/paid$/u);
  if (paidMatch && method === "POST") return markRecurringPaid(request, session, db, paidMatch[1]);
  if (path === "/api/admin/projects" && method === "PUT") return saveProject(request, session, db, env);
  return fail(404, "Not found");
}
