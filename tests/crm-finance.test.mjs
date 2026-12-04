import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptedContact, encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";
import { decryptPii } from "../shared/pii-vault.mts";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class FinanceD1 {
  sessionRow;
  calls = [];
  contacts = [{ tenant: "straight-up-digital", id: "synthetic-client", business_name: "Synthetic client", assigned_user_id: "synthetic-rep", lead_source_tier: "tier1", source: "crm_outbound" }];
  quotes = [];
  invoices = [{ id: "synthetic-invoice", tenant: "straight-up-digital", contact_id: "synthetic-client", amount_cents: 10000, status: "issued" }];
  payments = [{ id: "existing-payment", tenant: "straight-up-digital", invoice_id: "synthetic-invoice", amount_cents: 2500, payment_status: "unverified" }];
  recurring = [{ id: "synthetic-recurring", tenant: "straight-up-digital", frequency: "monthly", next_due_on: "2026-01-31", active: 1 }];
  projects = [];
  audits = [];
  vault = [];
  vaultRecords = new Map();
  contactCiphertext = "";
  balanceReadGate;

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
          if (!db.sessionRow || db.sessionRow.active !== 1 || db.sessionRow.expires_at <= values[2]) return null;
          return db.sessionRow;
        }
        if (sql.includes("FROM crm_contacts WHERE tenant_id=? AND id=?")) return db.contacts.find(x => x.tenant === values[0] && x.id === values[1]) || null;
        if (sql.includes("FROM crm_invoices WHERE tenant_id=? AND id=? AND contact_id=?")) return db.invoices.find(x => x.tenant === values[0] && x.id === values[1] && x.contact_id === values[2]) || null;
        if (sql.includes("FROM crm_invoices WHERE tenant_id=? AND id=?")) return db.invoices.find(x => x.tenant === values[0] && x.id === values[1]) || null;
        if (sql.includes("FROM crm_payments WHERE tenant_id=? AND invoice_id=?")) {
          const total = db.payments.filter(x => x.tenant === values[0] && x.invoice_id === values[1] && !["refunded", "reversed"].includes(x.payment_status)).reduce((sum, x) => sum + x.amount_cents, 0);
          if (db.balanceReadGate) await db.balanceReadGate();
          return { total };
        }
        if (sql.includes("FROM crm_recurring_items WHERE tenant_id=? AND id=? AND active=1")) return db.recurring.find(x => x.tenant === values[0] && x.id === values[1] && x.active === 1) || null;
        if (sql.includes("FROM crm_quotes WHERE tenant_id=? AND id=? AND contact_id=?")) return db.quotes.find(x => x.tenant === values[0] && x.id === values[1] && x.contact_id === values[2]) || null;
        return null;
      },
      async all() {
        db.calls.push({ sql, values: [...values], kind: "all" });
        if (sql.includes("FROM crm_quotes q")) return { results: db.quotes.map(row => ({ ...row, ciphertext: db.vaultRecords.get(`quote:${row.id}`), contact_ciphertext: db.contactCiphertext })) };
        if (sql.includes("FROM crm_invoices i")) return { results: db.invoices.map(row => ({ ...row, ciphertext: db.vaultRecords.get(`invoice:${row.id}`), contact_ciphertext: db.contactCiphertext })) };
        if (sql.includes("FROM crm_payments p")) return { results: db.payments.map(row => ({ ...row, ciphertext: db.vaultRecords.get(`payment:${row.id}`), contact_ciphertext: db.contactCiphertext })) };
        if (sql.includes("FROM crm_recurring_items r")) return { results: db.recurring.map(row => ({ ...row, ciphertext: db.vaultRecords.get(`recurring_item:${row.id}`), contact_ciphertext: db.contactCiphertext })) };
        if (sql.includes("FROM crm_projects p")) return { results: db.projects.map(row => ({ ...row, ciphertext: db.vaultRecords.get(`project:${row.id}`), contact_ciphertext: db.contactCiphertext })) };
        return { results: [] };
      },
      async run() {
        db.calls.push({ sql, values: [...values], kind: "run" });
        if (sql.includes("INSERT INTO crm_quotes")) {
          const [tenant, id, contact_id, quote_number, description, amount_cents, due_at, created_at, updated_at] = values;
          db.quotes.push({ tenant, id, contact_id, quote_number, description, amount_cents, status: "draft", sent_at: "", accepted_at: "", due_at, created_at, updated_at });
        } else if (sql.includes("INSERT INTO crm_invoices")) {
          const [tenant, id, contact_id, quote_id, invoice_number, description, amount_cents, issued_on, due_on, created_at] = values;
          db.invoices.push({ tenant, id, contact_id, quote_id, invoice_number, description, amount_cents, issued_on, due_on, status: "issued", created_at });
        } else if (sql.includes("INSERT INTO crm_payments")) {
          const invoiceId = values[3];
          if (sql.includes("FROM crm_invoices i")) {
            const invoice = db.invoices.find(row => row.tenant === values.at(-4) && row.id === values.at(-3)
              && row.contact_id === values.at(-2) && row.status !== "void");
            const paid = db.payments.filter(row => row.tenant === invoice?.tenant && row.invoice_id === invoiceId
              && !["refunded", "reversed"].includes(row.payment_status)).reduce((sum, row) => sum + row.amount_cents, 0);
            if (!invoice || invoice.amount_cents - paid < values.at(-1)) return { success: true, meta: { changes: 0 } };
          }
          const [tenant, id, contact_id, invoice_id, amount_cents, paid_on, method, reference, notes, created_at, vat_amount_cents, pass_through_amount_cents, commission_item_type, commission_user_id, commission_source_tier, commission_source_type, commission_bundle_build_list_cents, commission_bundle_annual_hosting_list_cents] = values;
          db.payments.push({ tenant, id, contact_id, invoice_id, amount_cents, paid_on, method, reference, notes, created_at, vat_amount_cents, pass_through_amount_cents, commission_item_type, commission_user_id, commission_source_tier, commission_source_type, commission_bundle_build_list_cents, commission_bundle_annual_hosting_list_cents, payment_status: "unverified" });
        } else if (sql.includes("INSERT INTO crm_recurring_items")) {
          const [tenant, id, contact_id, item_type, description, amount_cents, frequency, next_due_on, created_at] = values;
          db.recurring.push({ tenant, id, contact_id, item_type, description, amount_cents, frequency, next_due_on, active: 1, created_at });
        } else if (sql.startsWith("UPDATE crm_recurring_items SET")) {
          const [last_paid_on, next_due_on, updated_at, tenant, id] = values;
          const row = db.recurring.find(x => x.tenant === tenant && x.id === id && x.active === 1);
          if (!row) return { success: true, meta: { changes: 0 } };
          Object.assign(row, { last_paid_on, next_due_on, updated_at });
        } else if (sql.startsWith("UPDATE crm_quotes SET")) {
          const [status, , accepted_at, , sent_at, updated_at, tenant, id] = values;
          const row = db.quotes.find(x => x.tenant === tenant && x.id === id);
          if (!row) return { success: true, meta: { changes: 0 } };
          row.status = status; row.accepted_at ||= status === "accepted" ? accepted_at : ""; row.sent_at ||= status === "sent" ? sent_at : ""; row.updated_at = updated_at;
        } else if (sql.includes("INSERT INTO crm_pii_vault")) {
          if (sql.includes("WHERE EXISTS (SELECT 1 FROM crm_payments")
              && !db.payments.some(row => row.tenant === values.at(-2) && row.id === values.at(-1))) {
            return { success: true, meta: { changes: 0 } };
          }
          db.vault.push(values);
          db.vaultRecords.set(`${values[1]}:${values[2]}`, values[3]);
        }
        else if (sql.includes("INSERT INTO crm_audit_events")) {
          if (sql.includes("WHERE EXISTS (SELECT 1 FROM crm_payments")
              && !db.payments.some(row => row.tenant === values.at(-2) && row.id === values.at(-1))) {
            return { success: true, meta: { changes: 0 } };
          }
          db.audits.push(values);
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
  }
  async batch(statements) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
}

async function seed(role = "owner") {
  const db = new FinanceD1();
  const sessionToken = "synthetic-finance-session-1234567890";
  const csrfToken = "synthetic-finance-csrf-token-123456";
  db.contactCiphertext = await encryptedContact("synthetic-client", {
    businessName: "Synthetic client", firstName: "Sample", surname: "Client", email: "client@example.test", phone: "",
    location: "", town: "", websiteUrl: "", sector: "", notes: "",
  });
  const userId = `synthetic-${role}`;
  db.sessionRow = {
    token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: userId,
    email: `${role}@example.test`, full_name: `Synthetic ${role}`, role, active: 1, commission_agreement_id: "",
    ciphertext: await encryptedUser(userId, `${role}@example.test`, `Synthetic ${role}`),
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  return { db, sessionToken, csrfToken };
}
function request(path, { sessionToken, csrfToken, method = "POST", body = {}, origin = "https://crm.example.test" }) {
  return new Request(`https://crm.example.test${path}`, {
    method,
    headers: { Origin: origin, "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`, "X-CSRF-Token": csrfToken },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
}
const env = db => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv });


test("owner can create a draft quote and the write is audited", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request("/api/admin/quotes", { sessionToken, csrfToken, body: { contactId: "synthetic-client", description: "Synthetic website package", amountCents: 350000, dueAt: "2026-12-10" } }), env(db));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.status, "draft");
  assert.match(result.quoteNumber, /^SUD-Q-\d{6}-/u);
  assert.equal(db.quotes[0].amount_cents, 350000);
  assert.equal(db.quotes[0].description, "");
  const quoteVault = db.vault.find(row => row[1] === "quote");
  assert.ok(quoteVault);
  assert.doesNotMatch(quoteVault[3], /Synthetic website package/u);
  assert.equal(await decryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "quote", entityId: quoteVault[2] }, quoteVault[3]), JSON.stringify({ description: "Synthetic website package" }));
  assert.equal(db.audits.length, 1);
});

test("representatives cannot access owner billing or project workflows", async () => {
  const { db, sessionToken, csrfToken } = await seed("consultant");
  const response = await worker.fetch(request("/api/admin/quotes", { sessionToken, csrfToken, body: { contactId: "synthetic-client", description: "No access", amountCents: 100 } }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.quotes.length, 0);
  assert.equal(db.audits.length, 0);
});

test("recorded payment snapshots its commission basis but stays unverified and creates no commission", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: { contactId: "synthetic-client", invoiceId: "synthetic-invoice", amountCents: 7000, vatAmountCents: 500, passThroughAmountCents: 200, commissionItemType: "once_off", paidOn: "2026-11-25", method: "eft", reference: "synthetic-reference" } }), env(db));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.paymentStatus, "unverified");
  assert.equal(result.commissionable, false);
  const saved = db.payments.at(-1);
  assert.equal(saved.payment_status, "unverified");
  assert.equal(saved.reference, "");
  assert.equal(saved.notes, "");
  const paymentVault = db.vault.find(row => row[1] === "payment");
  assert.ok(paymentVault);
  assert.doesNotMatch(paymentVault[3], /synthetic-reference/u);
  assert.equal(Reflect.get(saved, "vat_amount_cents"), 500);
  assert.equal(saved.pass_through_amount_cents, 200);
  assert.equal(saved.commission_item_type, "once_off");
  assert.equal(saved.commission_user_id, "synthetic-rep");
  assert.equal(saved.commission_source_tier, "tier1");
  assert.equal(saved.commission_source_type, "crm_outbound");
  assert.equal(saved.commission_bundle_build_list_cents, 0);
  assert.equal(saved.commission_bundle_annual_hosting_list_cents, 0);
  assert.equal(db.invoices[0].status, "issued");
  assert.equal(db.audits.length, 1);
  assert.equal(db.calls.some(x => /INSERT INTO crm_commissions/u.test(x.sql)), false);
});

test("bundle payment snapshots both component list prices for separate commission rates", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request("/api/admin/payments", {
    sessionToken, csrfToken,
    body: {
      contactId: "synthetic-client", amountCents: 455000, paidOn: "2026-11-25",
      commissionItemType: "once_off", bundleBuildListAmountCents: 350000,
      bundleAnnualHostingListAmountCents: 129000,
    },
  }), env(db));
  assert.equal(response.status, 201, await response.clone().text());
  const saved = db.payments.at(-1);
  assert.equal(saved.commission_item_type, "once_off");
  assert.equal(saved.commission_bundle_build_list_cents, 350000);
  assert.equal(saved.commission_bundle_annual_hosting_list_cents, 129000);
  assert.equal(saved.payment_status, "unverified");
  assert.equal(db.calls.some(call => /INSERT INTO crm_commissions/u.test(call.sql)), false);
});

test("bundle allocation rejects missing component prices and non-once-off categories", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const baseBody = { contactId: "synthetic-client", amountCents: 455000, paidOn: "2026-11-25" };
  let response = await worker.fetch(request("/api/admin/payments", {
    sessionToken, csrfToken, body: { ...baseBody, commissionItemType: "once_off", bundleBuildListAmountCents: 350000 },
  }), env(db));
  assert.equal(response.status, 400);
  response = await worker.fetch(request("/api/admin/payments", {
    sessionToken, csrfToken, body: { ...baseBody, commissionItemType: "annual_hosting", bundleBuildListAmountCents: 350000, bundleAnnualHostingListAmountCents: 129000 },
  }), env(db));
  assert.equal(response.status, 400);
  assert.equal(db.payments.length, 1);
});

test("payment recording rejects overpayment, invalid dates, and mismatched contacts", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  let response = await worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: { contactId: "synthetic-client", invoiceId: "synthetic-invoice", amountCents: 8000, paidOn: "2026-11-25" } }), env(db));
  assert.equal(response.status, 400);
  response = await worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: { contactId: "synthetic-client", invoiceId: "synthetic-invoice", amountCents: 100, paidOn: "2026-02-30" } }), env(db));
  assert.equal(response.status, 400);
  response = await worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: { contactId: "other-client", amountCents: 100, paidOn: "2026-11-25" } }), env(db));
  assert.equal(response.status, 404);
  assert.equal(db.payments.length, 1);
  assert.equal(db.audits.length, 0);
});

test("concurrent payment entries cannot overfill an invoice or orphan PII/audit rows", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  let releaseReads;
  const readsReady = new Promise(resolve => { releaseReads = resolve; });
  let balanceReads = 0;
  db.balanceReadGate = async () => {
    balanceReads += 1;
    if (balanceReads === 2) releaseReads();
    await readsReady;
  };
  const payment = {
    contactId: "synthetic-client",
    invoiceId: "synthetic-invoice",
    amountCents: 5000,
    paidOn: "2026-11-25",
    method: "eft",
    reference: "synthetic-reference",
  };
  const responses = await Promise.all([
    worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: payment }), env(db)),
    worker.fetch(request("/api/admin/payments", { sessionToken, csrfToken, body: payment }), env(db)),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const totalPaid = db.payments.filter(row => row.invoice_id === "synthetic-invoice"
    && !["refunded", "reversed"].includes(row.payment_status)).reduce((sum, row) => sum + row.amount_cents, 0);
  assert.equal(totalPaid, 7500);
  assert.equal(db.vaultRecords.size, 1);
  assert.equal(db.audits.length, 1);
});

test("recurring mark-paid follows local one-cycle month-end logic without creating a payment", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request("/api/admin/recurring/synthetic-recurring/paid", { sessionToken, csrfToken, body: { paidOn: "2026-02-28" } }), env(db));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.paidOn, "2026-02-28");
  assert.equal(result.nextDueOn, "2026-02-28");
  assert.equal(result.processedPayment, false);
  assert.equal(db.recurring[0].last_paid_on, "2026-02-28");
  assert.equal(db.payments.length, 1);
  assert.equal(db.audits.length, 1);
});

test("owner may update a project with local workflow status values", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request("/api/admin/projects", { sessionToken, csrfToken, method: "PUT", body: { contactId: "synthetic-client", status: "in_build", domain: "example.test", hostingNotes: "Synthetic only", projectNotes: "Synthetic project", startedOn: "2026-11-01", goLiveOn: "", nextMilestone: "Review", nextMilestoneOn: "2026-12-01" } }), env(db));
  assert.equal(response.status, 200);
  assert.equal(db.audits.length, 1);
});


test("quote acceptance timestamp is persisted once and remains stable", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const create = await worker.fetch(request("/api/admin/quotes", { sessionToken, csrfToken, body: { contactId: "synthetic-client", description: "Synthetic quote", amountCents: 5000 } }), env(db));
  assert.equal(create.status, 201);
  const { quoteId } = await create.json();
  const accept = await worker.fetch(request(`/api/admin/quotes/${quoteId}`, { sessionToken, csrfToken, method: "PATCH", body: { status: "accepted" } }), env(db));
  assert.equal(accept.status, 200);
  const firstAcceptedAt = db.quotes[0].accepted_at;
  assert.ok(firstAcceptedAt);
  const repeat = await worker.fetch(request(`/api/admin/quotes/${quoteId}`, { sessionToken, csrfToken, method: "PATCH", body: { status: "accepted" } }), env(db));
  assert.equal(repeat.status, 200);
  assert.equal(db.quotes[0].accepted_at, firstAcceptedAt);
});

test("owner finance listing decrypts vault values and does not read finance text from plaintext columns", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  db.invoices = [];
  db.payments = [];
  db.recurring = [];
  db.projects = [];
  const create = await worker.fetch(request("/api/admin/quotes", { sessionToken, csrfToken, body: { contactId: "synthetic-client", description: "Encrypted synthetic quote", amountCents: 5000 } }), env(db));
  assert.equal(create.status, 201);
  const response = await worker.fetch(request("/api/admin/finance", { sessionToken, csrfToken, method: "GET", body: undefined }), env(db));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.quotes[0].description, "Encrypted synthetic quote");
  assert.equal(body.quotes[0].business_name, "Synthetic client");
  assert.doesNotMatch(JSON.stringify(body), /ciphertext|Encrypted synthetic quote.*enc:v2/u);
  const query = db.calls.find(call => call.kind === "all" && call.sql.includes("FROM crm_quotes q"));
  assert.ok(query);
  assert.doesNotMatch(query.sql, /q\.description|c\.business_name/u);
});
