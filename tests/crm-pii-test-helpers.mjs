import { encryptPii, lookupCandidates } from "../shared/pii-vault.mts";

export const piiEnv = {
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ testenc: Buffer.alloc(32, 51).toString("base64url") }),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "testenc",
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify({ testlookup: Buffer.alloc(32, 52).toString("base64url") }),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: "testlookup",
};

export function encryptedUser(id, email, fullName) {
  return encryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "user", entityId: id }, JSON.stringify({ email, fullName }));
}

export function encryptedContact(id, payload) {
  return encryptPii(piiEnv, { tenantId: "straight-up-digital", entityType: "contact", entityId: id }, JSON.stringify(payload));
}

export async function lookupEmailTokens(email) {
  const candidates = await lookupCandidates(piiEnv, "straight-up-digital", "email", email);
  return candidates.map(candidate => `hmac:v1:${candidate.keyId}:${candidate.digest}`);
}

export async function activeEmailToken(email) {
  const tokens = await lookupEmailTokens(email);
  return tokens.find(token => token.startsWith(`hmac:v1:${piiEnv.CRM_PII_ACTIVE_LOOKUP_KEY_ID}:`));
}
