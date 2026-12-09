import test from "node:test";
import assert from "node:assert/strict";
import { syncPaidCustomerToCrm } from "../cloudflare/crm-paid-customer.ts";
import { piiEnv } from "./crm-pii-test-helpers.mjs";

class PaidCustomerD1 {
  constructor({ existingContactId = null } = {}) {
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
  assert.doesNotMatch(contactUpdate.sql, /pipeline_stage=/);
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
