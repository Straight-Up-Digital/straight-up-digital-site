import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../crm-worker/src/index.ts";
import { encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";

const terms = {
  once_off_bps: 3500, annual_hosting_bps: 3000, monthly_hosting_first_bps: 2000,
  monthly_hosting_trail_bps: 2000, retainer_trail_bps: 2000,
  audit_conversion_bonus_cents: 20000, audit_conversion_days: 30,
  tier3_multiplier_bps: 5000, clawback_days: 60, payout_day: 7,
};
const sha = async value => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
  .map(byte => byte.toString(16).padStart(2, "0")).join("");
const agreementUi = readFileSync(new URL("../crm-worker/public/owner-agreements.js", import.meta.url), "utf8");

test("owner agreement form proposes draft rates without bypassing signed-agreement verification", () => {
  for (const [term, value] of Object.entries(terms)) {
    if (term === "monthly_hosting_first_bps") continue; // set from the monthly hosting rate on save
    assert.match(agreementUi, new RegExp(`${term}: ${value}`, "u"));
  }
  assert.match(agreementUi, /prefilled values are a proposed schedule matching the supplied draft, not an active agreement/u);
  assert.match(agreementUi, /confirmSigned: form\.elements\.confirmSigned\.checked/u);
});

class AgreementD1 {
  agreements = [];
  audits = [];
  consultant = { tenant_id: "straight-up-digital", id: "synthetic-rep", role: "consultant", active: 1, commission_agreement_id: "" };
  sessionRow;
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) {
        values = args;
        assert.equal((sql.match(/\?/gu) || []).length, values.length, `SQL bind count mismatch: ${sql}`);
        return this;
      },
      async first() {
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) return db.sessionRow;
        if (sql.includes("FROM crm_users") && sql.includes("role='consultant'")) {
          return db.consultant.id === values[1] && db.consultant.active === 1 ? { id: db.consultant.id } : null;
        }
        if (sql.includes("FROM crm_commission_agreements") && sql.includes("id=?")) {
          const row = db.agreements.find(item => item.tenant_id === values[0] && item.id === values[1] && item.active === 1);
          return row ? { user_id: row.user_id, effective_from: row.effective_from, effective_to: row.effective_to } : null;
        }
        if (sql.includes("FROM crm_commission_agreements") && sql.includes("active=1")) {
          const [tenant, userId, endDate, startDate] = values;
          return db.agreements.find(row => row.tenant_id === tenant && row.user_id === userId && row.active === 1
            && row.effective_from <= endDate && (!row.effective_to || row.effective_to >= startDate)) || null;
        }
        return null;
      },
      async all() {
        if (sql.includes("FROM crm_commission_agreements")) return { results: db.agreements.map(row => ({ ...row })) };
        return { results: [] };
      },
      async run() {
        if (sql.includes("INSERT INTO crm_commission_agreements")) {
          const row = {
            tenant_id: values[0], id: values[1], user_id: values[2], agreement_reference: values[3], agreement_version: values[4],
            effective_from: values[5], effective_to: values[6], verified_at: values[7], verified_by_user_id: values[8],
            terms_json: values[9], active: 1, created_at: values[10],
          };
          if (db.agreements.some(old => old.user_id === row.user_id && old.agreement_version === row.agreement_version)) {
            throw new Error("UNIQUE constraint failed");
          }
          const endForOverlap = values[15], startForOverlap = values[16];
          if (db.agreements.some(old => old.user_id === row.user_id && old.active === 1
              && old.effective_from <= endForOverlap && (!old.effective_to || old.effective_to >= startForOverlap))) {
            return { success: true, meta: { changes: 0 } };
          }
          db.agreements.push(row);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE crm_users SET commission_agreement_id")) {
          const [agreementId, , tenant, userId] = values;
          if (db.consultant.tenant_id !== tenant || db.consultant.id !== userId || db.consultant.active !== 1) return { success: true, meta: { changes: 0 } };
          db.consultant.commission_agreement_id = agreementId;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE crm_commission_agreements SET effective_to")) {
          const [effectiveTo, tenant, id] = values;
          const row = db.agreements.find(item => item.tenant_id === tenant && item.id === id && item.active === 1);
          if (!row || (row.effective_to && row.effective_to < effectiveTo)) return { success: true, meta: { changes: 0 } };
          row.effective_to = effectiveTo;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_audit_events")) {
          db.audits.push(values);
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
  }
  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }
}

async function setup(role = "owner") {
  const db = new AgreementD1();
  const token = "synthetic-owner-session-token";
  const csrf = "synthetic-owner-csrf-token-1234567890";
  const userId = role === "owner" ? "synthetic-owner" : "synthetic-rep";
  const hex = async value => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  db.sessionRow = {
    token_hash: await hex(token), csrf_hash: await hex(csrf), user_id: userId, role, active: 1,
    email: `${role}@example.test`, full_name: `Synthetic ${role}`, commission_agreement_id: "",
    ciphertext: await encryptedUser(userId, `${role}@example.test`, `Synthetic ${role}`),
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  const request = (path, body, method = "POST") => new Request(`https://crm.example.test${path}`, {
    method,
    headers: {
      Origin: "https://crm.example.test", "Content-Type": "application/json",
      Cookie: `__Host-sud-crm=${token}; sud-csrf=${csrf}`, "X-CSRF-Token": csrf,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const env = { CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv };
  return { db, request, env };
}

const agreementBody = async (version = "v1", effectiveFrom = "2026-01-01", effectiveTo = "") => ({
  userId: "synthetic-rep", reference: "SUD-REP-001", version, effectiveFrom, effectiveTo,
  signedDocumentSha256: await sha(`signed-agreement-${version}`), confirmSigned: true, terms: { ...terms },
});

test("owner records a verified signed agreement and exposes only validated terms", async () => {
  const { db, request, env } = await setup();
  const response = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody()), env);
  assert.equal(response.status, 201, await response.clone().text());
  const created = await response.json();
  assert.equal(db.consultant.commission_agreement_id, created.agreementId);
  assert.equal(db.agreements.length, 1);
  assert.equal(db.audits.length, 1);
  const stored = JSON.parse(db.agreements[0].terms_json);
  assert.equal(stored.once_off_bps, 3500);
  assert.match(stored.signed_document_sha256, /^[a-f0-9]{64}$/u);

  const listed = await worker.fetch(request("/api/admin/commission-agreements", undefined, "GET"), env);
  assert.equal(listed.status, 200);
  const result = await listed.json();
  assert.equal(result.agreements[0].terms.once_off_bps, 3500);
  assert.equal(result.agreements[0].signedDocumentSha256, stored.signed_document_sha256);
  assert.equal(Object.hasOwn(result.agreements[0], "terms_json"), false);
});

test("representatives cannot list or create commission agreements", async () => {
  const { db, request, env } = await setup("consultant");
  const listed = await worker.fetch(request("/api/admin/commission-agreements", undefined, "GET"), env);
  assert.equal(listed.status, 403);
  const created = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody()), env);
  assert.equal(created.status, 403);
  assert.equal(db.agreements.length, 0);
});

test("agreement creation rejects missing signature confirmation, invalid rates, and overlapping versions", async () => {
  const { db, request, env } = await setup();
  const missingConfirmation = await agreementBody();
  missingConfirmation.confirmSigned = false;
  let response = await worker.fetch(request("/api/admin/commission-agreements", missingConfirmation), env);
  assert.equal(response.status, 400);
  assert.equal(db.agreements.length, 0);

  const invalidTerms = await agreementBody();
  invalidTerms.terms.once_off_bps = 10001;
  response = await worker.fetch(request("/api/admin/commission-agreements", invalidTerms), env);
  assert.equal(response.status, 400);
  assert.equal(db.agreements.length, 0);

  const invalidFingerprint = await agreementBody();
  invalidFingerprint.signedDocumentSha256 = "not-a-sha256";
  response = await worker.fetch(request("/api/admin/commission-agreements", invalidFingerprint), env);
  assert.equal(response.status, 400);
  assert.equal(db.agreements.length, 0);

  response = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody()), env);
  assert.equal(response.status, 201, await response.clone().text());
  response = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody("v2", "2027-01-01")), env);
  assert.equal(response.status, 409);
  assert.equal(db.agreements.length, 1);
});

test("owner can close an agreement's effective period before creating a replacement", async () => {
  const { db, request, env } = await setup();
  const first = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody()), env);
  assert.equal(first.status, 201, await first.clone().text());
  const agreementId = (await first.json()).agreementId;
  const close = await worker.fetch(request(`/api/admin/commission-agreements/${agreementId}/close`, { effectiveTo: "2026-12-31" }), env);
  assert.equal(close.status, 200);
  assert.equal(db.agreements[0].effective_to, "2026-12-31");
  assert.equal(db.audits.length, 2);
  const second = await worker.fetch(request("/api/admin/commission-agreements", await agreementBody("v2", "2027-01-01")), env);
  assert.equal(second.status, 201);
  assert.equal(db.agreements.length, 2);
});
