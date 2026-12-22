import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { templatesApi } from "../crm-worker/src/templates.ts";

class FakeDb {
  rows = [{ id: "whatsapp_audit", name: "WhatsApp: first message", channel: "whatsapp", subject: "", body: "{greeting}, hi {business}", sort_order: 10, is_default: 1 }];
  audits = [];
  prepare(sql) {
    const db = this; let v = [];
    return {
      sql, bind(...a) { assert.equal((sql.match(/\?/gu) || []).length, a.length, sql); v = a; return this; },
      async all() { return { results: db.rows }; },
      async first() { return { n: db.rows.length }; },
      run: async () => ({ meta: { changes: 1 } }),
      get values() { return v; },
    };
  }
  async batch(stmts) {
    return stmts.map(s => {
      if (s.sql.includes("INSERT INTO crm_message_templates")) { this.rows.push({ id: s.values[1], name: s.values[2], channel: s.values[3], subject: s.values[4], body: s.values[5], is_default: 0 }); return { meta: { changes: 1 } }; }
      if (s.sql.includes("UPDATE crm_message_templates")) return { meta: { changes: this.rows.some(r => r.id === s.values.at(-1)) ? 1 : 0 } };
      if (s.sql.startsWith("DELETE")) { const i = this.rows.findIndex(r => r.id === s.values[1] && !r.is_default); if (i < 0) return { meta: { changes: 0 } }; this.rows.splice(i, 1); return { meta: { changes: 1 } }; }
      this.audits.push(s.values); return { meta: { changes: 1 } };
    });
  }
}
const req = (method, body) => new Request("https://x/api/templates", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const call = (db, role, method, path, body) => templatesApi(req(method, body), path, method, { user: { id: "u1", role } }, { CRM_DB: db });

test("every role can read templates", async () => {
  for (const role of ["owner", "admin", "consultant"]) {
    const res = await call(new FakeDb(), role, "GET", "/api/templates");
    assert.equal(res.status, 200);
    assert.equal((await res.json()).templates.length, 1);
  }
});

test("only owner and admin can write; consultants get 403", async () => {
  const good = { name: "Follow up", channel: "whatsapp", body: "{greeting}, checking in about {business}" };
  assert.equal((await call(new FakeDb(), "consultant", "POST", "/api/templates", good)).status, 403);
  assert.equal((await call(new FakeDb(), "consultant", "PATCH", "/api/templates/whatsapp_audit", { body: "hello there" })).status, 403);
  const db = new FakeDb();
  assert.equal((await call(db, "admin", "POST", "/api/templates", good)).status, 201);
  assert.equal(db.rows.length, 2);
  assert.equal(db.audits.length, 1);
});

test("rejects unknown placeholders, bad channels and extra fields", async () => {
  const db = new FakeDb();
  assert.equal((await call(db, "owner", "POST", "/api/templates", { name: "Bad", channel: "whatsapp", body: "Hi {phone_number}" })).status, 400);
  assert.equal((await call(db, "owner", "POST", "/api/templates", { name: "Bad", channel: "sms", body: "Hi there" })).status, 400);
  assert.equal((await call(db, "owner", "POST", "/api/templates", { name: "Bad", channel: "email", body: "Hi there", extra: 1 })).status, 400);
  assert.equal(db.rows.length, 1);
});

test("standard templates cannot be deleted, custom ones can by the owner only", async () => {
  const db = new FakeDb();
  assert.equal((await call(db, "owner", "DELETE", "/api/templates/whatsapp_audit")).status, 404);
  const created = await (await call(db, "admin", "POST", "/api/templates", { name: "Mine", channel: "email", subject: "Hi", body: "Hello {first_name}" })).json();
  assert.equal((await call(db, "admin", "DELETE", `/api/templates/${created.id}`)).status, 403);
  assert.equal((await call(db, "owner", "DELETE", `/api/templates/${created.id}`)).status, 200);
});

test("migration seeds the standard templates and the page wires the leads module", () => {
  const sql = readFileSync(new URL("../crm-worker/migrations/0011_message_templates.sql", import.meta.url), "utf8");
  for (const id of ["whatsapp_audit", "email_audit", "whatsapp_followup", "whatsapp_followup2"]) assert.match(sql, new RegExp(`'${id}'`, "u"));
  assert.doesNotMatch(sql, /[\u2014\u2013]/u);
  const html = readFileSync(new URL("../crm-worker/public/index.html", import.meta.url), "utf8") + readFileSync(new URL("../crm-worker/public/app-main.js", import.meta.url), "utf8");
  assert.match(html, /\/leads-pro\.js/u);
  assert.match(html, /window\.renderLeadsPro/u);
});
