import test from "node:test";
import assert from "node:assert/strict";
import { syncPaidCustomerToCrm } from "../cloudflare/crm-paid-customer.ts";
import { LIVE_CATALOGUE } from "../cloudflare/paystack.ts";

const env = (db) => ({
  CRM_DB: db,
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ testenc: Buffer.alloc(32, 31).toString("base64url") }),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "testenc",
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify({ testlookup: Buffer.alloc(32, 32).toString("base64url") }),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: "testlookup",
});
function fakeDb(existing) {
  const batches = [];
  return {
    batches,
    prepare(sql) { const st = { sql, values: [], bind(...v) { st.values = v; return st; }, async first() { return existing && /crm_pii_lookup_hashes WHERE/u.test(sql) ? { entity_id: existing } : null; }, async all() { return { results: [] }; }, async run() { return { success: true }; } }; return st; },
    async batch(list) { batches.push(list); return []; },
  };
}
const input = (productId, extra = {}) => ({ name: "Ada Lovelace", whatsapp: "+27 82 123 4567", email: "ada@example.co.za", reference: "sud-live-1", amountSubunit: 175000, currency: "ZAR", paidAt: "2026-12-07T10:00:00Z", productId, product: LIVE_CATALOGUE[productId], planCode: null, ...extra });
const vaultTypes = (batch) => batch.filter((s) => /INTO crm_pii_vault/u.test(s.sql)).map((s) => s.values[1]);

test("a new paying customer gets encrypted vault records for the contact and the payment, and no plaintext name", async () => {
  const db = fakeDb(null);
  const r = await syncPaidCustomerToCrm(env(db), input("website-five-page-business-deposit"));
  assert.equal(r.duplicate, false);
  const batch = db.batches[0];
  assert.deepEqual(vaultTypes(batch).sort(), ["contact", "payment"]);
  const contact = batch.find((s) => /INTO crm_contacts/u.test(s.sql));
  assert.match(contact.sql, /VALUES\(\?,\?,'',/u, "crm_contacts.business_name must stay empty, the name lives in the vault");
  assert.ok(!JSON.stringify(batch.map((s) => s.values)).includes("Ada"));
  const payment = batch.find((s) => /INTO crm_payments/u.test(s.sql));
  assert.ok(!payment.values.includes("sud-live-1"), "payment reference is stored encrypted only");
});

test("a recurring plan also gets an encrypted recurring item record", async () => {
  const id = "hosting-business-pro-monthly";
  const db = fakeDb(null);
  await syncPaidCustomerToCrm(env(db), input(id, { amountSubunit: LIVE_CATALOGUE[id].amountSubunit, planCode: LIVE_CATALOGUE[id].planCode }));
  assert.deepEqual(vaultTypes(db.batches[0]).sort(), ["contact", "payment", "recurring_item"]);
});

test("an existing lead keeps its original source and is only moved forward", async () => {
  const db = fakeDb("existing-contact");
  const r = await syncPaidCustomerToCrm(env(db), input("website-five-page-business-deposit"));
  assert.equal(r.duplicate, true);
  const update = db.batches[0].find((s) => /UPDATE crm_contacts/u.test(s.sql));
  assert.ok(update);
  assert.ok(!/source\s*=/u.test(update.sql), "must not overwrite the lead source, it decides commission");
  assert.ok(/CASE WHEN pipeline_stage='live'/u.test(update.sql));
});

test("an add-on bought by an existing hosting customer reuses the contact and never changes the source", async () => {
  const db = fakeDb("existing-contact");
  const r = await syncPaidCustomerToCrm(env(db), input("addon-email-migration", { amountSubunit: 45000 }));
  assert.equal(r.duplicate, true);
  assert.ok(!db.batches[0].some((s) => /INSERT INTO crm_contacts/u.test(s.sql)), "no second contact");
  const update = db.batches[0].find((s) => /UPDATE crm_contacts/u.test(s.sql));
  assert.ok(!/source\s*=/u.test(update.sql));
});

test("a recurring add-on is stored as item type other, which the recurring table allows", async () => {
  const product = { label: "Extra 10 GB storage per month", amountSubunit: 6000, kind: "recurring", purchaseType: "recurring", planCode: "PLN_test", frequency: "monthly" };
  const db = fakeDb(null);
  await syncPaidCustomerToCrm(env(db), input("addon-extra-storage-monthly", { amountSubunit: 6000, product, planCode: "PLN_test" }));
  const item = db.batches[0].find((s) => /INTO crm_recurring_items/u.test(s.sql));
  assert.ok(item, "recurring item written");
  assert.ok(item.values.includes("other"));
});

test("every sellable product maps to a commission line, and an assigned rep's customer gets it on the payment", async () => {
  const { commissionForProduct } = await import("../cloudflare/commission-map.ts");
  for (const id of Object.keys(LIVE_CATALOGUE)) assert.ok(commissionForProduct(id), `${id} has no commission line`);
  assert.equal(commissionForProduct("website-five-page-business-deposit").item, "once_off");
  assert.equal(commissionForProduct("hosting-business-pro-monthly").item, "monthly_hosting_first");
  assert.equal(commissionForProduct("hosting-business-pro-annual").item, "annual_hosting");
  assert.equal(commissionForProduct("retainer-basic-care-monthly").item, "retainer_trail");
  const bundleId = Object.keys(LIVE_CATALOGUE).find((id) => id.startsWith("bundle-build-"));
  const bundle = commissionForProduct(bundleId);
  assert.ok(bundle.bundleBuildListCents > 0 && bundle.bundleAnnualHostingListCents > 0);
  assert.equal(commissionForProduct("something-unknown"), null);
});

test("a customer with no rep never gets a commission line", async () => {
  const db = fakeDb(null);
  await syncPaidCustomerToCrm(env(db), input("hosting-business-pro-annual", { amountSubunit: LIVE_CATALOGUE["hosting-business-pro-annual"].amountSubunit, planCode: LIVE_CATALOGUE["hosting-business-pro-annual"].planCode }));
  const payment = db.batches[0].find((s) => /INTO crm_payments/u.test(s.sql));
  assert.ok(payment.values.includes("") && !payment.values.includes("annual_hosting"));
});

test("a rep's existing lead who pays online gets the right commission line, rep, tier and bundle split", async () => {
  const base = fakeDb("existing-contact");
  const prepare = base.prepare.bind(base);
  base.prepare = (sql) => {
    const st = prepare(sql);
    if (/FROM crm_contacts WHERE tenant_id=\? AND id=\?/u.test(sql)) st.first = async () => ({ assigned_user_id: "rep-1", lead_source_tier: "tier1", source: "google_maps" });
    return st;
  };
  const bundleId = Object.keys(LIVE_CATALOGUE).find((id) => id.startsWith("bundle-build-"));
  await syncPaidCustomerToCrm(env(base), input(bundleId, { amountSubunit: LIVE_CATALOGUE[bundleId].amountSubunit }));
  const payment = base.batches[0].find((s) => /INTO crm_payments/u.test(s.sql));
  assert.ok(payment.values.includes("once_off") && payment.values.includes("rep-1") && payment.values.includes("tier1") && payment.values.includes("google_maps"));
  assert.ok(payment.values.some((v) => typeof v === "number" && v > 0 && v !== LIVE_CATALOGUE[bundleId].amountSubunit), "bundle list split present");
});
