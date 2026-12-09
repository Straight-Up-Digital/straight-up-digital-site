import test from "node:test";
import assert from "node:assert/strict";
import { suppressionApi, isSuppressed } from "../crm-worker/src/suppression.ts";

const piiEnv = {
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ testenc: Buffer.alloc(32, 31).toString("base64url") }),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "testenc",
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify({ testlookup: Buffer.alloc(32, 32).toString("base64url") }),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: "testlookup",
};
function fakeDb() {
  const rows = []; let next = 1;
  const make = (sql) => { let v = []; const st = {
    bind(...a) { v = a; return st; },
    async first() { if (/FROM crm_suppression_hashes WHERE tenant_id=\? AND identity_hash/u.test(sql)) return rows.find((r) => r.hash === v[1]) ? { x: 1 } : null; if (/COUNT/u.test(sql)) return { n: rows.length }; return null; },
    async all() { return { results: rows.map((r) => ({ id: r.id, identity_type: r.type, reason: r.reason, created_at: r.at })) }; },
    async run() { if (/INSERT OR IGNORE INTO crm_suppression_hashes/u.test(sql) && !rows.find((r) => r.hash === v[1])) rows.push({ id: next++, hash: v[1], type: v[2], reason: v[3], at: v[4] }); if (/DELETE FROM crm_suppression_hashes/u.test(sql)) { const i = rows.findIndex((r) => r.id === v[1]); if (i >= 0) rows.splice(i, 1); } return { success: true, meta: { changes: 1 } }; },
  }; return st; };
  return { rows, prepare: make, async batch(list) { for (const s of list) await s.run(); return list.map(() => ({ meta: { changes: 1 } })); } };
}
const req = (method, body) => new Request("https://crm.test/api/admin/suppression", { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const owner = { user: { id: "o", role: "owner" } };

test("an opted-out email or phone is recognised in any case or format, and others are not", async () => {
  const db = fakeDb(); const env = { CRM_DB: db, ...piiEnv };
  const r = await suppressionApi(req("POST", { email: "Ada@Example.co.za", reason: "opted_out" }), "/api/admin/suppression", "POST", owner, env);
  assert.equal(r.status, 201);
  await suppressionApi(req("POST", { phone: "082 123 4567" }), "/api/admin/suppression", "POST", owner, env);
  assert.equal(await isSuppressed(env, { email: "ada@example.co.za" }), true);
  assert.equal(await isSuppressed(env, { phone: "082 123 4567" }), true);
  assert.equal(await isSuppressed(env, { email: "someone@else.co.za", phone: "083 999 0000" }), false);
});

test("the list stores only hashes, never the email or number", async () => {
  const db = fakeDb(); const env = { CRM_DB: db, ...piiEnv };
  await suppressionApi(req("POST", { email: "private@example.co.za" }), "/api/admin/suppression", "POST", owner, env);
  assert.ok(!JSON.stringify(db.rows).includes("private@example"));
  const list = await (await suppressionApi(req("GET"), "/api/admin/suppression", "GET", owner, env)).json();
  assert.equal(list.total, 1);
  assert.ok(!JSON.stringify(list).includes("private@example"));
});

test("reps cannot read or change the list, bad entries are refused, and removal works", async () => {
  const db = fakeDb(); const env = { CRM_DB: db, ...piiEnv };
  const rep = { user: { id: "r", role: "consultant" } };
  assert.equal((await suppressionApi(req("GET"), "/api/admin/suppression", "GET", rep, env)).status, 403);
  assert.equal((await suppressionApi(req("POST", { reason: "x" }), "/api/admin/suppression", "POST", owner, env)).status, 400);
  assert.equal((await suppressionApi(req("POST", { phone: "12" }), "/api/admin/suppression", "POST", owner, env)).status, 400);
  await suppressionApi(req("POST", { email: "a@b.co.za" }), "/api/admin/suppression", "POST", owner, env);
  const id = db.rows[0].id;
  assert.equal((await suppressionApi(req("DELETE"), `/api/admin/suppression/${id}`, "DELETE", owner, env)).status, 200);
  assert.equal(await isSuppressed(env, { email: "a@b.co.za" }), false);
});
