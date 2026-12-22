import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptedContact, encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";
import { decryptPii } from "../shared/pii-vault.mts";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class WriteD1 {
  calls = [];
  activities = [];
  assignmentHistory = [];
  audits = [];
  updates = [];
  vaultWrites = [];
  contactVaults = new Map();
  activityVaults = new Map();
  lookupRows = [];
  sessionRow;
  contacts = [
    { tenant: "straight-up-digital", id: "rep-contact", assigned: "synthetic-rep", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "" },
    { tenant: "straight-up-digital", id: "other-contact", assigned: "other-rep", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "" },
  ];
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
        if (sql.startsWith("SELECT ciphertext FROM crm_pii_vault")) return { ciphertext: db.contactVaults.get(values[1]) || null };
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) {
          if (!db.sessionRow || db.sessionRow.active !== 1 || db.sessionRow.expires_at <= values[2]) return null;
          return db.sessionRow;
        }
        if (sql.includes("FROM crm_contacts WHERE tenant_id=? AND id=?")) {
          const contact = db.contacts.find(x => x.tenant === values[0] && x.id === values[1] && (!sql.includes("assigned_user_id=?") || x.assigned === values[2]));
          return contact ? { id: contact.id, assigned_user_id: contact.assigned || "", source: contact.source || "crm_manual", lead_status: "new", outreach_cleared: contact.outreachCleared ?? 1 } : null;
        }
        if (sql.includes("FROM crm_pii_lookup_hashes")) return db.lookupRows.find(row => row.kind === values[1] && row.keyId === values[2] && row.digest === values[3]) || null;
        if (sql.includes("FROM crm_users") && sql.includes("role='consultant'")) return { id: values[1] };
        return null;
      },
      async all() {
        db.calls.push({ sql, values: [...values], kind: "all" });
        if (sql.includes("FROM crm_commissions c")) return { results: [{ id: "synthetic-commission" }] };
        if (sql.includes("GROUP BY pipeline_stage")) {
          const scoped = db.contacts.filter(contact => !sql.includes("assigned_user_id=?") || contact.assigned === values[1]);
          const groups = new Map();
          for (const contact of scoped) {
            const stage = contact.pipelineStage || "new";
            const group = groups.get(stage) || { pipeline_stage: stage, n: 0, unweighted_cents: 0, weighted_cents: 0, monthly_live_cents: 0 };
            const quote = contact.quoteAmountCents || 0;
            group.n += 1;
            group.unweighted_cents += quote;
            group.weighted_cents += quote * (stage === "accepted" || stage === "live" ? 1 : stage === "quoted" ? 0.35 : stage === "contacted" ? 0.1 : 0);
            if (stage === "live") group.monthly_live_cents += contact.monthlyFeeCents || 0;
            groups.set(stage, group);
          }
          return { results: [...groups.values()] };
        }
        if (sql.includes("FROM crm_contacts c")) {
          const assignedFilter = sql.includes("AND c.assigned_user_id=?");
          let visible = db.contacts.filter(contact => !assignedFilter || contact.assigned === values[1]);
          if (sql.includes("c.created_at < ?")) {
            const cursorIndex = assignedFilter ? 2 : 1;
            const [cursorCreatedAt, , cursorId] = values.slice(cursorIndex, cursorIndex + 3);
            visible = visible.filter(contact => contact.createdAt < cursorCreatedAt
              || (contact.createdAt === cursorCreatedAt && contact.id < cursorId));
          }
          visible.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
          visible = visible.slice(0, values.at(-1));
          return { results: visible.map(contact => ({
            id: contact.id, lead_status: "new", pipeline_stage: "new", source: "crm_outbound", assigned_user_id: contact.assigned,
            lead_source_tier: "tier1", audit_score: null, audit_date: "", next_follow_up_date: "", quote_amount_cents: null,
            monthly_fee_cents: null, hosting_enabled: 0, created_at: contact.createdAt, updated_at: contact.updatedAt,
            ciphertext: db.contactVaults.get(contact.id),
          })) };
        }
        if (sql.includes("FROM crm_activities a")) {
          return { results: db.activities.filter(activity => activity.contactId === values[1]).map(activity => ({
            id: activity.id, event_type: activity.eventType, channel: activity.channel, direction: activity.direction,
            created_at: activity.createdAt, ciphertext: db.activityVaults.get(activity.id),
          })) };
        }
        return { results: [] };
      },
      async run() {
        db.calls.push({ sql, values: [...values], kind: "run" });
        if (sql.includes("INSERT INTO crm_contacts")) {
          db.contacts.push({ tenant: values[0], id: values[1], assigned: values[12] || "", source: values[6], tier: values[10], createdAt: values[8], updatedAt: values[9] });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_activities")) {
          const [tenant, id, contactId, eventType, channel, direction, createdAt] = values;
          db.activities.push({ tenant, id, contactId, eventType, channel, direction, summary: "", outcome: "", createdAt });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_pii_vault")) {
          db.vaultWrites.push(values);
          if (values[1] === "contact") db.contactVaults.set(values[2], values[3]);
          if (values[1] === "activity") db.activityVaults.set(values[2], values[3]);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_pii_lookup_hashes")) {
          db.lookupRows.push({ kind: values[2], keyId: values[3], digest: values[4] });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE crm_contacts SET assigned_user_id=")) {
          const contact = db.contacts.find(x => x.tenant === values[4] && x.id === values[5] && x.assigned === values[6]);
          if (!contact) return { success: true, meta: { changes: 0 } };
          contact.assigned = values[0];
          contact.tier = values[1];
          contact.updatedAt = values[3];
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_lead_assignment_history")) {
          db.assignmentHistory.push(values);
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
  const userId = role === "consultant" ? "synthetic-rep" : "synthetic-owner";
  db.sessionRow = {
    token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: userId,
    email: `${role}@example.test`, full_name: `Synthetic ${role}`, role, active, commission_agreement_id: "",
    ciphertext: await encryptedUser(userId, `${role}@example.test`, `Synthetic ${role}`),
    expires_at: expired ? Math.floor(Date.now() / 1000) - 1 : Math.floor(Date.now() / 1000) + 3600,
  };
  for (const id of ["rep-contact", "other-contact"]) {
    db.contactVaults.set(id, await encryptedContact(id, {
      businessName: "Synthetic Business", firstName: "Sample", surname: "Contact", email: `${id}@example.test`, phone: "",
      location: "", town: "", websiteUrl: "", sector: "", notes: "",
    }));
  }
  return { db, sessionToken, csrfToken };
}
function writeRequest(path, { sessionToken, csrfToken, body, method = "POST", origin = "https://crm.example.test", includeCsrf = true }) {
  const headers = { Origin: origin, "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}` };
  if (includeCsrf) headers["X-CSRF-Token"] = csrfToken;
  return new Request(`https://crm.example.test${path}`, { method, headers, body: JSON.stringify(body) });
}
const env = db => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv });

test("owner creates a contact with encrypted identity and no inferred consent", async () => {
  const { db, sessionToken, csrfToken } = await seed("owner");
  const response = await worker.fetch(writeRequest("/api/contacts", {
    sessionToken, csrfToken, method: "POST",
    body: { businessName: "New Synthetic Lead", firstName: "Taylor", surname: "Example", email: "taylor@example.test", phone: "021 555 0188", town: "Cape Town", notes: "Synthetic only" },
  }), env(db));
  assert.equal(response.status, 201);
  const result = await response.json();
  const contact = db.contacts.find(row => row.id === result.contactId);
  assert.ok(contact);
  assert.equal(contact.source, "crm_manual");
  assert.equal(contact.email, undefined);
  const vault = db.vaultWrites.find(row => row[1] === "contact" && row[2] === result.contactId);
  assert.ok(vault);
  assert.equal(await decryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "contact", entityId: result.contactId }, vault[3]),
    JSON.stringify({ businessName: "New Synthetic Lead", firstName: "Taylor", surname: "Example", email: "taylor@example.test", phone: "021 555 0188", location: "", town: "Cape Town", websiteUrl: "", sector: "", notes: "Synthetic only" }));
  const insert = db.calls.find(call => call.kind === "run" && call.sql.includes("INSERT INTO crm_contacts"));
  assert.doesNotMatch(insert.sql, /first_name|surname|notes/u);
  assert.equal(JSON.stringify(insert.values).includes("taylor@example.test"), false);
  assert.equal(JSON.stringify(insert.values).includes("New Synthetic Lead"), false);
  assert.equal(db.lookupRows.length, 2);
});

test("a consultant can add their own lead: it is assigned to them, tier 1, and the source cannot be faked", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts", {
    sessionToken, csrfToken, method: "POST", body: { businessName: "Synthetic lead", source: "website_inbound" },
  }), env(db));
  assert.equal(response.status, 201);
  const added = db.contacts.at(-1);
  assert.equal(db.contacts.length, 3);
  assert.equal(added.assigned, "synthetic-rep");
  assert.equal(added.source, "crm_manual");
  assert.equal(added.tier, "tier1");
});

test("owner leads from a sweep are tier 2 and manual ones tier 1", async () => {
  const { db, sessionToken, csrfToken } = await seed("owner");
  for (const [source, tier] of [["sweep", "tier2"], ["crm_manual", "tier1"]]) {
    const response = await worker.fetch(writeRequest("/api/contacts", {
      sessionToken, csrfToken, method: "POST", body: { businessName: `Synthetic ${source}`, source, phone: `082${source === "sweep" ? "1111111" : "2222222"}` },
    }), env(db));
    assert.equal(response.status, 201);
    assert.equal(db.contacts.at(-1).tier, tier);
  }
});

test("owner can assign a manual lead to an active representative with explicit tier and reason", async () => {
  const { db, sessionToken, csrfToken } = await seed("owner");
  const response = await worker.fetch(writeRequest("/api/admin/contacts/rep-contact/assign", {
    sessionToken, csrfToken, method: "POST",
    body: { userId: "synthetic-next-rep", leadSourceTier: "tier1", reason: "owner_review" },
  }), env(db));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, contactId: "rep-contact", assignedUserId: "synthetic-next-rep", leadSourceTier: "tier1",
  });
  assert.equal(db.contacts.find(row => row.id === "rep-contact").assigned, "synthetic-next-rep");
  assert.equal(db.contacts.find(row => row.id === "rep-contact").tier, "tier1");
  assert.equal(db.assignmentHistory.length, 1);
  assert.equal(db.assignmentHistory[0][6], "owner_review");
  assert.equal(db.audits.length, 1);
});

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
  assert.equal(db.activities[0].summary, "");
  const activityVault = db.vaultWrites.find(row => row[1] === "activity");
  assert.ok(activityVault);
  assert.doesNotMatch(activityVault[3], /Discussed website brief|Send a proposal/u);
  assert.equal(await decryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "activity", entityId: activityVault[2] }, activityVault[3]), JSON.stringify({ summary: "Discussed website brief", outcome: "Send a proposal" }));
  assert.equal(db.audits.length, 1);
  const history = await worker.fetch(writeRequest("/api/activities?contactId=rep-contact", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(history.status, 200);
  const historyBody = await history.json();
  assert.equal(historyBody.activities[0].summary, "Discussed website brief");
  assert.equal(historyBody.activities[0].outcome, "Send a proposal");
  assert.equal(Object.hasOwn(historyBody.activities[0], "ciphertext"), false);
});

test("consultant cannot log outreach on a lead the owner has not cleared", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  db.contacts.find(x => x.id === "rep-contact").outreachCleared = 0;
  const response = await worker.fetch(writeRequest("/api/contacts/rep-contact/activities", {
    sessionToken, csrfToken, body: { eventType: "message", channel: "whatsapp", direction: "outbound", summary: "Sent intro", outcome: "" },
  }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.activities.length, 0);
});

test("contact listing decrypts only assigned vault rows and fails closed on missing ciphertext", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const request = writeRequest("/api/contacts", { sessionToken, csrfToken, method: "GET", body: undefined });
  let response = await worker.fetch(request, env(db));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.contacts.length, 1);
  assert.equal(body.contacts[0].email, "rep-contact@example.test");
  assert.equal(body.contacts[0].business_name, "Synthetic Business");
  assert.equal(Object.hasOwn(body.contacts[0], "ciphertext"), false);
  const query = db.calls.find(call => call.kind === "all" && call.sql.includes("FROM crm_contacts c"));
  assert.ok(query);
  assert.doesNotMatch(query.sql, /c\.email|c\.phone|c\.business_name/u);
  assert.match(query.sql, /assigned_user_id=\?/u);

  db.contactVaults.delete("rep-contact");
  response = await worker.fetch(request, env(db));
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /rep-contact@example\.test/u);
});

test("contact listing paginates by immutable creation timestamp and id without exposing unassigned contacts", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  db.contacts = [];
  db.contactVaults.clear();
  for (let index = 0; index < 105; index += 1) {
    const id = `contact-${String(index).padStart(3, "0")}`;
    db.contacts.push({ tenant: "straight-up-digital", id, assigned: "synthetic-rep", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
    db.contactVaults.set(id, await encryptedContact(id, {
      businessName: `Synthetic ${index}`, firstName: "Sample", surname: "Contact", email: `${id}@example.test`, phone: "",
      location: "", town: "", websiteUrl: "", sector: "", notes: "",
    }));
  }
  const hiddenId = "unassigned-contact";
  db.contacts.push({ tenant: "straight-up-digital", id: hiddenId, assigned: "other-rep", updatedAt: "2026-01-01T00:00:00.000Z" });
  db.contactVaults.set(hiddenId, await encryptedContact(hiddenId, {
    businessName: "Hidden Synthetic Lead", firstName: "Other", surname: "Rep", email: "hidden@example.test", phone: "",
    location: "", town: "", websiteUrl: "", sector: "", notes: "",
  }));

  const firstResponse = await worker.fetch(writeRequest("/api/contacts", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(firstResponse.status, 200);
  const firstPage = await firstResponse.json();
  assert.equal(firstPage.contacts.length, 100);
  assert.equal(typeof firstPage.nextCursor, "string");
  assert.ok(firstPage.contacts.every(contact => contact.id !== hiddenId));

  db.contacts.find(contact => contact.id === "contact-002").updatedAt = "2026-02-01T00:00:00.000Z";
  const secondResponse = await worker.fetch(writeRequest(`/api/contacts?cursor=${encodeURIComponent(firstPage.nextCursor)}`, {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(secondResponse.status, 200);
  const secondPage = await secondResponse.json();
  assert.equal(secondPage.contacts.length, 5);
  assert.equal(secondPage.nextCursor, null);
  const allIds = [...firstPage.contacts, ...secondPage.contacts].map(contact => contact.id);
  assert.equal(new Set(allIds).size, 105);
  assert.equal(allIds.includes(hiddenId), false);
  assert.ok(secondPage.contacts.some(contact => contact.id === "contact-002"));

  const invalidCursor = await worker.fetch(writeRequest("/api/contacts?cursor=invalid", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(invalidCursor.status, 400);
});

test("owner contact pagination remains tenant-wide", async () => {
  const { db, sessionToken, csrfToken } = await seed("owner");
  for (let index = 0; index < 100; index += 1) {
    const id = `owner-contact-${String(index).padStart(3, "0")}`;
    db.contacts.push({ tenant: "straight-up-digital", id, assigned: index % 2 ? "synthetic-rep" : "other-rep", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
    db.contactVaults.set(id, await encryptedContact(id, {
      businessName: `Synthetic ${index}`, firstName: "Sample", surname: "Contact", email: `${id}@example.test`, phone: "",
      location: "", town: "", websiteUrl: "", sector: "", notes: "",
    }));
  }
  const response = await worker.fetch(writeRequest("/api/contacts", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.contacts.length, 100);
  assert.equal(typeof page.nextCursor, "string");
  const query = db.calls.find(call => call.kind === "all" && call.sql.includes("FROM crm_contacts c"));
  assert.ok(query);
  assert.doesNotMatch(query.sql, /assigned_user_id=\?/u);
  const secondResponse = await worker.fetch(writeRequest(`/api/contacts?cursor=${encodeURIComponent(page.nextCursor)}`, {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(secondResponse.status, 200);
  const secondPage = await secondResponse.json();
  assert.equal(secondPage.contacts.length, 2);
  assert.equal(secondPage.nextCursor, null);
  assert.ok(secondPage.contacts.some(contact => contact.id === "other-contact"));
});

test("dashboard pipeline values are tenant-wide for owners and assignment-scoped for consultants", async () => {
  const ownerSession = await seed("owner");
  Object.assign(ownerSession.db.contacts[0], { pipelineStage: "quoted", quoteAmountCents: 100000 });
  Object.assign(ownerSession.db.contacts[1], { pipelineStage: "live", quoteAmountCents: 200000, monthlyFeeCents: 15000 });
  const ownerResponse = await worker.fetch(writeRequest("/api/dashboard", {
    sessionToken: ownerSession.sessionToken, csrfToken: ownerSession.csrfToken, method: "GET", body: undefined,
  }), env(ownerSession.db));
  assert.equal(ownerResponse.status, 200);
  const ownerBody = await ownerResponse.json();
  assert.deepEqual(ownerBody.pipeline, {
    stages: { new: 0, contacted: 0, quoted: 1, accepted: 0, live: 1, lost: 0 },
    leadCount: 2, wonCount: 1, conversionPercent: 50,
    unweightedPipelineCents: 300000, weightedPipelineCents: 235000, monthlyLiveCents: 15000,
  });

  const repSession = await seed("consultant");
  Object.assign(repSession.db.contacts[0], { pipelineStage: "quoted", quoteAmountCents: 100000 });
  Object.assign(repSession.db.contacts[1], { pipelineStage: "live", quoteAmountCents: 200000, monthlyFeeCents: 15000 });
  const repResponse = await worker.fetch(writeRequest("/api/dashboard", {
    sessionToken: repSession.sessionToken, csrfToken: repSession.csrfToken, method: "GET", body: undefined,
  }), env(repSession.db));
  assert.equal(repResponse.status, 200);
  const repBody = await repResponse.json();
  assert.equal(repBody.pipeline.leadCount, 1);
  assert.equal(repBody.pipeline.wonCount, 0);
  assert.equal(repBody.pipeline.weightedPipelineCents, 35000);
  const repQuery = repSession.db.calls.find(call => call.kind === "all" && call.sql.includes("GROUP BY pipeline_stage"));
  assert.ok(repQuery);
  assert.match(repQuery.sql, /assigned_user_id=\?/u);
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
  assert.doesNotMatch(db.updates[0].sql, /notes\s*=/u);
  const contactVault = db.vaultWrites.find(row => row[1] === "contact");
  assert.ok(contactVault);
  assert.doesNotMatch(contactVault[3], /Synthetic note/u);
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
  assert.deepEqual(await response.json(), { commissions: [{ id: "synthetic-commission", agreement_reference: "", payment_reference: "", notes: "" }] });
  const query = db.calls.find(call => call.kind === "all" && call.sql.includes("FROM crm_commissions c"));
  assert.ok(query);
  assert.match(query.sql, /c\.user_id=\?/u);
  assert.match(query.sql, /EXISTS \(SELECT 1 FROM crm_commission_agreements/u);
  assert.match(query.sql, /a\.user_id=c\.user_id/u);
  assert.match(query.sql, /a\.verified_at<>''/u);
  assert.match(query.sql, /a\.agreement_version=c\.agreement_version/u);
  assert.deepEqual(query.values, ["straight-up-digital", "synthetic-rep"]);
});

test("admin role cannot read the tenant-wide commission ledger", async () => {
  const { db, sessionToken, csrfToken } = await seed("admin");
  const response = await worker.fetch(writeRequest("/api/commissions", {
    sessionToken, csrfToken, method: "GET", body: undefined,
  }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.calls.some(call => call.kind === "all" && call.sql.includes("FROM crm_commissions c")), false);
});

test("production PII release gate blocks CRM workflows without touching D1 and preserves health", async () => {
  const { db } = await seed();
  const productionEnv = { ...env(db), APP_ENV: "production", CRM_PII_RELEASE_READY: "false" };
  for (const [path, method] of [
    ["/api/login", "POST"],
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

test("an assigned rep can correct contact details, and they stay inside the encrypted vault", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(writeRequest("/api/contacts/rep-contact", {
    sessionToken, csrfToken, method: "PATCH", body: { businessName: "Corrected Plumbing", town: "Kenton-on-Sea", phone: "+27 82 555 0199" },
  }), env(db));
  assert.equal(response.status, 200, await response.clone().text());
  const contactVault = db.vaultWrites.find(row => row[1] === "contact");
  assert.ok(contactVault, "vault record rewritten");
  assert.doesNotMatch(JSON.stringify(db.calls.map(call => call.sql + JSON.stringify(call.values || []))), /Corrected Plumbing|0199/u, "no plaintext in SQL");
});

test("contact detail edits reject a bad phone, a bad email and a blank business name", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  for (const body of [{ phone: "123" }, { email: "not-an-email" }, { businessName: " " }]) {
    const response = await worker.fetch(writeRequest("/api/contacts/rep-contact", { sessionToken, csrfToken, method: "PATCH", body }), env(db));
    assert.equal(response.status, 400);
  }
});

test("a person on the opt-out list cannot be added as a lead", async () => {
  const { db, sessionToken, csrfToken } = await seed("owner");
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); if (/FROM crm_suppression_hashes/u.test(sql)) { const bind = st.bind.bind(st); st.bind = (...a) => { bind(...a); st.first = async () => ({ x: 1 }); return st; }; } return st; };
  const response = await worker.fetch(writeRequest("/api/contacts", {
    sessionToken, csrfToken, method: "POST", body: { businessName: "Opted Out Plumbing", email: "stop@example.test", phone: "021 555 0111" },
  }), env(db));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /asked not to be contacted/u);
  assert.equal(db.contacts.length, 2, "no new contact row");
});
