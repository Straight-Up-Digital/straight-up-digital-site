import test from "node:test";
import assert from "node:assert/strict";
import { LIVE_CATALOGUE, parseCheckoutCustomer, handlePaystackInitialize } from "../cloudflare/paystack.ts";

const expectedRecurring = {
  "hosting-starter-brand-monthly": "PLN_lsgidn4g9jx873d",
  "hosting-business-pro-monthly": "PLN_u2tyvxwsyfbnlhe",
  "hosting-team-unlimited-monthly": "PLN_qu2ttaqvtvmkkxl",
  "hosting-starter-brand-annual": "PLN_s5n7n7ojbmgixws",
  "hosting-business-pro-annual": "PLN_jre0cepsgc65lm5",
  "hosting-team-unlimited-annual": "PLN_5pftxm0mhetf8fs",
  "retainer-basic-care-monthly": "PLN_8tzstgvxowyecab",
  "retainer-local-visibility-monthly": "PLN_2buaxncrl0pdn6d",
  "retainer-active-growth-monthly": "PLN_1ory114ufg57dwm",
  "retainer-lead-builder-monthly": "PLN_7dnyctbeezptpva",
  "retainer-full-digital-desk-monthly": "PLN_w34mjgr1ec11r61",
  "addon-extra-storage-monthly": "PLN_b7d1pqkggn0sp90",
  "addon-extra-domain-annual": "PLN_gl5zas18zw4dl5o",
};

test("every approved recurring product has a fixed ZAR amount and exact Paystack plan code", () => {
  for (const [productId, planCode] of Object.entries(expectedRecurring)) {
    const product = LIVE_CATALOGUE[productId];
    assert.ok(product, `${productId} must be in the Live catalogue`);
    assert.equal(product.kind, "recurring");
    assert.equal(product.planCode, planCode);
    assert.ok(Number.isSafeInteger(product.amountSubunit) && product.amountSubunit >= 100);
  }
});

test("every approved once-off product is server-priced and marked once-off", () => {
  const onceOff = Object.values(LIVE_CATALOGUE).filter((product) => product.kind === "once_off");
  assert.equal(onceOff.length, 19, "6 deposits + 8 annual bundles + 4 fixed-price edits + email migration");
  for (const product of onceOff) {
    assert.ok(Number.isSafeInteger(product.amountSubunit) && product.amountSubunit >= 100);
    assert.equal(product.planCode, undefined);
    assert.equal(product.purchaseType, "once_off");
  }
});

test("hosting add-ons expose the approved live prices and billing frequencies", () => {
  assert.deepEqual(LIVE_CATALOGUE["addon-email-migration"], {
    label: "Email migration", amountSubunit: 45_000, kind: "once_off", purchaseType: "once_off",
  });
  assert.equal(LIVE_CATALOGUE["addon-extra-storage-monthly"].amountSubunit, 6_000);
  assert.equal(LIVE_CATALOGUE["addon-extra-storage-monthly"].frequency, "monthly");
  assert.equal(LIVE_CATALOGUE["addon-extra-domain-annual"].amountSubunit, 14_900);
  assert.equal(LIVE_CATALOGUE["addon-extra-domain-annual"].frequency, "annual");
});

test("checkout customer validation requires name, WhatsApp number, and email", () => {
  assert.deepEqual(parseCheckoutCustomer({ name: " Ada Lovelace ", whatsapp: "+27 82 123 4567", email: " ADA@EXAMPLE.CO.ZA ", consent_given: true }), {
    name: "Ada Lovelace", whatsapp: "+27 82 123 4567", email: "ada@example.co.za",
  });
  for (const body of [
    { whatsapp: "+27 82 123 4567", email: "ada@example.co.za" },
    { name: "Ada Lovelace", email: "ada@example.co.za" },
    { name: "Ada Lovelace", whatsapp: "+27 82 123 4567" },
    { name: "A", whatsapp: "123", email: "bad" },
    { name: "Ada Lovelace", whatsapp: "+27 82 123 4567", email: "ada@example.co.za", consent_given: false },
  ]) assert.throws(() => parseCheckoutCustomer(body), /checkout customer/i);
});

test("production initialization sends only the server-owned amount and approved recurring plan", async () => {
  const liveKey = ["sk", "live", "synthetic0123456789abcdef"].join("_");
  const liveEnv = { APP_ENV: "production", PAYSTACK_SECRET_KEY: liveKey };
  let payload;
  const response = await handlePaystackInitialize(new Request("https://site.example/api/paystack/initialize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ada Lovelace", whatsapp: "+27 82 123 4567", email: "ada@example.co.za", consent_given: true, product_id: "hosting-starter-brand-monthly", amount: 1 }),
  }), liveEnv, {
    newReference: () => "sud-live-synthetic-001",
    fetcher: async (_input, init) => {
      payload = JSON.parse(String(init.body));
      return Response.json({ status: true, data: { authorization_url: "https://checkout.paystack.com/synthetic", reference: "sud-live-synthetic-001" } });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(payload.amount, 12_900);
  assert.equal(payload.plan, "PLN_lsgidn4g9jx873d");
  assert.equal(payload.metadata.customer_whatsapp, "+27 82 123 4567");
  assert.equal(payload.metadata.purchase_type, "recurring");
});

test("production initialization is rate limited per visitor", async () => {
  const liveKey = ["sk", "live", "synthetic0123456789abcdef"].join("_");
  const liveEnv = { APP_ENV: "production", PAYSTACK_SECRET_KEY: liveKey };
  const send = () => handlePaystackInitialize(new Request("https://site.example/api/paystack/initialize", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.77" },
    body: JSON.stringify({ name: "A", whatsapp: "1", email: "bad", product_id: "x" }),
  }), liveEnv, {});
  let last;
  for (let i = 0; i < 13; i += 1) last = await send();
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "600");
});
