import { encryptPii, encryptedPiiKeyId, lookupCandidates, type PiiCryptoEnv } from "../shared/pii-vault.mts";
import type { CloudflareWorkerEnv, D1DatabaseBinding, D1StatementBinding } from "./types.ts";
import type { PaidCustomerSyncInput } from "./paystack.ts";
import { commissionForProduct } from "./commission-map.ts";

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
function vaultStatement(db: D1DatabaseBinding, entityType: "contact" | "payment" | "recurring_item", entityId: string, ciphertext: string, keyId: string, now: string): D1StatementBinding {
  return db.prepare(`INSERT INTO crm_pii_vault (tenant_id,entity_type,entity_id,ciphertext,key_id,payload_version,created_at,updated_at)
    VALUES(?,?,?,?,?,1,?,?) ON CONFLICT(tenant_id,entity_type,entity_id) DO UPDATE SET ciphertext=excluded.ciphertext,key_id=excluded.key_id,updated_at=excluded.updated_at`)
    .bind(TENANT, entityType, entityId, ciphertext, keyId, now, now);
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
function recurringItemType(productId: string): "hosting" | "retainer" | "domain_renewal" | "other" {
  if (productId === "addon-extra-domain-annual") return "domain_renewal";
  if (productId.startsWith("addon-")) return "other";
  return productId.startsWith("retainer-") ? "retainer" : "hosting";
}

export async function syncPaidCustomerToCrm(env: CloudflareWorkerEnv, input: PaidCustomerInput): Promise<{ contactId: string; duplicate: boolean }> {
  const db = env.CRM_DB;
  if (!db) throw new Error("CRM database is unavailable");
  const emailCandidates = await lookupCandidates(env, TENANT, "email", input.email);
  const phoneCandidates = input.whatsapp ? await lookupCandidates(env, TENANT, "phone", input.whatsapp) : [];
  const matches = [...emailCandidates.map((candidate) => ["email", candidate] as const), ...phoneCandidates.map((candidate) => ["phone", candidate] as const)];
  let contactId = "";
  for (const [kind, candidate] of matches) {
    const row = await db.prepare(`SELECT entity_id FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='contact' AND identity_type=? AND key_id=? AND lookup_hmac=? LIMIT 1`)
      .bind(TENANT, kind, candidate.keyId, candidate.digest).first<{ entity_id: string }>();
    if (row?.entity_id) { contactId = row.entity_id; break; }
  }

  const now = new Date().toISOString();
  const customerName = input.name || input.email;
  const name = contactName(customerName);
  const activeEmail = emailCandidates.find((candidate) => candidate.keyId === env.CRM_PII_ACTIVE_LOOKUP_KEY_ID);
  if (!activeEmail) throw new Error("CRM lookup active key is unavailable");
  const paymentNotes = JSON.stringify({ product_id: input.productId, product: input.product.label, currency: input.currency, purchase_type: input.product.purchaseType, plan_code: input.planCode || "" });
  const paymentId = `paystack-${input.reference}`;
  const statements: D1StatementBinding[] = [];
  const stage = input.productId.startsWith("website-") ? "accepted" : "live";
  let created = false;
  // A repeat charge on a subscription this customer already has.
  const isRenewal = Boolean(contactId && input.product.kind === "recurring" && input.planCode
    && await db.prepare("SELECT 1 AS found FROM crm_recurring_items WHERE tenant_id=? AND id=?")
      .bind(TENANT, `paystack-recurring-${input.planCode}-${contactId}`).first<{ found: number }>());

  if (!contactId) {
    contactId = `paystack-contact-${activeEmail.digest}`;
    created = true;
    const pii: CrmContactPii = {
      businessName: customerName,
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
    const phoneToken = input.whatsapp ? activeToken(env, phoneCandidates) : "";
    statements.push(db.prepare(`INSERT OR IGNORE INTO crm_contacts (tenant_id,id,business_name,email,phone,lead_status,pipeline_stage,source,next_follow_up_date,consent_text_version,consent_recorded_at,created_at,updated_at)
      VALUES(?,?,?,?,?,'active_client',?,'website_inbound','',?,?,?,?)`).bind(TENANT, contactId, "", emailToken, phoneToken, stage, input.consentTextVersion || "checkout-v1", input.consentRecordedAt || now, now, now));
    statements.push(vaultStatement(db, "contact", contactId, ciphertext, encryptedPiiKeyId(ciphertext), now));
    statements.push(...lookupStatements(db, contactId, "email", emailCandidates, now));
    statements.push(...lookupStatements(db, contactId, "phone", phoneCandidates, now));
  } else if (!isRenewal) {
    // Never change the lead source: it decides who earns commission. Only move the stage forward.
    statements.push(db.prepare(`UPDATE crm_contacts SET lead_status='active_client',pipeline_stage=CASE WHEN pipeline_stage='live' THEN 'live' ELSE ? END,consent_text_version=?,consent_recorded_at=?,updated_at=? WHERE tenant_id=? AND id=?`).bind(stage, input.consentTextVersion || "checkout-v1", input.consentRecordedAt || now, now, TENANT, contactId));
  }

  // Commission: only when this customer already belongs to a rep's lead. Brand new website customers have no rep, so no commission is created.
  let commission = commissionForProduct(input.productId);
  // The first-month rate is paid once; later months pay the trail. Annual renewals are left for the owner to decide.
  if (commission && isRenewal && commission.item === "monthly_hosting_first") commission = { ...commission, item: "monthly_hosting_trail" };
  if (isRenewal && commission?.item === "annual_hosting") commission = null;
  let rep = { assigned: "", tier: "unknown", source: "" };
  if (commission && !created) {
    const owner = await db.prepare("SELECT assigned_user_id,lead_source_tier,source FROM crm_contacts WHERE tenant_id=? AND id=?")
      .bind(TENANT, contactId).first<{ assigned_user_id: string; lead_source_tier: string; source: string }>();
    if (owner?.assigned_user_id) rep = { assigned: owner.assigned_user_id, tier: owner.lead_source_tier || "unknown", source: owner.source || "" };
  }
  const commissionItem = commission && rep.assigned ? commission.item : "";
  statements.push(db.prepare(`INSERT OR IGNORE INTO crm_payments (tenant_id,id,contact_id,invoice_id,amount_cents,paid_on,method,reference,notes,created_at,
      commission_item_type,commission_user_id,commission_source_tier,commission_source_type,commission_bundle_build_list_cents,commission_bundle_annual_hosting_list_cents)
    VALUES(?,?,?,NULL,?,?,?,'','',?,?,?,?,?,?,?)`).bind(TENANT, paymentId, contactId, input.amountSubunit, input.paidAt, "paystack", now,
      commissionItem, commissionItem ? rep.assigned : "", commissionItem ? rep.tier : "unknown", commissionItem ? rep.source : "",
      commissionItem ? commission!.bundleBuildListCents : 0, commissionItem ? commission!.bundleAnnualHostingListCents : 0));
  // The Billing tab reads these from the encrypted vault and fails if the record is missing.
  const paymentCipher = await encryptPii(env, { tenantId: TENANT, entityType: "payment", entityId: paymentId }, JSON.stringify({ reference: input.reference, notes: paymentNotes }));
  statements.push(vaultStatement(db, "payment", paymentId, paymentCipher, encryptedPiiKeyId(paymentCipher), now));

  if (input.product.kind === "recurring" && input.planCode) {
    const recurringId = `paystack-recurring-${input.planCode}-${contactId}`;
    statements.push(db.prepare(`INSERT INTO crm_recurring_items (tenant_id,id,contact_id,item_type,description,amount_cents,frequency,next_due_on,last_paid_on,active,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,1,?,?) ON CONFLICT(tenant_id,id) DO UPDATE SET description=excluded.description,amount_cents=excluded.amount_cents,frequency=excluded.frequency,next_due_on=excluded.next_due_on,last_paid_on=excluded.last_paid_on,active=1,updated_at=excluded.updated_at`).bind(TENANT, recurringId, contactId, recurringItemType(input.productId), input.product.label, input.amountSubunit, input.product.frequency || "monthly", nextDueDate(input.paidAt, input.product.frequency || "monthly"), input.paidAt, now, now));
    const recurringCipher = await encryptPii(env, { tenantId: TENANT, entityType: "recurring_item", entityId: recurringId }, JSON.stringify({ description: input.product.label }));
    statements.push(vaultStatement(db, "recurring_item", recurringId, recurringCipher, encryptedPiiKeyId(recurringCipher), now));
  }
  statements.push(db.prepare(`INSERT OR IGNORE INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    VALUES(?,?,?,'payment.received','contact',?,?,?)`).bind(TENANT, `paystack-payment-${input.reference}`, "system:paystack", contactId, now, paymentNotes));
  await db.batch(statements);
  return { contactId, duplicate: !created };
}
