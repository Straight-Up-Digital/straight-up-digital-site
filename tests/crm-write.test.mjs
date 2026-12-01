import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class WriteD1 {
  calls = [];
  activities = [];
  audits = [];
  updates = [];
  sessionRow;
  contacts = [
    { tenant: "straight-up-digital", id: "rep-contact", assigned: "synthetic-rep", updatedAt: "" },
    { tenant: "straight-up-digital", id: "other-contact", assigned: "other-rep", updatedAt: "" },
  ];
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        db.calls.push({ sql, values: [...values], kind: "first" });
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) {
          if (!db.sessionRow || db.sessionRow.active !== 1 || db.sessionRow.expires_at <= values[2]) return null;
          return db.sessionRow;
        }
        if (sql.includes("FROM crm_contacts WHERE tenant_id=? AND id=?")) {
          const contact = db.contacts.find(x => x.tenant === values[0] && x.id === values[1] && (!sql.includes("assigned_user_id=?") || x.assigned === values[2]));
          return contact ? { id: contact.id } : null;
        }
        return null;
      },
      async all() {
        db.calls.push({ sql, values: [...values], kind: "all" });
        if (sql.includes("FROM crm_commissions c")) return { results: [{ id: "synthetic-commission" }] };
        return { results: [] };
      },
      async run() {
        db.calls.push({ sql, values: [...values], kind: "run" });
        if (sql.includes("INSERT INTO crm_activities")) {
          const [tenant, id, contactId, eventType, channel, direction, summary, outcome, createdAt] = values;
          db.activities.push({ tenant, id, contactId, eventType, channel, direction, summary, outcome, createdAt });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_audit_events")) { db.audits.push(values); return { success: true, meta: { changes: 1 } }; }
        if (sql.startsWith("UPDATE crm_contacts SET")) {
          const contactId = values.at(-2), tenant = values.at(-3);
          const contact = db.contacts.find(x => x.tenant === tenant && x.id === contactId && (!sql.includes("assigned_user_id=?") || x.assigned === values.at(-1)));
          db.updates.push({ sql, values: [...values] });
          if (!contact) return { success: true, meta: { changes: 0 } };
          contact.updatedAt = values.at(sql.includes("assigned_user_id=?") ? -2 : -1);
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

async function seed(role = "consultant", { expired = false, active = 1 } = {}) {
  const db = new WriteD1();
  const sessionToken = "synthetic-session-token-1234567890";
  const csrfToken = "synthetic-csrf-token-12345678901234567890";
  db.sessionRow = {
    token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: role === "consultant" ? "synthetic-rep" : "synthetic-owner",
    email: `${role}@example.test`, full_name: `Synthetic ${role}`, role, active, commission_agreement_id: "",
    expires_at: expired ? Math.floor(Date.now() / 1000) - 1 : Math.floor(Date.now() / 1000) + 3600,
  };
  return { db, sessionToken, csrfToken };
}
function writeRequest(path, { sessionToken, csrfToken, body, method = "POST", origin = "https://crm.example.test", includeCsrf = true }) {
  const headers = { Origin: origin, "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}` };
  if (includeCsrf) headers["X-CSRF-Token"] = csrfToken;
  return new Request(`https://crm.example.test${path}`, { method, headers, body: JSON.stringify(body) });
}
const env = db => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test" });

test("consultant can log an activity only against an assigned contact", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts/rep-contact/activities", {
    sessionToken, csrfToken, body: { eventType: "call", channel: "phone", direction: "outbound", summary: "Discussed website brief", outcome: "Send a proposal" },
  }), env(db));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(typeof result.activityId, "string");
  assert.equal(db.activities.length, 1);
  assert.equal(db.activities[0].contactId, "rep-contact");
  assert.equal(db.activities[0].summary, "Discussed website brief");
  assert.equal(db.audits.length, 1);
});

test("consultant cannot add an activity to another representative's contact", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts/other-contact/activities", {
    sessionToken, csrfToken, body: { eventType: "call", channel: "phone", summary: "Synthetic" },
  }), env(db));
  assert.equal(response.status, 404);
  assert.equal(db.activities.length, 0);
  assert.equal(db.audits.length, 0);
});

test("consultant may update allowed follow-up fields only on assigned contacts", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts/rep-contact", {
    sessionToken, csrfToken, method: "PATCH", body: { pipeline_stage: "contacted", next_follow_up_date: "2026-12-02", notes: "Synthetic note" },
  }), env(db));
  assert.equal(response.status, 200);
  assert.equal(db.updates.length, 1);
  assert.match(db.updates[0].sql, /assigned_user_id=\?/u);
  assert.equal(db.audits.length, 1);
  assert.match(db.calls.at(-1).sql, /contact\.updated/u);
});

test("contact edits reject invalid dates, stages, and protected fields", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  for (const body of [
    { next_follow_up_date: "2026-02-30" },
    { pipeline_stage: "paid" },
    { marketing_consent: true },
  ]) {
    const response = await worker.fetch(writeRequest("/api/contacts/rep-contact", { sessionToken, csrfToken, method: "PATCH", body }), env(db));
    assert.equal(response.status, 400);
  }
  assert.equal(db.updates.length, 0);
});

test("consultant cannot edit another representative's contact", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts/other-contact", {
    sessionToken, csrfToken, method: "PATCH", body: { pipeline_stage: "contacted" },
  }), env(db));
  assert.equal(response.status, 404);
  assert.equal(db.updates.length, 0);
});

test("activity writes reject absent CSRF tokens, cross-origin mutations, and expired sessions", async () => {
  let { db, sessionToken, csrfToken } = await seed();
  let response = await worker.fetch(writeRequest("/api/contacts/rep-contact/activities", {
    sessionToken, csrfToken, includeCsrf: false, body: { eventType: "call", channel: "phone", summary: "Synthetic" },
  }), env(db));
  assert.equal(response.status, 403);

  response = await worker.fetch(writeRequest("/api/contacts/rep-contact/activities", {
    sessionToken, csrfToken, origin: "https://attacker.example", body: { eventType: "call", channel: "phone", summary: "Synthetic" },
  }), env(db));
  assert.equal(response.status, 403);

  ({ db, sessionToken, csrfToken } = await seed("consultant", { expired: true }));
  response = await worker.fetch(writeRequest("/api/contacts/rep-contact/activities", {
    sessionToken, csrfToken, body: { eventType: "call", channel: "phone", summary: "Synthetic" },
  }), env(db));
  assert.equal(response.status, 401);
  assert.equal(db.activities.length, 0);
});

test("representative commission details are scoped to the representative's verified agreement", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/commissions", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { commissions: [{ id: "synthetic-commission" }] });
  const query = db.calls.find(call => call.kind === "all" && call.sql.includes("FROM crm_commissions c"));
  assert.ok(query);
  assert.match(query.sql, /c\.user_id=\?/u);
  assert.match(query.sql, /EXISTS \(SELECT 1 FROM crm_commission_agreements/u);
  assert.match(query.sql, /a\.user_id=c\.user_id/u);
  assert.match(query.sql, /a\.verified_at<>''/u);
  assert.match(query.sql, /a\.agreement_version=c\.agreement_version/u);
  assert.deepEqual(query.values, ["straight-up-digital", "synthetic-rep"]);
});

test("production PII release gate blocks CRM workflows without touching D1 and preserves health", async () => {
  const { db } = await seed();
  const productionEnv = { ...env(db), APP_ENV: "production", CRM_PII_RELEASE_READY: "false" };
  for (const [path, method] of [
    ["/api/login", "POST"],
    ["/api/setup/complete", "POST"],
    ["/api/contacts", "GET"],
    ["/api/activities?contactId=rep-contact", "GET"],
    ["/api/admin/finance", "GET"],
    ["/api/enquiries", "GET"],
    ["/api/commissions", "GET"],
    ["/api/admin/audit", "GET"],
  ]) {
    const request = new Request(`https://crm.example.test${path}`, {
      method,
      headers: { Origin: "https://crm.example.test", "Content-Type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    const response = await worker.fetch(request, productionEnv);
    assert.equal(response.status, 503, `${method} ${path} must remain gated`);
  }
  assert.equal(db.calls.length, 0, "gated production requests must not query or write D1");
  const health = await worker.fetch(new Request("https://crm.example.test/api/health"), productionEnv);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, env: "production" });
  assert.equal(db.calls.length, 0);
});
