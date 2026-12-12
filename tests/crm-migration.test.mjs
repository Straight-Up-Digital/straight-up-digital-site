import test from "node:test";
import assert from "node:assert/strict";
import worker from "../crm-worker/src/index.ts";
import { encryptedUser, piiEnv } from "./crm-pii-test-helpers.mjs";
import { decryptPii } from "../shared/pii-vault.mts";

const hex = bytes => [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
const sha = async value => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

class MigrationD1 {
  contacts = new Map();
  vault = new Map();
  lookups = new Map();
  audits = new Map();
  runs = new Map();
  sessionRow;
  statements = [];

  prepare(sql) {
    const db = this;
    let values = [];
    return {
      sql,
      get values() { return [...values]; },
      bind(...args) {
        values = args;
        assert.equal((sql.match(/\?/gu) || []).length, args.length, `SQL bind count mismatch: ${sql}`);
        return this;
      },
      async first() {
        db.statements.push({ sql, values: [...values] });
        if (sql.includes("FROM crm_sessions s JOIN crm_users")) return db.sessionRow;
        if (sql.includes("FROM crm_migration_runs WHERE id=?")) {
          const run = db.runs.get(values[0]);
          return run ? { source_sha256: run.sourceHash, status: run.status, counts_json: run.countsJson } : null;
        }
        if (sql.includes("FROM crm_migration_runs") && sql.includes("notes=?")) {
          const prior = [...db.runs.entries()].find(([id, run]) => id !== values[1] && run.note === values[0]);
          return prior ? { id: prior[0], source_sha256: prior[1].sourceHash } : null;
        }
        if (sql.includes("FROM crm_pii_lookup_hashes")) {
          const row = [...db.lookups.values()].find(item =>
            item.kind === values[1] && item.keyId === values[2] && item.digest === values[3] && item.entityId !== values[4]);
          return row ? { entity_id: row.entityId } : null;
        }
        if (sql.includes("SELECT COUNT(*) AS count FROM crm_contacts")) {
          return { count: [...db.contacts.keys()].filter(id => id.startsWith("legacy_contacts_")).length };
        }
        return null;
      },
      async run() {
        db.statements.push({ sql, values: [...values] });
        return db.execute(sql, values);
      },
    };
  }

  async execute(sql, values) {
    if (sql.startsWith("INSERT INTO crm_migration_runs")) {
      const [id, sourceHash, startedAt, countsJson, note] = values;
      if (this.runs.has(id)) return { success: true, meta: { changes: 0 } };
      this.runs.set(id, { sourceHash, startedAt, status: "started", countsJson, note });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("INSERT INTO crm_contacts")) {
      const id = values[1];
      const run = this.runs.get(values[16]);
      if (!run || run.sourceHash !== values[17] || JSON.parse(run.countsJson).expectedContactCount !== values[18]) {
        return { success: true, meta: { changes: 0 } };
      }
      if (this.contacts.has(id)) return { success: true, meta: { changes: 0 } };
      this.contacts.set(id, {
        email: values[2], phone: values[3], pipelineStage: values[5], marketingConsent: values[12],
        consentRecordedAt: values[13], assignedUserId: "", leadSourceTier: "unknown",
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("INSERT INTO crm_pii_vault")) {
      const id = values[1];
      if (!this.contacts.has(id) || this.vault.has(id)) return { success: true, meta: { changes: 0 } };
      this.vault.set(id, { ciphertext: values[2], keyId: values[3] });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("INSERT INTO crm_pii_lookup_hashes")) {
      const [tenant, id, kind, keyId, digest] = values;
      const key = `${kind}:${keyId}:${digest}`;
      if (!this.vault.has(id) || this.lookups.has(key)) return { success: true, meta: { changes: 0 } };
      this.lookups.set(key, { tenant, entityId: id, kind, keyId, digest });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("INSERT INTO crm_audit_events")) {
      const id = values[1];
      if (!this.contacts.has(values[3]) || this.audits.has(id)) return { success: true, meta: { changes: 0 } };
      this.audits.set(id, values);
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE crm_migration_runs")) {
      const [completedAt, countsJson, id, sourceHash, expectedContactCount] = values;
      const run = this.runs.get(id);
      if (run && run.sourceHash === sourceHash && JSON.parse(run.countsJson).expectedContactCount === expectedContactCount) {
        run.status = "complete";
        run.completedAt = completedAt;
        run.countsJson = countsJson;
      }
      return { success: true, meta: { changes: run ? 1 : 0 } };
    }
    throw new Error(`Unexpected SQL in migration test: ${sql}`);
  }

  async batch(statements) {
    const results = [];
    for (const statement of statements) {
      this.statements.push({ sql: statement.sql, values: statement.values });
      results.push(await this.execute(statement.sql, statement.values));
    }
    return results;
  }
}

async function seed(role = "owner") {
  const db = new MigrationD1();
  const sessionToken = `synthetic-${role}-session-token-123456`;
  const csrfToken = "synthetic-csrf-token-12345678901234567890";
  const userId = `synthetic-${role}`;
  db.sessionRow = {
    token_hash: await sha(sessionToken),
    csrf_hash: await sha(csrfToken),
    user_id: userId,
    role,
    active: 1,
    commission_agreement_id: "",
    ciphertext: await encryptedUser(userId, `${role}@example.test`, `Synthetic ${role}`),
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  return { db, sessionToken, csrfToken, userId };
}

function contact(sourceId, overrides = {}) {
  return {
    sourceId,
    pii: {
      businessName: "Legacy Synthetic Co",
      firstName: "Sam",
      surname: "Example",
      email: `contact-${sourceId}@example.test`,
      phone: `02155501${sourceId.padStart(2, "0")}`,
      location: "",
      town: "Cape Town",
      websiteUrl: "",
      sector: "Services",
      notes: "Synthetic only",
      legacySource: "synthetic",
      legacyAuditDate: "",
      legacyNextFollowUpDate: "",
      legacyMarketingConsent: false,
      legacyConsentRecordedAt: "",
    },
    indexEmail: true,
    indexPhone: true,
    leadStatus: "new",
    pipelineStage: "new",
    auditScore: null,
    auditDate: "",
    nextFollowUpDate: "",
    quoteAmountCents: null,
    monthlyFeeCents: null,
    hostingEnabled: false,
    marketingConsent: false,
    consentRecordedAt: "",
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    ...overrides,
  };
}

function request({ sessionToken, csrfToken, body, origin = "https://crm.example.test" }) {
  return new Request("https://crm.example.test/api/admin/migration/contacts", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      Cookie: `__Host-sud-crm=${sessionToken}; sud-csrf=${csrfToken}`,
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}

const testEnv = db => ({ CRM_DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_ENV: "test", ...piiEnv });

test("owner imports a legacy contact encrypted, unassigned, and without inferred consent", async () => {
  const { db, sessionToken, csrfToken, userId } = await seed();
  const row = contact("17", {
    pii: {
      ...contact("17").pii,
      legacyMarketingConsent: true,
      legacyConsentRecordedAt: "2026-01-02T10:00:00Z",
    },
    quoteAmountCents: 150000,
  });
  const response = await worker.fetch(request({
    sessionToken, csrfToken, body: { sourceSha256: "a".repeat(64), expectedContactCount: 1, contacts: [row], complete: true },
  }), testEnv(db));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    processed: 1, lockedAsOptedOut: 0, inserted: 1, alreadyPresent: 0, identityCollisionsPreservedUnindexed: 0, complete: true,
  });

  const id = "legacy_contacts_17";
  assert.equal(db.contacts.size, 1);
  assert.equal(db.contacts.get(id).email.includes("@"), false);
  assert.equal(db.contacts.get(id).assignedUserId, "");
  assert.equal(db.contacts.get(id).leadSourceTier, "unknown");
  assert.equal(db.contacts.get(id).marketingConsent, 0);
  assert.equal(db.contacts.get(id).consentRecordedAt, "");
  assert.equal(db.vault.size, 1);
  const encrypted = db.vault.get(id);
  assert.doesNotMatch(encrypted.ciphertext, /Legacy Synthetic Co|contact-17@example\.test/u);
  assert.equal(await decryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "contact", entityId: id }, encrypted.ciphertext),
    JSON.stringify(row.pii));
  assert.equal(row.pii.legacyMarketingConsent, true);
  assert.equal(row.pii.legacyConsentRecordedAt, "2026-01-02T10:00:00Z");
  assert.equal(db.lookups.size, 2);
  assert.ok(db.runs.has("legacy_contacts"));
  assert.ok(db.audits.size === 1);
  assert.ok(db.statements.every(statement => !JSON.stringify(statement.values).includes("contact-17@example.test")));
  assert.equal(userId, "synthetic-owner");
});

test("legacy duplicates are preserved as separate contacts without identity indexes", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const first = contact("21");
  const second = contact("22", { pii: { ...first.pii } });
  const response = await worker.fetch(request({
    sessionToken, csrfToken, body: { sourceSha256: "b".repeat(64), expectedContactCount: 2, contacts: [first, second] },
  }), testEnv(db));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    processed: 2, lockedAsOptedOut: 0, inserted: 2, alreadyPresent: 0, identityCollisionsPreservedUnindexed: 4, complete: false,
  });
  assert.equal(db.contacts.size, 2);
  assert.equal(db.vault.size, 2);
  assert.equal(db.lookups.size, 0);
  assert.equal(db.contacts.get("legacy_contacts_21").email, "");
  assert.equal(db.contacts.get("legacy_contacts_22").email, "");
});

test("imported identities that collide with cloud records are not merged or indexed", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const original = contact("25");
  const originalResponse = await worker.fetch(request({
    sessionToken, csrfToken, body: { sourceSha256: "f".repeat(64), expectedContactCount: 2, contacts: [original] },
  }), testEnv(db));
  assert.equal(originalResponse.status, 200);

  const duplicate = contact("26", { pii: { ...original.pii } });
  const duplicateResponse = await worker.fetch(request({
    sessionToken, csrfToken, body: { sourceSha256: "f".repeat(64), expectedContactCount: 2, contacts: [duplicate], complete: true },
  }), testEnv(db));
  assert.equal(duplicateResponse.status, 200);
  assert.deepEqual(await duplicateResponse.json(), {
    processed: 1, lockedAsOptedOut: 0, inserted: 1, alreadyPresent: 0, identityCollisionsPreservedUnindexed: 2, complete: true,
  });
  assert.equal(db.contacts.size, 2);
  assert.equal(db.vault.size, 2);
  assert.equal(db.lookups.size, 2);
  assert.equal(db.contacts.get("legacy_contacts_26").email, "");
  assert.equal(db.contacts.get("legacy_contacts_26").phone, "");
});

test("migration cannot be marked complete before every expected contact is present", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const sourceSha256 = "9".repeat(64);
  const partial = await worker.fetch(request({
    sessionToken, csrfToken,
    body: { sourceSha256, expectedContactCount: 2, contacts: [contact("71")], complete: true },
  }), testEnv(db));
  assert.equal(partial.status, 409);
  assert.equal(db.runs.get("legacy_contacts").status, "started");
  assert.equal(db.contacts.size, 1);

  const finalBatch = await worker.fetch(request({
    sessionToken, csrfToken,
    body: { sourceSha256, expectedContactCount: 2, contacts: [contact("72")], complete: true },
  }), testEnv(db));
  assert.equal(finalBatch.status, 200);
  assert.equal(db.runs.get("legacy_contacts").status, "complete");
  assert.equal(db.contacts.size, 2);
});

test("migration rejects a changed source until the prior import is reconciled", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const firstHash = "8".repeat(64);
  const first = await worker.fetch(request({
    sessionToken, csrfToken,
    body: { sourceSha256: firstHash, expectedContactCount: 1, contacts: [contact("81")], complete: true },
  }), testEnv(db));
  assert.equal(first.status, 200);

  const changedSource = await worker.fetch(request({
    sessionToken, csrfToken,
    body: { sourceSha256: "7".repeat(64), expectedContactCount: 1, contacts: [contact("82")], complete: true },
  }), testEnv(db));
  assert.equal(changedSource.status, 409);
  assert.equal(db.contacts.size, 1);
});

test("reimport is idempotent and does not overwrite cloud-edited contact vault data", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const row = contact("31");
  const sourceSha256 = "c".repeat(64);
  const first = await worker.fetch(request({ sessionToken, csrfToken, body: { sourceSha256, expectedContactCount: 1, contacts: [row] } }), testEnv(db));
  assert.equal(first.status, 200);
  const id = "legacy_contacts_31";
  db.vault.set(id, { ciphertext: "cloud-edited-ciphertext", keyId: "test-key" });
  const second = await worker.fetch(request({ sessionToken, csrfToken, body: { sourceSha256, expectedContactCount: 1, contacts: [row], complete: true } }), testEnv(db));
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), {
    processed: 1, lockedAsOptedOut: 0, inserted: 0, alreadyPresent: 1, identityCollisionsPreservedUnindexed: 0, complete: true,
  });
  assert.equal(db.vault.get(id).ciphertext, "cloud-edited-ciphertext");
  assert.equal(db.contacts.size, 1);
  assert.equal(db.audits.size, 1);
});

test("migration rejects non-owner access and malformed or duplicate contact IDs", async () => {
  const nonOwner = await seed("consultant");
  const forbidden = await worker.fetch(request({
    sessionToken: nonOwner.sessionToken, csrfToken: nonOwner.csrfToken,
    body: { sourceSha256: "d".repeat(64), expectedContactCount: 1, contacts: [contact("41")] },
  }), testEnv(nonOwner.db));
  assert.equal(forbidden.status, 403);
  assert.equal(nonOwner.db.contacts.size, 0);

  const owner = await seed();
  const invalid = await worker.fetch(request({
    sessionToken: owner.sessionToken, csrfToken: owner.csrfToken,
    body: { sourceSha256: "d".repeat(64), expectedContactCount: 2, contacts: [contact("42"), contact("42")] },
  }), testEnv(owner.db));
  assert.equal(invalid.status, 400);
  assert.equal(owner.db.contacts.size, 0);
});

test("production PII gate blocks imports before any database access", async () => {
  const { db, sessionToken, csrfToken } = await seed();
  const response = await worker.fetch(request({
    sessionToken, csrfToken, body: { sourceSha256: "e".repeat(64), expectedContactCount: 1, contacts: [contact("51")] },
  }), { ...testEnv(db), APP_ENV: "production", CRM_PII_RELEASE_READY: "false" });
  assert.equal(response.status, 503);
  assert.equal(db.statements.length, 0);
  assert.equal(db.contacts.size, 0);
});
