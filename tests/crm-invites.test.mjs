import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../crm-worker/src/index.ts";
import { activeEmailToken, encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";

const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class InviteD1 {
  users = [];
  vault = [];
  tokens = [];
  audits = [];
  queries = [];
  sessions = [];
  sessionRow;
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
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) return db.sessionRow;
        if (sql.includes("SELECT id FROM crm_users WHERE tenant_id=? AND id=?")) {
          const user = db.users.find(x => x.tenant === values[0] && x.id === values[1] && x.role === "consultant");
          return user ? { id: user.id } : null;
        }
        if (sql.includes("FROM crm_users") && sql.includes("email_normalized")) {
          const user = db.users.find(x => x.tenant === values[0] && values.slice(1).includes(x.email_normalized));
          return user ? { tenant_id: user.tenant, id: user.id, email: user.email, full_name: user.fullName, role: user.role,
            password_salt: user.salt, password_hash: user.hash, password_iterations: user.iterations, password_scheme: user.scheme,
            active: user.active, must_change_password: user.mustChange, commission_agreement_id: user.commission_agreement_id, ciphertext: user.ciphertext } : null;
        }
        if (sql.includes("FROM crm_password_setup_tokens t JOIN crm_users")) {
          const token = db.tokens.find(x => x.tenant === values[0] && x.hash === values[1]);
          if (!token) return null;
          const user = db.users.find(x => x.id === token.userId);
          return user ? { user_id: user.id, purpose: token.purpose, expires_at: token.expiresAt, used_at: token.usedAt, active: user.active, role: user.role } : null;
        }
        return null;
      },
      async all() {
        db.queries.push({ sql, values: [...values] });
        if (sql.includes("FROM crm_users u")) return { results: db.users.map(x => ({
          id: x.id, role: x.role, active: x.active, commission_agreement_id: x.commission_agreement_id || "", ciphertext: x.ciphertext,
        })) };
        if (sql.includes("FROM crm_users")) return { results: db.users.map(x => ({ id: x.id, email: x.email, full_name: x.fullName, role: x.role, active: x.active, commission_agreement_id: x.commission_agreement_id || "" })) };
        return { results: [] };
      },
      async run() {
        if (sql.includes("UPDATE crm_users SET active=0")) {
          const [updatedAt, tenant, id] = values;
          const user = db.users.find(x => x.tenant === tenant && x.id === id && x.role === "consultant");
          if (!user) return { success: true, meta: { changes: 0 } };
          Object.assign(user, { active: 0, mustChange: 1, updatedAt });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("DELETE FROM crm_sessions")) {
          const [tenant, userId] = values;
          db.sessions = db.sessions.filter(x => !(x.tenant === tenant && x.user_id === userId));
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("DELETE FROM crm_password_setup_tokens")) {
          const [tenant, userId] = values;
          db.tokens = db.tokens.filter(x => !(x.tenant === tenant && x.userId === userId && !x.usedAt));
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_users")) {
          if (db.users.some(x => x.email_normalized === values[9])) throw new Error("UNIQUE constraint failed: crm_users.email_normalized");
          const [tenant, id, email, fullName, salt, hash, iterations, createdAt, updatedAt, email_normalized, createdBy] = values;
          db.users.push({ tenant, id, email, fullName, role: "consultant", salt, hash, iterations, scheme: "scrypt_v1", active: 0, mustChange: 1, createdAt, updatedAt, email_normalized, commission_agreement_id: "", createdBy });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_pii_vault")) {
          db.vault.push(values);
          const user = db.users.find(x => x.tenant === values[0] && x.id === values[2]);
          if (user) user.ciphertext = values[3];
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_password_setup_tokens")) {
          const [tenant, hash, userId, createdBy, createdAt, expiresAt] = values;
          const purpose = sql.includes("'reset'") ? "reset" : "invite";
          db.tokens.push({ tenant, hash, userId, purpose, createdBy, createdAt, expiresAt, usedAt: "" });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE crm_password_setup_tokens")) {
          const [usedAt, tenant, hash, purpose, nowSeconds] = values;
          const token = db.tokens.find(x => x.tenant === tenant && x.hash === hash && x.purpose === purpose && !x.usedAt && x.expiresAt > nowSeconds);
          if (!token) return { success: true, meta: { changes: 0 } };
          token.usedAt = usedAt;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE crm_users SET password_salt")) {
          const [salt, hash, iterations, updatedAt, tenant, id, tokenTenant, tokenHash, purpose, usedAt] = values;
          const user = db.users.find(x => x.tenant === tenant && x.id === id && x.role === "consultant" && x.active === 0);
          const token = db.tokens.find(x => x.tenant === tokenTenant && x.hash === tokenHash && x.purpose === purpose && x.usedAt === usedAt);
          if (!user || !token) return { success: true, meta: { changes: 0 } };
          Object.assign(user, { salt, hash, iterations, scheme: "scrypt_v1", updatedAt, active: 1, mustChange: 0 });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO crm_audit_events")) { db.audits.push(values); return { success: true, meta: { changes: 1 } }; }
        return { success: true, meta: { changes: 1 } };
      },
    };
  }
  async batch(statements) {
    const out = [];
    for (const statement of statements) out.push(await statement.run());
    return out;
  }
}

async function seeded(role = "owner") {
  const db = new InviteD1();
  const sessionToken = "synthetic-session-token-1234567890";
  const csrfToken = "synthetic-csrf-token-12345678901234567890";
  db.sessionRow = {
    token_hash: await sha(sessionToken), csrf_hash: await sha(csrfToken), user_id: "synthetic-owner",
    email: "owner@example.test", full_name: "Synthetic Owner", role, active: 1, commission_agreement_id: "",
    ciphertext: await encryptedUser("synthetic-owner", "owner@example.test", "Synthetic Owner"),
  };
  return { db, sessionToken, csrfToken };
}
function ownerPost(path, { sessionToken, csrfToken, body }) {
  return new Request(`https://crm.example.test${path}`, {
    method: "POST",
    headers: {
      Origin: "https://crm.example.test", "Content-Type": "application/json",
      Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`, "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}
function publicPost(path, body) {
  return new Request(`https://crm.example.test${path}`, {
    method: "POST", headers: { Origin: "https://crm.example.test", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}
async function syntheticConsultant(id = "synthetic-rep") {
  return { tenant: "straight-up-digital", id, email: "rep@example.test", fullName: "tokenized", role: "consultant",
    salt: "1234567890abcdef1234567890abcdef", hash: "a".repeat(64), iterations: 310_000, scheme: "pbkdf2_sha256",
    active: 1, mustChange: 0, email_normalized: await activeEmailToken("rep@example.test"), commission_agreement_id: "",
    ciphertext: await encryptedUser(id, "rep@example.test", "Synthetic Rep") };
}
const env = db => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv });

test("only the owner can invite a consultant; account stays inactive and gets no default agreement", async () => {
  const { db, sessionToken, csrfToken } = await seeded("consultant");
  const request = ownerPost("/api/admin/users/invite", { sessionToken, csrfToken, body: { email: "rep@example.test", fullName: "Synthetic Rep" } });
  const response = await worker.fetch(request, env(db));
  assert.equal(response.status, 403);
  assert.equal(db.users.length, 0);
});

test("owner invitation stores only a hash, returns a fragment link once, and creates an inactive consultant without rates", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const request = ownerPost("/api/admin/users/invite", { sessionToken, csrfToken, body: { email: "Rep@Example.test", fullName: "Synthetic Rep" } });
  const response = await worker.fetch(request, env(db));
  const body = await response.json();
  assert.equal(response.status, 201);
  const link = new URL(body.setupUrl);
  assert.equal(link.pathname, "/password-setup.html");
  assert.equal(link.search, "");
  const rawToken = new URLSearchParams(link.hash.slice(1)).get("token");
  assert.ok(rawToken);
  assert.equal(db.tokens.length, 1);
  assert.equal(db.tokens[0].hash, await sha(rawToken));
  assert.notEqual(db.tokens[0].hash, rawToken);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0].role, "consultant");
  assert.equal(db.users[0].active, 0);
  assert.notEqual(db.users[0].email, "rep@example.test");
  assert.notEqual(db.users[0].fullName, "Synthetic Rep");
  assert.equal(db.users[0].commission_agreement_id, "");
  assert.equal(db.audits.length, 1);
  const roster = await worker.fetch(new Request("https://crm.example.test/api/users", {
    headers: { Cookie: `__Host-sud-crm=${sessionToken}` },
  }), env(db));
  assert.equal(roster.status, 200);
  const users = await roster.json();
  assert.equal(users.users[0].email, "rep@example.test");
  assert.equal(users.users[0].full_name, "Synthetic Rep");
  assert.doesNotMatch(db.queries.at(-1).sql, /u\.email|u\.full_name/u);
});

test("invite token activates the representative once with a strong password; replay is rejected", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const invite = await worker.fetch(ownerPost("/api/admin/users/invite", { sessionToken, csrfToken, body: { email: "rep@example.test", fullName: "Synthetic Rep" } }), env(db));
  const link = new URL((await invite.json()).setupUrl);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const password = "Synthetic-Representative-Password-2026";
  let response = await worker.fetch(publicPost("/api/setup/password", { token, password }), env(db));
  assert.equal(response.status, 200);
  assert.equal(db.users[0].active, 1);
  assert.equal(db.users[0].mustChange, 0);
  assert.equal(db.users[0].scheme, "scrypt_v1");
  assert.notEqual(db.users[0].hash, "");
  assert.equal(db.tokens[0].usedAt !== "", true);
  const login = await worker.fetch(publicPost("/api/login", { email: "rep@example.test", password }), env(db));
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie") || "", /__Host-sud-crm=/u);
  response = await worker.fetch(publicPost("/api/setup/password", { token, password }), env(db));
  assert.equal(response.status, 400);
});

test("expired invitation links cannot activate the inactive account", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const invite = await worker.fetch(ownerPost("/api/admin/users/invite", { sessionToken, csrfToken, body: { email: "rep@example.test", fullName: "Synthetic Rep" } }), env(db));
  const link = new URL((await invite.json()).setupUrl);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  db.tokens[0].expiresAt = Math.floor(Date.now() / 1000) - 1;
  const response = await worker.fetch(publicPost("/api/setup/password", { token, password: "Synthetic-Representative-Password-2026" }), env(db));
  assert.equal(response.status, 400);
  assert.equal(db.users[0].active, 0);
  assert.equal(db.tokens[0].usedAt, "");
});

test("only an owner can reset a consultant password", async () => {
  const { db, sessionToken, csrfToken } = await seeded("consultant");
  db.users.push(await syntheticConsultant());
  const response = await worker.fetch(ownerPost("/api/admin/users/reset", { sessionToken, csrfToken, body: { userId: "synthetic-rep" } }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.users[0].active, 1);
  assert.equal(db.tokens.length, 0);
});

test("owner reset deactivates the consultant, revokes sessions, and stores only a hashed one-use reset token", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const consultant = await syntheticConsultant();
  db.users.push(consultant);
  db.sessions.push({ tenant: consultant.tenant, user_id: consultant.id }, { tenant: consultant.tenant, user_id: "another-user" });
  const response = await worker.fetch(ownerPost("/api/admin/users/reset", { sessionToken, csrfToken, body: { userId: consultant.id } }), env(db));
  const body = await response.json();
  assert.equal(response.status, 201);
  const link = new URL(body.setupUrl);
  assert.equal(link.pathname, "/password-setup.html");
  const rawToken = new URLSearchParams(link.hash.slice(1)).get("token");
  assert.ok(rawToken);
  assert.equal(db.users[0].active, 0);
  assert.equal(db.users[0].mustChange, 1);
  assert.deepEqual(db.sessions.map(x => x.user_id), ["another-user"]);
  assert.equal(db.tokens.length, 1);
  assert.equal(db.tokens[0].purpose, "reset");
  assert.equal(db.tokens[0].hash, await sha(rawToken));
  assert.notEqual(db.tokens[0].hash, rawToken);
  assert.equal(JSON.stringify(db.audits).includes(rawToken), false);
  assert.equal(JSON.stringify(db.audits).includes(consultant.email), false);
});

test("reset token enrolls a new scrypt password once, permits login, and rejects replay", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const consultant = await syntheticConsultant();
  db.users.push(consultant);
  const reset = await worker.fetch(ownerPost("/api/admin/users/reset", { sessionToken, csrfToken, body: { userId: consultant.id } }), env(db));
  assert.equal(reset.status, 201);
  const link = new URL((await reset.json()).setupUrl);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const password = "Synthetic-New-Representative-Password-2026";
  let response = await worker.fetch(publicPost("/api/setup/password", { token, password }), env(db));
  assert.equal(response.status, 200);
  assert.equal(db.users[0].active, 1);
  assert.equal(db.users[0].mustChange, 0);
  assert.equal(db.users[0].scheme, "scrypt_v1");
  assert.equal(db.tokens[0].usedAt !== "", true);
  response = await worker.fetch(publicPost("/api/login", { email: consultant.email, password }), env(db));
  assert.equal(response.status, 200);
  response = await worker.fetch(publicPost("/api/setup/password", { token, password }), env(db));
  assert.equal(response.status, 400);
});

test("expired password-reset token cannot reactivate the consultant", async () => {
  const { db, sessionToken, csrfToken } = await seeded();
  const consultant = await syntheticConsultant();
  db.users.push(consultant);
  const reset = await worker.fetch(ownerPost("/api/admin/users/reset", { sessionToken, csrfToken, body: { userId: consultant.id } }), env(db));
  assert.equal(reset.status, 201);
  const link = new URL((await reset.json()).setupUrl);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  db.tokens[0].expiresAt = Math.floor(Date.now() / 1000) - 1;
  const response = await worker.fetch(publicPost("/api/setup/password", { token, password: "Synthetic-New-Representative-Password-2026" }), env(db));
  assert.equal(response.status, 400);
  assert.equal(db.users[0].active, 0);
  assert.equal(db.tokens[0].usedAt, "");
});

test("owner Team Access reset UI confirms deactivation and exposes a one-time link safely", () => {
  const page = readFileSync(new URL("../crm-worker/public/index.html", import.meta.url), "utf8");
  const appScript = readFileSync(new URL("../crm-worker/public/app-main.js", import.meta.url), "utf8");
  const html = page + appScript;
  assert.match(html, /window\.confirm\(/u);
  assert.match(html, /api\('\/admin\/users\/reset'/u);
  assert.match(html, /revokes its active sessions/u);
  assert.match(html, /cannot be retrieved after leaving this screen/u);
  assert.match(html, /invalidates any earlier unused reset link/u);
  // The page has no inline scripts any more (the CSP blocks them); the app script is a separate file that must parse.
  const inlineScripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)]
    .filter(([, attributes]) => !/\bsrc\s*=/iu.test(attributes)).map(([, source]) => source);
  assert.equal(inlineScripts.length, 0);
  assert.doesNotThrow(() => new Function(appScript));
});

test("consultants cannot access organization users or admin audit and data queries stay assigned-user scoped", async () => {
  const { db, sessionToken, csrfToken } = await seeded("consultant");
  const cookie = `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`;
  let response = await worker.fetch(new Request("https://crm.example.test/api/users", { headers: { Cookie: cookie } }), env(db));
  assert.equal(response.status, 403);
  response = await worker.fetch(new Request("https://crm.example.test/api/admin/audit", { headers: { Cookie: cookie } }), env(db));
  assert.equal(response.status, 403);
  response = await worker.fetch(new Request("https://crm.example.test/api/contacts", { headers: { Cookie: cookie } }), env(db));
  assert.equal(response.status, 200);
  assert.match(db.queries.at(-1).sql, /assigned_user_id=\?/u);
  assert.equal(db.queries.at(-1).values[1], "synthetic-owner");
  response = await worker.fetch(new Request("https://crm.example.test/api/commissions", { headers: { Cookie: cookie } }), env(db));
  assert.equal(response.status, 200);
  assert.match(db.queries.at(-1).sql, /user_id=\?/u);
  assert.equal(db.queries.at(-1).values[1], "synthetic-owner");
});

test("mutations reject missing sessions, missing CSRF tokens, and cross-origin requests", async () => {
  const path = "https://crm.example.test/api/admin/users/invite";
  const body = JSON.stringify({ email: "rep@example.test", fullName: "Synthetic Rep" });
  const { db, sessionToken, csrfToken } = await seeded();
  let response = await worker.fetch(new Request(path, { method: "POST", headers: { Origin: "https://crm.example.test", "Content-Type": "application/json" }, body }), env(db));
  assert.equal(response.status, 401);
  response = await worker.fetch(new Request(path, { method: "POST", headers: { Origin: "https://crm.example.test", "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}` }, body }), env(db));
  assert.equal(response.status, 403);
  response = await worker.fetch(new Request(path, { method: "POST", headers: { Origin: "https://attacker.example", "Content-Type": "application/json", Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`, "X-CSRF-Token": csrfToken }, body }), env(db));
  assert.equal(response.status, 403);
  assert.equal(db.users.length, 0);
});
