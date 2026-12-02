/**
 * Shared PII vault primitives for the website and CRM Workers.
 * Callers must never fall back to plaintext when key material is unavailable.
 */
export type PiiKeyring = Record<string, string>;
export type PiiCryptoEnv = {
  CRM_PII_ENCRYPTION_KEYRING_JSON?: string;
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID?: string;
  CRM_PII_LOOKUP_KEYRING_JSON?: string;
  CRM_PII_ACTIVE_LOOKUP_KEY_ID?: string;
};
export type PiiContext = { tenantId: string; entityType: string; entityId: string };
export type LookupCandidate = { keyId: string; digest: string };

const ENVELOPE_PREFIX = "enc:v2:";
const CONTEXT_VERSION = "sud-crm-pii-v2";
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/u;
const utf8 = new TextEncoder();

function decodeBase64Url(value: string, maxLength = 1_500_000): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length > maxLength) throw new Error("Invalid base64url data");
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

/** Make an owned ArrayBuffer so WebCrypto never receives a SharedArrayBuffer-capable view. */
function arrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

function keyring(jsonValue: string | undefined, activeValue: string | undefined, label: string): { keys: Map<string, Uint8Array>; activeId: string } {
  if (!jsonValue || !activeValue || !KEY_ID.test(activeValue)) throw new Error(`${label} keyring is not configured`);
  let parsed: unknown;
  try { parsed = JSON.parse(jsonValue); } catch { throw new Error(`${label} keyring configuration is invalid`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label} keyring configuration is invalid`);
  const keys = new Map<string, Uint8Array>();
  for (const [id, encoded] of Object.entries(parsed as Record<string, unknown>)) {
    if (!KEY_ID.test(id) || typeof encoded !== "string") throw new Error(`${label} keyring configuration is invalid`);
    const raw = decodeBase64Url(encoded, 256);
    if (raw.length !== 32) throw new Error(`${label} key material must be 32 bytes`);
    keys.set(id, raw);
  }
  if (!keys.has(activeValue)) throw new Error(`${label} active key is missing from keyring`);
  return { keys, activeId: activeValue };
}

function aad(context: PiiContext): Uint8Array {
  for (const value of [context.tenantId, context.entityType, context.entityId]) {
    if (typeof value !== "string" || !value || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw new Error("Invalid PII encryption context");
    }
  }
  return utf8.encode([CONTEXT_VERSION, context.tenantId, context.entityType, context.entityId].join("\u0000"));
}

export async function encryptPii(env: PiiCryptoEnv, context: PiiContext, plaintext: string): Promise<string> {
  if (typeof plaintext !== "string") throw new Error("PII payload must be text");
  const ring = keyring(env.CRM_PII_ENCRYPTION_KEYRING_JSON, env.CRM_PII_ACTIVE_ENCRYPTION_KEY_ID, "Encryption");
  const rawKey = ring.keys.get(ring.activeId)!;
  const cryptoKey = await crypto.subtle.importKey("raw", arrayBuffer(rawKey), { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: arrayBuffer(nonce), additionalData: arrayBuffer(aad(context)), tagLength: 128 },
    cryptoKey,
    arrayBuffer(utf8.encode(plaintext)),
  ));
  const combined = new Uint8Array(nonce.length + ciphertext.length);
  combined.set(nonce); combined.set(ciphertext, nonce.length);
  return `${ENVELOPE_PREFIX}${ring.activeId}:${encodeBase64Url(combined)}`;
}

export async function decryptPii(env: PiiCryptoEnv, context: PiiContext, envelope: string): Promise<string> {
  if (typeof envelope !== "string" || envelope.length > 1_500_000) throw new Error("Invalid PII ciphertext");
  const match = /^enc:v2:([A-Za-z0-9_-]{1,32}):([A-Za-z0-9_-]+)$/u.exec(envelope);
  if (!match) throw new Error("Unsupported PII ciphertext format");
  const ring = keyring(env.CRM_PII_ENCRYPTION_KEYRING_JSON, env.CRM_PII_ACTIVE_ENCRYPTION_KEY_ID, "Encryption");
  const rawKey = ring.keys.get(match[1]);
  if (!rawKey) throw new Error("PII decryption key is unavailable");
  const combined = decodeBase64Url(match[2]);
  if (combined.length < 12 + 16) throw new Error("Invalid PII ciphertext");
  const cryptoKey = await crypto.subtle.importKey("raw", arrayBuffer(rawKey), { name: "AES-GCM" }, false, ["decrypt"]);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: arrayBuffer(combined.slice(0, 12)), additionalData: arrayBuffer(aad(context)), tagLength: 128 },
      cryptoKey,
      arrayBuffer(combined.slice(12)),
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    throw new Error("PII authentication failed");
  }
}

export async function reencryptPii(env: PiiCryptoEnv, context: PiiContext, envelope: string): Promise<string> {
  const plaintext = await decryptPii(env, context, envelope);
  return encryptPii(env, context, plaintext);
}

export function encryptedPiiKeyId(envelope: string): string {
  const match = /^enc:v2:([A-Za-z0-9_-]{1,32}):[A-Za-z0-9_-]+$/u.exec(envelope);
  if (!match) throw new Error("Unsupported PII ciphertext format");
  return match[1];
}

/** Opaque idempotency candidates for active and retained lookup keys; never a raw SHA-256 of PII. */
export async function keyedPiiDigestCandidates(env: PiiCryptoEnv, tenantId: string, purpose: string, value: string): Promise<string[]> {
  if (!tenantId || tenantId.length > 256 || !/^[a-z][a-z0-9_-]{0,31}$/u.test(purpose) || typeof value !== "string" || value.length > 32_768) {
    throw new Error("Invalid opaque PII digest input");
  }
  const ring = keyring(env.CRM_PII_LOOKUP_KEYRING_JSON, env.CRM_PII_ACTIVE_LOOKUP_KEY_ID, "Lookup");
  const data = utf8.encode(`sud-crm-id-v1\u0000${tenantId}\u0000${purpose}\u0000${value}`);
  const candidates: string[] = [];
  for (const [keyId, rawKey] of ring.keys) {
    const cryptoKey = await crypto.subtle.importKey("raw", arrayBuffer(rawKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, arrayBuffer(data)));
    candidates.push(`hmac:v1:${keyId}:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`);
  }
  return candidates;
}

/** Active-key digest retained for callers that need to write the current opaque identifier. */
export async function keyedPiiDigest(env: PiiCryptoEnv, tenantId: string, purpose: string, value: string): Promise<string> {
  const candidates = await keyedPiiDigestCandidates(env, tenantId, purpose, value);
  const activeId = env.CRM_PII_ACTIVE_LOOKUP_KEY_ID || "";
  const active = candidates.find((candidate) => candidate.startsWith(`hmac:v1:${activeId}:`));
  if (!active) throw new Error("Lookup active digest is unavailable");
  return active;
}

function normalizeIdentity(kind: "email" | "phone", value: string): string {
  if (typeof value !== "string" || value.length > 512) throw new Error("Invalid identity lookup value");
  if (kind === "email") {
    const normalized = value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
    if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalized)) throw new Error("Invalid email lookup value");
    return normalized;
  }
  let digits = value.replace(/\D/gu, "");
  if (digits.startsWith("27")) digits = `0${digits.slice(2)}`;
  if (digits.length < 7 || digits.length > 15) throw new Error("Invalid phone lookup value");
  return digits;
}

export async function lookupCandidates(env: PiiCryptoEnv, tenantId: string, kind: "email" | "phone", value: string): Promise<LookupCandidate[]> {
  if (!tenantId || tenantId.length > 256) throw new Error("Invalid lookup tenant");
  const ring = keyring(env.CRM_PII_LOOKUP_KEYRING_JSON, env.CRM_PII_ACTIVE_LOOKUP_KEY_ID, "Lookup");
  const normalized = normalizeIdentity(kind, value);
  const data = utf8.encode(`sud-crm-lookup-v2\u0000${tenantId}\u0000${kind}\u0000${normalized}`);
  const candidates: LookupCandidate[] = [];
  for (const [keyId, rawKey] of ring.keys) {
    const cryptoKey = await crypto.subtle.importKey("raw", arrayBuffer(rawKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, arrayBuffer(data)));
    candidates.push({ keyId, digest: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("") });
  }
  return candidates;
}
