import { encryptPii, encryptedPiiKeyId, lookupCandidates, type PiiCryptoEnv } from "../shared/pii-vault.mts";
import type { CloudflareWorkerEnv, D1DatabaseBinding, D1StatementBinding } from "./types.ts";
import type { PaidCustomerSyncInput } from "./paystack.ts";

const TENANT = "straight-up-digital";

type CustomerInput = {
  name: string;
  whatsapp: string;
  email: string;
};

type PaidCustomerInput = PaidCustomerSyncInput;

type CrmContactPii = {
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
};

function vaultContext(entityId: string) {
  return { tenantId: TENANT, entityType: "contact", entityId } as const;
}
function lookupToken(candidate: { keyId: string; digest: string }): string {
  return `hmac:v1:${candidate.keyId}:${candidate.digest}`;
}
function activeToken(env: PiiCryptoEnv, candidates: Array<{ keyId: string; digest: string }>): string {
  const active = candidates.find((candidate) => candidate.keyId === env.CRM_PII_ACTIVE_LOOKUP_KEY_ID);
  if (!active) throw new Error("CRM lookup active key is unavailable");
  return lookupToken(active);
}
function vaultStatement(db: D1DatabaseBinding, contactId: string, ciphertext: string, keyId: string, now: string): D1StatementBinding {
  return db.prepare(`INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
    VALUES(?,?,?,?,?,1,?,?) ON CONFLICT(tenant_id,entity_type,entity_id) DO UPDATE SET ciphertext=excluded.ciphertext,key_id=excluded.key_id,updated_at=excluded.updated_at`)
    .bind(TENANT, "contact", contactId, ciphertext, keyId, now, now);
}
function lookupStatements(db: D1DatabaseBinding, contactId: string, kind: "email" | "phone", candidates: Array<{ keyId: string; digest: string }>, now: string): D1StatementBinding[] {
  return candidates.map((candidate) => db.prepare(`INSERT INTO crm_pii_lookup_hashes (tenant_id,entity_type,entity_id,identity_type,key_id,lookup_hmac,created_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id,entity_type,entity_id,identity_type,key_id) DO UPDATE SET lookup_hmac=excluded.lookup_hmac`)
    .bind(TENANT, "contact", contactId, kind, candidate.keyId, candidate.digest, now));
}
function contactName(name: string): { firstName: string; surname: string } {
  const parts = name.trim().split(/\s+/u);
  return { firstName: parts[0] || name, surname: parts.slice(1).join(" ") };
}
function nextDueDate(paidAt: string, frequency: "monthly" | "annual"): string {
  const date = new Date(paidAt);
  date.setUTCMonth(date.getUTCMonth() + (frequency === "annual" ? 12 : 1));
  return date.toISOString().slice(0, 10);
}
function recurringItemType(productId: string): "hosting" | "retainer" | "domain_renewal" {
  if (productId === "addon-extra-domain-annual") return "domain_renewal";
  return productId.startsWith("retainer-") ? "retainer" : "hosting";
}

export async function syncPaidCustomerToCrm(env: CloudflareWorkerEnv, input: PaidCustomerInput): Promise<{ contactId: string; duplicate: boolean }> {
  const db = env.CRM_DB;
  if (!db) throw new Error("CRM database is unavailable");
  const emailCandidates = await lookupCandidates(env, TENANT, "email", input.email);
  const phoneCandidates = await lookupCandidates(env, TENANT, "phone", input.whatsapp);
  const matches = [...emailCandidates.map((candidate) => ["email", candidate] as const), ...phoneCandidates.map((candidate) => ["phone", candidate] as const)];
  let contactId = "";
  for (const [kind, candidate] of matches) {
    const row = await db.prepare(`SELECT entity_id FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='contact' AND identity_type=? AND key_id=? AND lookup_hmac=? LIMIT 1`)
      .bind(TENANT, kind, candidate.keyId, candidate.digest).first<{ entity_id: string }>();
    if (row?.entity_id) { contactId = row.entity_id; break; }
  }

  const now = new Date().toISOString();
  const name = contactName(input.name);
  const activeEmail = emailCandidates.find((candidate) => candidate.keyId === env.CRM_PII_ACTIVE_LOOKUP_KEY_ID);
  if (!activeEmail) throw new Error("CRM lookup active key is unavailable");
  const paymentNotes = JSON.stringify({ product_id: input.productId, product: input.product.label, currency: input.currency, purchase_type: input.product.purchaseType, plan_code: input.planCode || "" });
  const paymentId = `paystack-${input.reference}`;
  const statements: D1StatementBinding[] = [];
  let created = false;

  if (!contactId) {
    contactId = `paystack-contact-${activeEmail.digest}`;
    created = true;
    const pii: CrmContactPii = {
      businessName: input.name,
      firstName: name.firstName,
      surname: name.surname,
      email: input.email,
      phone: input.whatsapp,
      location: "",
      town: "",
      websiteUrl: "",
      sector: "",
      notes: `Paid online via Paystack: ${input.product.label}`,
    };
    const ciphertext = await encryptPii(env, vaultContext(contactId), JSON.stringify(pii));
    const emailToken = activeToken(env, emailCandidates);
    const phoneToken = activeToken(env, phoneCandidates);
    statements.push(db.prepare(`INSERT OR IGNORE INTO crm_contacts (tenant_id,id,business_name,email,phone,lead_status,pipeline_stage,source,next_follow_up_date,consent_text_version,consent_recorded_at,created_at,updated_at)
      VALUES(?,?,?,?,?,'active_client','live','website_inbound','',?,?,?,?)`).bind(TENANT, contactId, "", emailToken, phoneToken, input.consentTextVersion || "checkout-v1", input.consentRecordedAt || now, now, now));
    statements.push(vaultStatement(db, contactId, ciphertext, encryptedPiiKeyId(ciphertext), now));
    statements.push(...lookupStatements(db, contactId, "email", emailCandidates, now));
    statements.push(...lookupStatements(db, contactId, "phone", phoneCandidates, now));
  } else {
    statements.push(db.prepare(`UPDATE crm_contacts SET lead_status='active_client',consent_text_version=?,consent_recorded_at=?,updated_at=? WHERE tenant_id=? AND id=?`).bind(input.consentTextVersion || "checkout-v1", input.consentRecordedAt || now, now, TENANT, contactId));
  }

  statements.push(db.prepare(`INSERT OR IGNORE INTO crm_payments (tenant_id,id,contact_id,invoice_id,amount_cents,paid_on,method,reference,notes,created_at)
    VALUES(?,?,?,NULL,?,?,?,?,?,?)`).bind(TENANT, paymentId, contactId, Math.round(input.amountSubunit / 1), input.paidAt, "paystack", input.reference, paymentNotes, now));

  if (input.product.kind === "recurring" && input.planCode) {
    const recurringId = `paystack-recurring-${input.planCode}-${contactId}`;
    statements.push(db.prepare(`INSERT INTO crm_recurring_items (tenant_id,id,contact_id,item_type,description,amount_cents,frequency,next_due_on,last_paid_on,active,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,1,?,?) ON CONFLICT(tenant_id,id) DO UPDATE SET description=excluded.description,amount_cents=excluded.amount_cents,frequency=excluded.frequency,next_due_on=excluded.next_due_on,last_paid_on=excluded.last_paid_on,active=1,updated_at=excluded.updated_at`).bind(TENANT, recurringId, contactId, recurringItemType(input.productId), input.product.label, input.amountSubunit, input.product.frequency || "monthly", nextDueDate(input.paidAt, input.product.frequency || "monthly"), input.paidAt, now, now));
  }
  statements.push(db.prepare(`INSERT OR IGNORE INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    VALUES(?,?,?,'payment.received','contact',?,?,?)`).bind(TENANT, `paystack-payment-${input.reference}`, "system:paystack", contactId, now, paymentNotes));
  await db.batch(statements);
  return { contactId, duplicate: !created };
}
