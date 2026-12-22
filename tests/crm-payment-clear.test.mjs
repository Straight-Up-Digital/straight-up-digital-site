import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const terms = {
  once_off_bps: 3500, annual_hosting_bps: 3000, monthly_hosting_first_bps: 2000,
  monthly_hosting_trail_bps: 2000, retainer_trail_bps: 2000,
  audit_conversion_bonus_cents: 20000, audit_conversion_days: 30,
  tier3_multiplier_bps: 5000, clawback_days: 60, payout_day: 7,
};

class ClearD1 {
  calls = [];
  sessionRow;
  payment = {
    tenant_id: "straight-up-digital", id: "synthetic-payment", contact_id: "synthetic-contact", invoice_id: "synthetic-invoice",
    amount_cents: 150000, vat_amount_cents: 15000, pass_through_amount_cents: 5000, payment_status: "unverified", cleared_at: "",
    reference: "synthetic-reference", commission_item_type: "once_off", commission_user_id: "synthetic-rep",
    commission_source_tier: "tier1", commission_source_type: "crm_outbound",
    commission_bundle_build_list_cents: 0, commission_bundle_annual_hosting_list_cents: 0,
  };
  payments = [this.payment];
  invoice = { tenant_id: "straight-up-digital", id: "synthetic-invoice", contact_id: "synthetic-contact", quote_id: "synthetic-quote", amount_cents: 300000, status: "issued" };
  quote = { tenant_id: "straight-up-digital", id: "synthetic-quote", contact_id: "synthetic-contact", status: "accepted", accepted_at: "2026-11-20T12:00:00.000Z" };
  audit = { tenant_id: "straight-up-digital", id: "synthetic-audit", contact_id: "synthetic-contact", audit_date: "2026-11-01", created_at: "2026-11-01T12:00:00.000Z" };
  agreement = {
    id: "synthetic-agreement", user_id: "synthetic-rep", agreement_reference: "synthetic-contract",
    agreement_version: "synthetic-v1", verified_at: "2026-11-01T00:00:00.000Z", verified_by_user_id: "synthetic-owner",
    effective_from: "2026-11-01", effective_to: "", active: 1, terms_json: JSON.stringify(terms),
  };
  user = { id: "synthetic-rep", role: "consultant", active: 1, commission_agreement_id: "synthetic-agreement" };
  commissions = [];
  auditEvents = [];

  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) {
        values = args;
        assert.equal((sql.match(/\?/gu) || []).length, args.length, `SQL bind count mismatch: ${sql}`);
        return this;
      },
      async first() {
        db.calls.push({ sql, values: [...values], kind: "first" });
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) {
          return db.sessionRow && db.sessionRow.active === 1 && db.sessionRow.expires_at > values[2] ? db.sessionRow : null;
        }
        if (sql.includes("FROM crm_payments WHERE tenant_id=? AND id=?")) {
          return db.payment.tenant_id === values[0] && db.payment.id === values[1] ? { ...db.payment } : null;
        }
        if (sql.includes("FROM crm_commissions") && sql.includes("payment_id=?") && sql.includes("item_type=?")) {
          return db.commissions.find(c => c.tenant_id === values[0] && c.payment_id === values[1] && c.user_id === values[2] && c.item_type === values[3]) || null;
        }
        if (sql.includes("FROM crm_commission_agreements a JOIN crm_users")) {
          const [tenant, userId, dateFrom, dateTo] = values;
          const a = db.agreement, u = db.user;
          return a && u && tenant === "straight-up-digital" && a.user_id === userId && u.id === userId && u.active === 1
            && u.role === "consultant" && a.active === 1 && a.verified_at && a.verified_by_user_id
            && a.effective_from <= dateFrom && (!a.effective_to || a.effective_to >= dateTo) ? { ...a } : null;
        }
        if (sql.includes("FROM crm_invoices i JOIN crm_quotes q")) {
          const [tenant, invoiceId, contactId] = values;
          if (db.invoice.tenant_id !== tenant || db.invoice.id !== invoiceId || db.invoice.contact_id !== contactId || !db.invoice.quote_id) return null;
          if (db.quote.id !== db.invoice.quote_id || db.quote.status !== "accepted" || !db.quote.accepted_at) return null;
          return db.audit && db.audit.contact_id === contactId && db.audit.audit_date <= db.quote.accepted_at.slice(0, 10)
            ? { id: db.audit.id, audit_date: db.audit.audit_date, accepted_at: db.quote.accepted_at } : null;
        }
        if (sql.includes("audit_conversion_id=?") && sql.includes("audit_bonus_cents>0")) {
          return db.commissions.find(c => c.tenant_id === values[0] && c.audit_conversion_id === values[1] && c.audit_bonus_cents > 0) || null;
        }
        return null;
      },
      async all() { db.calls.push({ sql, values: [...values], kind: "all" }); return { results: [] }; },
      async run() {
        db.calls.push({ sql, values: [...values], kind: "run" });
        if (sql.startsWith("UPDATE crm_payments SET payment_status='cleared'")) {
          const [clearedAt, tenant, id] = values;
          if (db.payment.tenant_id !== tenant || db.payment.id !== id || db.payment.payment_status !== "unverified") return { success: true, meta: { changes: 0 } };
          Object.assign(db.payment, { payment_status: "cleared", cleared_at: clearedAt });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE crm_invoices SET status=CASE")) {
          const [tenant, invoiceId, tenantWhere, invoiceWhere, paymentTenant, paymentId, clearedAt] = values;
          if (db.invoice.tenant_id !== tenant || db.invoice.id !== invoiceId || tenantWhere !== tenant || invoiceWhere !== invoiceId || paymentTenant !== tenant || paymentId !== db.payment.id || db.payment.payment_status !== "cleared" || db.payment.cleared_at !== clearedAt) return { success: true, meta: { changes: 0 } };
          const total = db.payments.filter(p => p.payment_status === "cleared" && p.invoice_id === invoiceId).reduce((sum, p) => sum + p.amount_cents, 0);
          db.invoice.status = total >= db.invoice.amount_cents ? "paid" : "part_paid";
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_commissions")) {
          const v = values;
          const eligible = db.payment.payment_status === "cleared" && db.payment.cleared_at === v[31] && db.payment.tenant_id === v[29] && db.payment.id === v[30];
          if (!eligible) return { success: true, meta: { changes: 0 } };
          const row = {
            tenant_id: v[0], id: v[1], user_id: v[2], contact_id: v[3], source_type: v[4], source_id: v[5],
            commission_amount_cents: v[6], agreement_reference: v[7], earned_at: v[8], created_by_user_id: v[9],
            created_at: v[10], updated_at: v[11], item_type: v[12], source_tier: v[13], rate_bps: v[14],
            source_multiplier_bps: v[15], net_collected_cents: v[16], vat_excluded_cents: v[17],
            pass_through_excluded_cents: v[18], audit_bonus_cents: v[19], agreement_id: v[20], agreement_version: v[21],
            payment_id: v[22], payment_reference: v[23], payout_due_on: v[24], clawback_until: v[25], audit_conversion_id: v[26], calc_mode: v[27], fixed_amount_cents: v[28],
          };
          if (db.commissions.some(c => c.payment_id === row.payment_id && c.user_id === row.user_id && c.item_type === row.item_type)) throw new Error("UNIQUE constraint failed: idx_crm_commissions_payment_user_item");
          db.commissions.push(row);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_audit_events")) {
          const [tenant, id, actor, action, entityId, createdAt, metadata, checkTenant, paymentId, clearedAt] = values;
          if (db.payment.tenant_id === checkTenant && db.payment.id === paymentId && db.payment.payment_status === "cleared" && db.payment.cleared_at === clearedAt) {
            db.auditEvents.push({ tenant, id, actor, action, entityId, createdAt, metadata: JSON.parse(metadata) });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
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
  const db = new ClearD1();
  const sessionToken = "synthetic-clear-session-1234567890";
  const csrfToken = "synthetic-clear-csrf-token-1234567890";
  const userId = role === "owner" ? "synthetic-owner" : "synthetic-rep";
  db.sessionRow = {
    token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: userId,
    email: `${role}@example.test`, full_name: `Synthetic ${role}`, role, active: 1, commission_agreement_id: "",
    ciphertext: await encryptedUser(userId, `${role}@example.test`, `Synthetic ${role}`),
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  const request = (id = db.payment.id) => new Request(`https://crm.example.test/api/admin/payments/${id}/clear`, {
    method: "POST", headers: { Origin: "https://crm.example.test", "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`, "X-CSRF-Token": csrfToken }, body: "{}",
  });
  const env = { CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv };
  return { db, request, env };
}

test("owner clears a payment, calculates commission from net cleared funds, updates invoice and audits once", async () => {
  const { db, request, env } = await setup();
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.paymentStatus, "cleared");
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 65500); // R1,300 net x 35% plus the verified synthetic audit bonus.
  assert.equal(db.payment.payment_status, "cleared");
  assert.equal(db.invoice.status, "part_paid");
  assert.equal(db.commissions.length, 1);
  assert.equal(db.commissions[0].net_collected_cents, 130000);
  assert.equal(db.commissions[0].audit_bonus_cents, 20000);
  assert.equal(db.commissions[0].audit_conversion_id, "synthetic-audit");
  assert.equal(db.auditEvents.length, 1);

  const second = await worker.fetch(request(), env);
  const duplicate = await second.json();
  assert.equal(duplicate.idempotent, true);
  assert.equal(db.commissions.length, 1);
  assert.equal(db.auditEvents.length, 1);
});

test("a second instalment for the same audit earns base commission but not a duplicate bonus", async () => {
  const { db, request, env } = await setup();
  await worker.fetch(request(), env);
  db.payment = { ...db.payment, id: "synthetic-payment-second", payment_status: "unverified", cleared_at: "", amount_cents: 150000 };
  db.payments.push(db.payment);
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 45500);
  assert.equal(db.commissions.length, 2);
  assert.equal(db.commissions[1].audit_bonus_cents, 0);
  assert.equal(db.commissions[1].audit_conversion_id, "");
  assert.equal(db.invoice.status, "paid");
});

test("Tier 3 website inbound earns only the agreement's reduced rate and no audit bonus", async () => {
  const { db, request, env } = await setup();
  db.payment.commission_source_tier = "tier3";
  db.payment.commission_source_type = "website_inbound";
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 22750);
  assert.equal(db.commissions[0].source_multiplier_bps, 5000);
  assert.equal(db.commissions[0].audit_bonus_cents, 0);
});

test("one bundle payment creates separate build and annual-hosting commissions with one audit bonus", async () => {
  const { db, request, env } = await setup();
  Object.assign(db.payment, {
    amount_cents: 455000,
    vat_amount_cents: 0,
    pass_through_amount_cents: 0,
    commission_bundle_build_list_cents: 350000,
    commission_bundle_annual_hosting_list_cents: 129000,
  });
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 173123);
  assert.equal(db.commissions.length, 2);
  assert.deepEqual(db.commissions.map(row => [row.item_type, row.commission_amount_cents, row.audit_bonus_cents]), [
    ["once_off", 136362, 20000],
    ["annual_hosting", 36761, 0],
  ]);
  assert.equal(db.commissions.reduce((sum, row) => sum + row.net_collected_cents, 0), 455000);
  assert.equal(db.auditEvents.length, 1);

  const second = await worker.fetch(request(), env);
  const duplicate = await second.json();
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.commissionCents, 173123);
  assert.equal(db.commissions.length, 2);
  assert.equal(db.auditEvents.length, 1);
});

test("rechecking a partially recorded bundle adds only the missing component", async () => {
  const { db, request, env } = await setup();
  Object.assign(db.payment, {
    amount_cents: 455000,
    vat_amount_cents: 0,
    pass_through_amount_cents: 0,
    commission_bundle_build_list_cents: 350000,
    commission_bundle_annual_hosting_list_cents: 129000,
  });
  await worker.fetch(request(), env);
  db.commissions = db.commissions.filter(row => row.item_type === "once_off");

  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 36761);
  assert.deepEqual(db.commissions.map(row => row.item_type), ["once_off", "annual_hosting"]);
  assert.equal(db.commissions.filter(row => row.audit_bonus_cents > 0).length, 1);
});

test("missing verified agreement still records cleared funds but creates no commission", async () => {
  const { db, request, env } = await setup();
  db.agreement = null;
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.paymentStatus, "cleared");
  assert.equal(result.commissionCreated, false);
  assert.equal(result.commissionReason, "verified_agreement_required");
  assert.equal(db.commissions.length, 0);
  assert.equal(db.payment.payment_status, "cleared");
});

test("historical payment uses the agreement effective on its cleared date, not the current agreement pointer", async () => {
  const { db, request, env } = await setup();
  db.payment.payment_status = "cleared";
  db.payment.cleared_at = "2026-11-20T12:00:00.000Z";
  db.user.commission_agreement_id = "synthetic-current-agreement";
  db.agreement = {
    ...db.agreement, id: "synthetic-historical-agreement", agreement_version: "synthetic-v1",
    effective_from: "2026-01-01", effective_to: "2026-12-31",
    terms_json: JSON.stringify({ ...terms, once_off_bps: 2000, audit_conversion_bonus_cents: 0 }),
  };
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.commissionCreated, true);
  assert.equal(result.commissionCents, 26000);
  assert.equal(db.commissions[0].agreement_id, "synthetic-historical-agreement");
});

test("representatives cannot clear payments or create ledger entries", async () => {
  const { db, request, env } = await setup("consultant");
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 403);
  assert.equal(db.payment.payment_status, "unverified");
  assert.equal(db.commissions.length, 0);
  assert.equal(db.auditEvents.length, 0);
});
