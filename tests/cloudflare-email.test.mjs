import assert from "node:assert/strict";
import test from "node:test";
import { EmailConfigError, sendEnquiryEmail } from "../cloudflare/email.ts";
import { validateEnquiry } from "../shared/validation.mts";

const parsed = validateEnquiry({
  name: "Synthetic API Test",
  business_name: "Synthetic Only",
  website_url: "",
  email: "synthetic@example.co.za",
  phone: "",
  service_of_interest: "Something else",
  message: "Synthetic test; do not contact.",
  consent_given: "yes",
  consent_text_version: "synthetic-test-v1",
  consent_timestamp: "2026-11-26T00:00:00.000Z",
  form_type: "contact",
  source: "/contact",
  started_at: String(Date.now() - 20_000),
});
assert.equal(parsed.ok, true);
const enquiry = parsed.ok ? parsed.value : undefined;

const baseConfig = {
  EMAIL_PROVIDER: "zoho-mail-api",
  ENQUIRY_TO_EMAIL: "hello@straightupdigital.co.za",
  ENQUIRY_FROM_EMAIL: "hello@straightupdigital.co.za",
  ZOHO_API_CLIENT_ID: "synthetic-client-id",
  ZOHO_API_CLIENT_SECRET: "synthetic-client-secret",
  ZOHO_API_REFRESH_TOKEN: "synthetic-refresh-token",
};
const makeEnv = (overrides = {}) => ({ ...baseConfig, ...overrides });

function withMockFetch(mock, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock;
  return Promise.resolve().then(run).finally(() => { globalThis.fetch = originalFetch; });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("Zoho Mail API fails closed without a refresh token and sends no request", async () => {
  assert.ok(enquiry);
  let calls = 0;
  await withMockFetch(async () => { calls += 1; return jsonResponse({}); }, async () => {
    await assert.rejects(
      () => sendEnquiryEmail(enquiry, makeEnv({ ZOHO_API_REFRESH_TOKEN: "" })),
      EmailConfigError,
    );
  });
  assert.equal(calls, 0);
});

test("Zoho Mail API uses refresh-token OAuth and sends only from an account-confirmed address", async () => {
  assert.ok(enquiry);
  const calls = [];
  await withMockFetch(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://accounts.zoho.com/oauth/v2/token") {
      const params = new URLSearchParams(String(init.body));
      assert.equal(params.get("grant_type"), "refresh_token");
      assert.equal(params.get("refresh_token"), "synthetic-refresh-token");
      assert.equal(params.has("scope"), false);
      return jsonResponse({ access_token: "synthetic-access-token", expires_in: 3600 });
    }
    if (url === "https://mail.zoho.com/api/accounts") {
      assert.equal(new Headers(init.headers).get("Authorization"), "Zoho-oauthtoken synthetic-access-token");
      return jsonResponse({ data: [{
        accountId: "synthetic-account-1",
        primaryEmailAddress: "straightupdigital@zohomail.com",
        emailAddress: [
          { mailId: "straightupdigital@zohomail.com", isPrimary: true, isConfirmed: true },
          { mailId: "hello@straightupdigital.co.za", isAlias: true, isConfirmed: true },
        ],
        sendMailDetails: [{ fromAddress: "hello@straightupdigital.co.za", status: true, validated: true }],
      }] });
    }
    if (url === "https://mail.zoho.com/api/accounts/synthetic-account-1/messages") {
      const message = JSON.parse(String(init.body));
      assert.equal(message.fromAddress, "hello@straightupdigital.co.za");
      assert.equal(message.toAddress, "hello@straightupdigital.co.za");
      assert.match(message.subject, /Synthetic Only/);
      assert.equal(new Headers(init.headers).get("Authorization"), "Zoho-oauthtoken synthetic-access-token");
      return jsonResponse({ status: { code: 200, description: "success" } });
    }
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const result = await sendEnquiryEmail(enquiry, makeEnv());
    assert.equal(result.provider, "zoho-mail-api");
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[1].init.method, undefined);
  assert.equal(calls[2].init.method, "POST");
});

test("Zoho Mail API refuses an unassociated sender before attempting delivery", async () => {
  assert.ok(enquiry);
  let sendAttempts = 0;
  await withMockFetch(async (input) => {
    const url = String(input);
    if (url === "https://accounts.zoho.com/oauth/v2/token") return jsonResponse({ access_token: "synthetic-access-token" });
    if (url === "https://mail.zoho.com/api/accounts") return jsonResponse({ data: [{ accountId: "synthetic-account-2", primaryEmailAddress: "different@example.co.za" }] });
    sendAttempts += 1;
    return jsonResponse({ status: { code: 200 } });
  }, async () => {
    await assert.rejects(
      () => sendEnquiryEmail(enquiry, makeEnv()),
      /zoho_sender_account_not_found/,
    );
  });
  assert.equal(sendAttempts, 0);
});
