import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptPii } from "../shared/pii-vault.mts";
import { encryptedUser } from "./crm-pii-test-helpers.mjs";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class EnquiryD1 {
  sessionRow;
  calls = [];
  users = [{ id: "rep-a", active: 1, role: "consultant" }, { id: "rep-inactive", active: 0, role: "consultant" }, { id: "owner-a", active: 1, role: "owner" }];
  enquiry = { id: "synthetic-enquiry", linked_contact_id: "synthetic-contact", assigned_user_id: "" };
  enquiryRows = [];
  contacts = [];
  activities = [];
  vault = new Map();
  lookupRows = [];
  contact = { id: "synthetic-contact", assigned_user_id: "", lead_source_tier: "unknown" };
  history = [];
  audits = [];
  prepare(sql) {
    const db = this; let values = [];
    return {
      bind(...args) {
        values = args;
        assert.equal((sql.match(/\?/gu) || []).length, args.length, `SQL bind count mismatch: ${sql}`);
        return this;
      },
      async first() {
        db.calls.push({ sql, values: [...values], kind: "first" });
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) {
          if (!db.sessionRow || db.sessionRow.active !== 1 || db.sessionRow.expires_at <= values[2]) return null;
          return db.sessionRow;
        }
        if (sql.includes("FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=1")) return db.users.find(x => x.id === values[1] && x.active === 1 && x.role === "consultant") || null;
        if (sql.includes("FROM crm_website_enquiries WHERE tenant_id=? AND id=?")) return db.enquiry?.id === values[1] ? { ...db.enquiry } : null;
        if (sql.includes("FROM crm_website_enquiries e LEFT JOIN crm_pii_vault")) return db.enquiry?.id === values[1] ? { ...db.enquiry } : null;
        if (sql.includes("FROM crm_pii_lookup_hashes")) return db.lookupRows.find(row => row.identity_type === values[1] && row.key_id === values[2] && row.lookup_hmac === values[3]) || null;
        if (sql.includes("FROM crm_contacts WHERE tenant_id=? AND id=?")) return db.contact?.id === values[1] ? { id: db.contact.id } : null;
        return null;
      },
      async all() {
        db.calls.push({ sql, values: [...values], kind: "all" });
        if (sql.includes("FROM crm_website_enquiries e") && sql.includes("crm_pii_vault")) return { results: db.enquiryRows };
        return { results: [] };
      },
      async run() {
        db.calls.push({ sql, values: [...values], kind: "run" });
        if (sql.startsWith("INSERT INTO crm_contacts")) {
          const [tenant, id] = values;
          db.contacts.push({ tenant, id, business_name: "", email: "", phone: "", source: "website_inbound" });
        } else if (sql.includes("INSERT INTO crm_pii_vault")) {
          const entityType = sql.includes(",'contact',") ? "contact" : "activity";
          const [tenant, entityId, ciphertext] = values;
          db.vault.set(`${tenant}:${entityType}:${entityId}`, ciphertext);
        } else if (sql.includes("INSERT INTO crm_pii_lookup_hashes")) {
          const [tenant, entityId, identity_type, key_id, lookup_hmac] = values;
          const entityType = "contact";
          db.lookupRows.push({ tenant, entityType, entityId, identity_type, key_id, lookup_hmac });
        } else if (sql.startsWith("INSERT INTO crm_activities")) {
          db.activities.push(values);
        } else if (sql.startsWith("UPDATE crm_website_enquiries SET linked_contact_id")) {
          if (!db.enquiry || db.enquiry.id !== values[2] || db.enquiry.linked_contact_id) return { success: true, meta: { changes: 0 } };
          db.enquiry.linked_contact_id = values[0];
        } else if (sql.startsWith("UPDATE crm_website_enquiries SET")) {
          if (!db.enquiry || db.enquiry.id !== values[2]) return { success: true, meta: { changes: 0 } };
          db.enquiry.assigned_user_id = values[0];
        } else if (sql.startsWith("UPDATE crm_contacts SET")) {
          if (!db.contact || db.contact.id !== values[5]) return { success: true, meta: { changes: 0 } };
          Object.assign(db.contact, { assigned_user_id: values[0], lead_source_tier: values[1], lead_source_set_at: values[2], updated_at: values[3] });
        } else if (sql.includes("INSERT INTO crm_lead_assignment_history")) db.history.push(values);
        else if (sql.includes("INSERT INTO crm_audit_events")) db.audits.push(values);
        return { success: true, meta: { changes: 1 } };
      },
    };
  }
  async batch(statements) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
}
const piiEnv = {
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ testenc: Buffer.alloc(32, 51).toString("base64url") }),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "testenc",
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify({ testlookup: Buffer.alloc(32, 52).toString("base64url") }),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: "testlookup",
};
async function seed(role = "owner") {
  const db = new EnquiryD1();
  const sessionToken = "synthetic-enquiry-session-token";
  const csrfToken = "synthetic-enquiry-csrf-token-123456";
  db.sessionRow = { token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: `${role}-a`, email: `${role}@example.test`, full_name: `Synthetic ${role}`, role, active: 1, commission_agreement_id: "", ciphertext: await encryptedUser(`${role}-a`, `${role}@example.test`, `Synthetic ${role}`), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  return { db, sessionToken, csrfToken };
}
function post(path, { sessionToken, csrfToken, body, method = "POST" }) {
  return new Request(`https://crm.example.test${path}`, { method, headers: { Origin: "https://crm.example.test", "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`, "X-CSRF-Token": csrfToken }, body: JSON.stringify(body) });
}
const env = (db, withPiiKeys = true) => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...(withPiiKeys ? piiEnv : {}) });

test("authenticated CRM enquiry listing decrypts only the vault payload and omits ciphertext", async () => {
  const { db, sessionToken } = await seed();
  const id = "synthetic-enquiry-display";
  const payload = { businessName: "Synthetic Business", contactName: "Sample Person", email: "sample@example.test", phone: "021 555 0199", message: "Synthetic display test", serviceInterest: "Website", websiteUrl: "https://example.test/" };
  const ciphertext = await encryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "website_enquiry", entityId: id }, JSON.stringify(payload));
  db.enquiryRows = [{ id, external_id: "hmac:v1:testlookup:synthetic", form_type: "contact", source: "website_inbound", received_at: "2026-11-16T12:00:00.000Z", consent_given: 1, status: "new", assigned_user_id: "", linked_contact_id: "", lead_source_tier: "unknown", ciphertext }];
  const response = await worker.fetch(new Request("https://crm.example.test/api/enquiries", { headers: { Cookie: `__Host-sud-crm=${sessionToken}` } }), env(db));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.enquiries.length, 1);
  assert.equal(body.enquiries[0].email, payload.email);
  assert.equal(body.enquiries[0].business_name, payload.businessName);
  assert.equal(body.enquiries[0].message, payload.message);
  assert.equal(Object.hasOwn(body.enquiries[0], "ciphertext"), false);
  assert.equal(JSON.stringify(body).includes(ciphertext), false);
  const query = db.calls.find((call) => call.kind === "all" && call.sql.includes("crm_pii_vault"));
  assert.ok(query);
  assert.match(query.sql, /JOIN crm_pii_vault/u);
  assert.doesNotMatch(query.sql, /e\.email|e\.contact_name|e\.message/u);
});

test("owner converts an encrypted enquiry into a contact without plaintext identity fields", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const id = "synthetic-convert-enquiry";
  const payload = { businessName: "Synthetic Business", contactName: "Sample Person", email: "sample@example.test", phone: "021 555 0199", message: "Please call about a synthetic website project", serviceInterest: "Website", websiteUrl: "https://example.test/" };
  db.enquiry.id = id;
  db.enquiry.linked_contact_id = "";
  db.enquiry.ciphertext = await encryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "website_enquiry", entityId: id }, JSON.stringify(payload));
  const response = await worker.fetch(post(`/api/admin/enquiries/${id}/convert`, { sessionToken, csrfToken, body: {} }), env(db));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(db.enquiry.linked_contact_id, result.contactId);
  assert.equal(db.contacts.length, 1);
  assert.equal(db.contacts[0].business_name, "");
  assert.equal(db.contacts[0].email, "");
  assert.equal(db.contacts[0].phone, "");
  assert.ok(db.vault.has(`straight-up-digital:contact:${result.contactId}`));
  assert.ok(db.vault.has(`straight-up-digital:activity:${db.activities.length ? db.activities[0][1] : ""}`));
  assert.equal(db.lookupRows.filter(row => row.entityType === "contact").length, 2);
  const again = await worker.fetch(post(`/api/admin/enquiries/${id}/convert`, { sessionToken, csrfToken, body: {} }), env(db));
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ok: true, contactId: result.contactId, idempotent: true });
  assert.equal(db.contacts.length, 1);
});

test("CRM enquiry display fails closed when decryption keys are missing or ciphertext is corrupt", async () => {
  const { db, sessionToken } = await seed();
  const id = "synthetic-enquiry-fail-closed";
  const ciphertext = await encryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "website_enquiry", entityId: id }, JSON.stringify({ businessName: "No plaintext", contactName: "Synthetic", email: "private@example.test", phone: "", message: "Test", serviceInterest: "Website", websiteUrl: "" }));
  db.enquiryRows = [{ id, ciphertext, external_id: "synthetic", form_type: "contact", source: "website_inbound", received_at: "2026-11-16T12:00:00.000Z", consent_given: 1, status: "new", assigned_user_id: "", linked_contact_id: "", lead_source_tier: "unknown" }];
  const noKey = await worker.fetch(new Request("https://crm.example.test/api/enquiries", { headers: { Cookie: `__Host-sud-crm=${sessionToken}` } }), env(db, false));
  assert.equal(noKey.status, 500);
  assert.doesNotMatch(await noKey.text(), /private@example\.test|No plaintext/u);
  db.enquiryRows[0].ciphertext = `${ciphertext.slice(0, -10)}${ciphertext.at(-10) === "A" ? "B" : "A"}${ciphertext.slice(-9)}`; // always changes one authenticated character, so the test is deterministic
  const corrupt = await worker.fetch(new Request("https://crm.example.test/api/enquiries", { headers: { Cookie: `__Host-sud-crm=${sessionToken}` } }), env(db));
  assert.equal(corrupt.status, 500);
  assert.doesNotMatch(await corrupt.text(), /private@example\.test|No plaintext/u);
});

test("owner assigns a website enquiry to an active consultant and synchronizes its contact and explicit tier", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "rep-a", leadSourceTier: "tier3", reason: "owner_review" } }), env(db));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.assignedUserId, "rep-a");
  assert.equal(result.leadSourceTier, "tier3");
  assert.equal(db.enquiry.assigned_user_id, "rep-a");
  assert.equal(db.contact.assigned_user_id, "rep-a");
  assert.equal(db.contact.lead_source_tier, "tier3");
  assert.equal(db.history.length, 1);
  assert.equal(db.audits.length, 1);
});

test("representatives cannot assign website enquiries", async () => {
  const { db, sessionToken, csrfToken } = await seed("consultant");
  const response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "rep-a", leadSourceTier: "tier3" } }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.enquiry.assigned_user_id, "");
  assert.equal(db.history.length, 0);
});

test("assignment rejects inactive or non-consultant users and does not infer a tier", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  let response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "rep-inactive", leadSourceTier: "tier3" } }), env(db));
  assert.equal(response.status, 400);
  response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "owner-a", leadSourceTier: "tier3" } }), env(db));
  assert.equal(response.status, 400);
  response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "rep-a", leadSourceTier: "invented" } }), env(db));
  assert.equal(response.status, 400);
  assert.equal(db.history.length, 0);
});

test("enquiry assignment rejects missing linked contacts before changing the enquiry", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  db.contact = null;
  const response = await worker.fetch(post("/api/admin/enquiries/synthetic-enquiry/assign", { sessionToken, csrfToken, body: { userId: "rep-a", leadSourceTier: "tier3" } }), env(db));
  assert.equal(response.status, 409);
  assert.equal(db.enquiry.assigned_user_id, "");
  assert.equal(db.history.length, 0);
});
