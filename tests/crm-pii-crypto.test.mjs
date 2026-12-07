import test from "node:test";
import assert from "node:assert/strict";
import { decryptPii, encryptPii, lookupCandidates, reencryptPii } from "../crm-worker/src/pii.ts";

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const envFor = (encryption = { encA: Buffer.alloc(32, 1) }, lookup = { lookA: Buffer.alloc(32, 2) }, activeEnc = "encA", activeLookup = "lookA") => ({
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify(Object.fromEntries(Object.entries(encryption).map(([id, key]) => [id, b64url(key)]))),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: activeEnc,
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify(Object.fromEntries(Object.entries(lookup).map(([id, key]) => [id, b64url(key)]))),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: activeLookup,
});
const context = { tenantId: "synthetic-tenant", entityType: "website_enquiry", entityId: "synthetic-enquiry-001" };

test("PII encrypts and decrypts synthetic content without embedding the plaintext", async () => {
  const env = envFor();
  const value = JSON.stringify({ name: "Sample Person", email: "person@example.test", message: "Synthetic only" });
  const encrypted = await encryptPii(env, context, value);
  assert.match(encrypted, /^enc:v2:encA:/u);
  assert.equal(encrypted.includes("person@example.test"), false);
  assert.equal(await decryptPii(env, context, encrypted), value);
});

test("PII ciphertext is bound to tenant, entity type and entity id", async () => {
  const env = envFor();
  const encrypted = await encryptPii(env, context, "synthetic payload");
  await assert.rejects(() => decryptPii(env, { ...context, entityId: "other-id" }, encrypted), /authentication failed/u);
  await assert.rejects(() => decryptPii(env, { ...context, tenantId: "other-tenant" }, encrypted), /authentication failed/u);
  await assert.rejects(() => decryptPii(env, { ...context, entityType: "contact" }, encrypted), /authentication failed/u);
});

test("key rotation decrypts the old envelope and re-encrypts with the active key", async () => {
  const oldEnv = envFor();
  const oldEnvelope = await encryptPii(oldEnv, context, "synthetic rotation payload");
  const rotatedEnv = envFor({ encA: Buffer.alloc(32, 1), encB: Buffer.alloc(32, 3) }, { lookA: Buffer.alloc(32, 2) }, "encB");
  const rotated = await reencryptPii(rotatedEnv, context, oldEnvelope);
  assert.match(rotated, /^enc:v2:encB:/u);
  assert.equal(await decryptPii(rotatedEnv, context, rotated), "synthetic rotation payload");
});

test("crypto fails closed if key material is missing, malformed, or active id absent", async () => {
  await assert.rejects(() => encryptPii({}, context, "synthetic"), /not configured/u);
  await assert.rejects(() => encryptPii({ CRM_PII_ENCRYPTION_KEYRING_JSON: "{}", CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "missing" }, context, "synthetic"), /active key is missing/u);
  const badLength = { CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ encA: b64url(Buffer.alloc(16)) }), CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "encA" };
  await assert.rejects(() => encryptPii(badLength, context, "synthetic"), /32 bytes/u);
});

test("email and phone lookup values are normalized into keyed, non-reversible candidates", async () => {
  const env = envFor({ encA: Buffer.alloc(32, 1) }, { lookA: Buffer.alloc(32, 2) });
  const a = await lookupCandidates(env, context.tenantId, "email", "  PERSON@EXAMPLE.TEST ");
  const b = await lookupCandidates(env, context.tenantId, "email", "person@example.test");
  const phoneA = await lookupCandidates(env, context.tenantId, "phone", "+27 82 123 4567");
  const phoneB = await lookupCandidates(env, context.tenantId, "phone", "0821234567");
  assert.deepEqual(a, b);
  assert.deepEqual(phoneA, phoneB);
  assert.equal(a[0].digest.length, 64);
  assert.equal(JSON.stringify(a).includes("person@example.test"), false);
  assert.notDeepEqual(a, await lookupCandidates(env, "another-tenant", "email", "person@example.test"));
});

test("keyed idempotency candidates preserve existing enquiry IDs across lookup-key rotation", async () => {
  const { keyedPiiDigest, keyedPiiDigestCandidates } = await import("../shared/pii-vault.mts");
  const value = JSON.stringify(["2026-11-29", "Synthetic Person", "Sample Business", "person@example.test"]);
  const oldEnv = envFor({ encA: Buffer.alloc(32, 1) }, { lookA: Buffer.alloc(32, 2) }, "encA", "lookA");
  const oldDigest = await keyedPiiDigest(oldEnv, context.tenantId, "website-enquiry", value);
  const rotatedEnv = envFor({ encA: Buffer.alloc(32, 1) }, { lookA: Buffer.alloc(32, 2), lookB: Buffer.alloc(32, 4) }, "encA", "lookB");
  const candidates = await keyedPiiDigestCandidates(rotatedEnv, context.tenantId, "website-enquiry", value);
  const activeDigest = await keyedPiiDigest(rotatedEnv, context.tenantId, "website-enquiry", value);
  assert.notEqual(activeDigest, oldDigest);
  assert.ok(candidates.includes(oldDigest));
  assert.ok(candidates.includes(activeDigest));
  assert.equal(JSON.stringify(candidates).includes("person@example.test"), false);
});

test("lookup key rotation returns HMAC candidates for every retained key", async () => {
  const env = envFor({ encA: Buffer.alloc(32, 1) }, { lookA: Buffer.alloc(32, 2), lookB: Buffer.alloc(32, 4) }, "encA", "lookB");
  const candidates = await lookupCandidates(env, context.tenantId, "email", "person@example.test");
  assert.deepEqual(candidates.map((x) => x.keyId).sort(), ["lookA", "lookB"]);
  assert.equal(new Set(candidates.map((x) => x.digest)).size, 2);
});
