import test from "node:test";
import assert from "node:assert/strict";
import { syncPaidCustomerToCrm } from "../cloudflare/crm-paid-customer.ts";
import { piiEnv } from "./crm-pii-test-helpers.mjs";
import { LIVE_CATALOGUE } from "../cloudflare/paystack.ts";

class PaidCustomerD1 {
  constructor({ existingContactId = null, existingSubscription = false } = {}) {
    this.existingSubscription = existingSubscription;
    this.existingContactId = existingContactId;
    this.statements = [];
  }

  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) {
        values = args;
        return this;
      },
      async first() {
        if (sql.includes("FROM crm_pii_lookup_hashes") && db.existingContactId) {
          return { entity_id: db.existingContactId };
        }
        if (sql.includes("FROM crm_recurring_items") && db.existingSubscription) return { found: 1 };
        if (sql.includes("SELECT assigned_user_id")) return { assigned_user_id: "rep-1", lead_source_tier: "tier1", source: "manual" };
        return null;
      },
      async run() {
        db.statements.push({ sql, values: [...values] });
        return { success: true, meta: { changes: 1 } };
      },
    };
  }

  async batch(statements) {
    for (const statement of statements) await statement.run();
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  }
}

const env = (db) => ({ CRM_DB: db, ...piiEnv });
const recurringInput = (overrides = {}) => ({
  name: "Ada Lovelace",
  whatsapp: "+27 82 123 4567",
  email: "ada@example.co.za",
  reference: "sud-live-domain-001",
  amountSubunit: 14_900,
  currency: "ZAR",
  paidAt: "2026-12-08T06:30:00.000Z",
  productId: "addon-extra-domain-annual",
  product: {
    label: "Additional domain extension",
    amountSubunit: 14_900,
    kind: "recurring",
    purchaseType: "recurring",
    planCode: "PLN_gl5zas18zw4dl5o",
    frequency: "annual",
  },
  planCode: "PLN_gl5zas18zw4dl5o",
  ...overrides,
});

test("paid recurring add-on matches an existing contact without changing source or pipeline stage", async () => {
  const db = new PaidCustomerD1({ existingContactId: "contact-existing" });
  const result = await syncPaidCustomerToCrm(env(db), recurringInput());

  assert.deepEqual(result, { contactId: "contact-existing", duplicate: true });
  const contactUpdate = db.statements.find(({ sql }) => sql.startsWith("UPDATE crm_contacts SET"));
  assert.ok(contactUpdate);
  assert.match(contactUpdate.sql, /lead_status='active_client'/);
  assert.match(contactUpdate.sql, /pipeline_stage=CASE WHEN pipeline_stage='live'/);
  assert.doesNotMatch(contactUpdate.sql, /source=/);

  const recurring = db.statements.find(({ sql }) => sql.includes("crm_recurring_items"));
  assert.ok(recurring);
  assert.match(recurring.sql, /ON CONFLICT\(tenant_id,id\) DO UPDATE/);
  assert.equal(recurring.values[3], "domain_renewal");
  assert.equal(recurring.values[5], 14_900);
  assert.equal(recurring.values[6], "annual");

  const payment = db.statements.find(({ sql }) => sql.includes("crm_payments"));
  assert.ok(payment);
  assert.equal(payment.values[1], "paystack-sud-live-domain-001");
  assert.equal(payment.values[5], "paystack");
  assert.doesNotMatch(JSON.stringify(payment.values), /ada@example|82 123/);

  const audit = db.statements.find(({ sql }) => sql.includes("crm_audit_events"));
  assert.equal(audit.values[1], "paystack-payment-sud-live-domain-001");
});

test("paid once-off add-on creates a new encrypted contact and does not create recurring billing", async () => {
  const db = new PaidCustomerD1();
  const result = await syncPaidCustomerToCrm(env(db), recurringInput({
    reference: "sud-live-email-001",
    productId: "addon-email-migration",
    amountSubunit: 45_000,
    product: {
      label: "Email migration",
      amountSubunit: 45_000,
      kind: "once_off",
      purchaseType: "once_off",
    },
    planCode: null,
  }));

  assert.equal(result.duplicate, false);
  assert.match(result.contactId, /^paystack-contact-[0-9a-f]{64}$/);
  assert.ok(db.statements.some(({ sql }) => sql.includes("INSERT INTO crm_pii_vault")));
  assert.ok(db.statements.some(({ sql }) => sql.includes("INSERT INTO crm_pii_lookup_hashes")));
  assert.ok(db.statements.some(({ sql }) => sql.includes("crm_payments")));
  assert.equal(db.statements.filter(({ sql }) => sql.includes("crm_recurring_items")).length, 0);
});

test("new paid contacts keep the business name blank in plaintext CRM columns", async () => {
  const db = new PaidCustomerD1();
  await syncPaidCustomerToCrm(env(db), recurringInput({ productId: "addon-email-migration", planCode: null }));
  const contact = db.statements.find(({ sql }) => sql.includes("crm_contacts"));
  assert.ok(contact);
  assert.equal(contact.values[2], "", "customer identity belongs in the encrypted vault");
  assert.doesNotMatch(JSON.stringify(contact.values), /Ada Lovelace/);
});

test("simultaneous deliveries for one email derive the same contact id and use an idempotent insert", async () => {
  const db = new PaidCustomerD1();
  const [first, second] = await Promise.all([
    syncPaidCustomerToCrm(env(db), recurringInput({ reference: "paystack-concurrent-a" })),
    syncPaidCustomerToCrm(env(db), recurringInput({ reference: "paystack-concurrent-b" })),
  ]);
  assert.equal(first.contactId, second.contactId);
  const contactInserts = db.statements.filter(({ sql }) => sql.includes("crm_contacts"));
  assert.ok(contactInserts.length >= 2);
  assert.ok(contactInserts.every(({ sql }) => /INSERT OR IGNORE INTO crm_contacts/u.test(sql)));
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
  assert.equal(contact.values[2], "", "crm_contacts.business_name must stay empty, the name lives in the vault");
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
  assert.equal(commissionForProduct("hosting-business-pro-monthly").item, "monthly_hosting_trail");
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

test("monthly hosting pays the same flat rate on the first payment and on renewals, and renewals leave consent alone", async () => {
  for (const [existingSubscription, expected] of [[false, "monthly_hosting_trail"], [true, "monthly_hosting_trail"]]) {
    const db = new PaidCustomerD1({ existingContactId: "contact-1", existingSubscription });
    const productId = "hosting-starter-brand-monthly";
    const product = LIVE_CATALOGUE[productId];
    await syncPaidCustomerToCrm(env(db), recurringInput({
      productId, product, planCode: product.planCode, amountSubunit: product.amountSubunit,
      ...(existingSubscription ? { name: "", whatsapp: "" } : {}),
    }));
    const payment = db.statements.find((s) => s.sql.includes("INSERT OR IGNORE INTO crm_payments"));
    assert.ok(payment.values.includes(expected), `expected ${expected}`);
    assert.equal(db.statements.some((s) => s.sql.startsWith("UPDATE crm_contacts")), !existingSubscription);
  }
});
