import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptedUser, lookupEmailTokens, piiEnv } from "./crm-pii-test-helpers.mjs";
import { decryptPii } from "../shared/pii-vault.mts";

class FakeD1 {
  users = [];
  vault = [];
  auditEvents = [];
  loginAttempts = 0;
  sessions = [];

  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (sql.includes("SELECT attempts FROM crm_login_attempts")) return { attempts: db.loginAttempts };
        if (sql.includes("SELECT id FROM crm_users")) return db.users[0] ? { id: db.users[0].id } : null;
        if (sql.includes("FROM crm_users") && sql.includes("email_normalized")) {
          return db.users.find(user => values.slice(1).includes(user.email_normalized)) || null;
        }
        if (sql.includes("FROM crm_users") && sql.includes("id=?")) {
          return db.users.find(user => user.tenant_id === values[0] && user.id === values[1]) || null;
        }
        return null;
      },
      async run() {
        if (sql.includes("INSERT INTO crm_users")) {
          const emailNormalized = values[10];
          if (db.users.some(user => user.email_normalized === emailNormalized || (sql.includes("'owner'") && user.role === "owner"))) {
            return { success: true, meta: { changes: 0 } };
          }
          const owner = sql.includes("'owner'");
          const [tenant_id, id, email, full_name, password_salt, password_hash, password_iterations, password_scheme, created_at, updated_at] = values;
          db.users.push({ tenant_id, id, email, full_name, role: owner ? "owner" : "consultant", password_salt, password_hash, password_iterations, password_scheme: password_scheme || "scrypt_v1", active: owner ? 1 : 0, must_change_password: owner ? 0 : 1, created_at, updated_at, email_normalized: emailNormalized, commission_agreement_id: "" });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_pii_vault")) {
          db.vault.push(values);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_login_attempts")) {
          db.loginAttempts += 1;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("DELETE FROM crm_login_attempts")) {
          db.loginAttempts = 0;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_sessions")) {
          db.sessions.push(values);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_audit_events")) {
          if (sql.includes("SELECT") && !db.users.some(user => user.tenant_id === values.at(-2) && user.id === values.at(-1))) {
            return { success: true, meta: { changes: 0 } };
          }
          db.auditEvents.push(values);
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

function setupRequest({ origin = "https://crm.example.test", secret = "test-setup-secret-which-is-long-enough-123456", body = {} } = {}) {
  return new Request("https://crm.example.test/api/setup/complete", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "X-CRM-Setup-Secret": secret },
    body: JSON.stringify(body),
  });
}

function loginRequest({ email = "legacy@straightupdigital.co.za", password = "Legacy-Password-2026", body, extraHeaders = {} } = {}) {
  return new Request("https://crm.example.test/api/login", {
    method: "POST",
    headers: { Origin: "https://crm.example.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.17", ...extraHeaders },
    body: body ?? JSON.stringify({ email, password }),
  });
}

const env = (db, secret = "test-setup-secret-which-is-long-enough-123456") => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", CRM_OWNER_SETUP_SECRET: secret, ...piiEnv });
const ownerBody = { email: "Owner@StraightUpDigital.co.za", fullName: "Sinjin Owner", password: "Very-Secure-Test-Password-2026" };

async function result(db, request, secret) {
  const response = await worker.fetch(request, env(db, secret));
  return { response, body: await response.json() };
}

async function legacyUser(iterations = 310_000) {
  const salt = "1234567890abcdef1234567890abcdef";
  const id = "legacy-user-1", email = "legacy@straightupdigital.co.za";
  return {
    tenant_id: "straight-up-digital", id, email: await lookupEmailTokens(email).then(tokens => tokens[0]), full_name: "tokenized",
    role: "consultant", password_salt: salt, password_hash: "a".repeat(64), password_iterations: iterations, password_scheme: "pbkdf2_sha256",
    active: 1, must_change_password: 0, commission_agreement_id: "", email_normalized: await lookupEmailTokens(email).then(tokens => tokens[0]),
    ciphertext: await encryptedUser(id, email, "Synthetic Legacy User"),
  };
}

test("setup status reports only whether bootstrap is available, without exposing account details", async () => {
  const db = new FakeD1();
  const response = await worker.fetch(new Request("https://crm.example.test/api/setup/status"), env(db));
  assert.deepEqual(await response.json(), { complete: false, configured: true });
  assert.equal(db.users.length, 0);
});

test("first owner bootstrap requires the secret and a same-origin request", async () => {
  const db = new FakeD1();
  let r = await result(db, setupRequest({ secret: "wrong", body: ownerBody }));
  assert.equal(r.response.status, 403);
  r = await result(db, setupRequest({ origin: "https://attacker.example", body: ownerBody }));
  assert.equal(r.response.status, 403);
  assert.equal(db.users.length, 0);
});

test("first owner bootstrap validates password, hashes it, and atomically records a non-PII audit event", async () => {
  const db = new FakeD1();
  const r = await result(db, setupRequest({ body: ownerBody }));
  assert.equal(r.response.status, 201);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(db.users.length, 1);
  assert.notEqual(db.users[0].email, "owner@straightupdigital.co.za");
  assert.notEqual(db.users[0].email_normalized, "owner@straightupdigital.co.za");
  assert.equal(db.vault.length, 1);
  assert.equal(await decryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "user", entityId: db.vault[0][2] }, db.vault[0][3]), JSON.stringify({ email: "owner@straightupdigital.co.za", fullName: "Sinjin Owner" }));
  assert.equal(db.users[0].role, "owner");
  assert.equal(db.users[0].password_scheme, "scrypt_v1");
  assert.notEqual(db.users[0].password_hash, ownerBody.password);
  assert.equal(db.users[0].password_hash.length, 64);
  assert.equal(db.auditEvents.length, 1);
  assert.equal(JSON.stringify(db.auditEvents[0]).includes("owner@straightupdigital.co.za"), false);
});

test("owner bootstrap is available behind the closed production workflow gate only with its one-time secret", async () => {
  const db = new FakeD1();
  const productionEnv = {
    ...env(db), APP_ENV: "production", CRM_PII_RELEASE_READY: "false",
    CRM_OWNER_SETUP_SECRET: "test-setup-secret-which-is-long-enough-123456",
  };
  const bootstrap = await worker.fetch(setupRequest({ body: ownerBody }), productionEnv);
  assert.equal(bootstrap.status, 201);
  assert.equal(db.users.length, 1);
  const contacts = await worker.fetch(new Request("https://crm.example.test/api/contacts"), productionEnv);
  assert.equal(contacts.status, 503);
  assert.equal(db.users.length, 1);
});

test("owner bootstrap rejects weak credentials and a second owner", async () => {
  const db = new FakeD1();
  let r = await result(db, setupRequest({ body: { ...ownerBody, password: "short1" } }));
  assert.equal(r.response.status, 400);
  r = await result(db, setupRequest({ body: ownerBody }));
  assert.equal(r.response.status, 201);
  r = await result(db, setupRequest({ body: { ...ownerBody, email: "second@example.com" } }));
  assert.equal(r.response.status, 409);
  assert.equal(db.users.length, 1);
  assert.equal(db.auditEvents.length, 1);
});

test("owner bootstrap rejects oversized JSON when Content-Length is absent", async () => {
  const db = new FakeD1();
  const request = setupRequest({ body: { ...ownerBody, extra: "x".repeat(9000) } });
  const r = await result(db, request);
  assert.equal(r.response.status, 413);
  assert.equal(db.users.length, 0);
});

test("legacy PBKDF2 hashes above the Worker limit fail closed and require re-enrollment", async () => {
  const db = new FakeD1();
  const original = await legacyUser(310_000);
  db.users.push(original);
  const r = await result(db, loginRequest());
  assert.equal(r.response.status, 401);
  assert.equal(db.users[0].password_scheme, "pbkdf2_sha256");
  assert.equal(db.users[0].password_hash, original.password_hash);
  assert.equal(db.sessions.length, 0);
  assert.equal(db.loginAttempts, 1);
});

test("login rejects oversized JSON when Content-Length is absent", async () => {
  const db = new FakeD1();
  const r = await result(db, loginRequest({ body: `{"email":"a@b.co","password":"${"x".repeat(9000)}"}` }));
  assert.equal(r.response.status, 413);
  assert.equal(db.users.length, 0);
});
