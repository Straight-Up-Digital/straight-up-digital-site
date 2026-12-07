import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../crm-worker/public/finance.js", import.meta.url), "utf8");
const dashboardSource = readFileSync(new URL("../crm-worker/public/dashboard-insights.js", import.meta.url), "utf8");

test("owner billing shows overdue and next-30-day renewal reminders without including farther dates", async () => {
  const listeners = {};
  const button = {
    classList: { toggle() {} },
    addEventListener(name, callback) { listeners[`button:${name}`] = callback; },
  };
  const content = { innerHTML: "" };
  const identity = { textContent: "Synthetic Owner · owner" };
  const recurring = [
    { id: "overdue", contact_id: "client", item_type: "hosting", description: "Overdue hosting", amount_cents: 5000, frequency: "monthly", next_due_on: "2026-11-30", active: 1 },
    { id: "soon", contact_id: "client", item_type: "domain_renewal", description: "Domain renewal", amount_cents: 2000, frequency: "annual", next_due_on: "2027-01-01", active: 1 },
    { id: "far", contact_id: "client", item_type: "retainer", description: "Far renewal", amount_cents: 7000, frequency: "monthly", next_due_on: "2027-01-02", active: 1 },
    { id: "inactive", contact_id: "client", item_type: "hosting", description: "Inactive renewal", amount_cents: 1000, frequency: "annual", next_due_on: "2026-12-01", active: 0 },
  ];
  const finance = {
    quotes: [], invoices: [],
    payments: [{
      id: "bundle-payment", invoice_id: "bundle-invoice", amount_cents: 455000, paid_on: "2026-12-01",
      method: "eft", payment_status: "cleared", cleared_at: "2026-12-01T10:00:00.000Z",
      commission_item_type: "once_off", commission_bundle_build_list_cents: 350000,
      commission_bundle_annual_hosting_list_cents: 129000, commission_recorded: false,
    }],
    recurring, projects: [],
  };
  const fixedInstant = "2026-12-02T10:00:00.000Z";
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixedInstant])); }
    static now() { return Date.parse(fixedInstant); }
  }
  const document = {
    querySelector(selector) {
      if (selector === '[data-tab="billing"]') return button;
      if (selector === "#content") return content;
      if (selector === "#who") return identity;
      return null;
    },
    addEventListener(name, callback) { listeners[`document:${name}`] = callback; },
  };
  class MutationObserver { observe() {} }
  const context = {
    document,
    window: { crmListAllContacts: async () => [{ id: "client", business_name: "Synthetic Client" }] },
    api: async path => {
      assert.equal(path, "/admin/finance");
      return finance;
    },
    Date: FixedDate,
    Intl,
    MutationObserver,
    setTimeout,
  };
  runInNewContext(source, context);
  listeners["button:click"]();
  await new Promise(resolve => setTimeout(resolve, 0));

  const reminderSection = content.innerHTML.split("<h2>Renewal reminders</h2>")[1].split("</section>")[0];
  assert.match(reminderSection, /Overdue hosting/u);
  assert.match(reminderSection, /Overdue by 2 days/u);
  assert.match(reminderSection, /Domain renewal/u);
  assert.match(reminderSection, /Due in 30 days/u);
  assert.doesNotMatch(reminderSection, /Far renewal|Inactive renewal/u);
  assert.match(content.innerHTML, /No messages are sent and no payment is processed automatically/u);
  assert.match(content.innerHTML, /Build list price before bundle discount/u);
  assert.match(content.innerHTML, /Annual hosting list price before bundle discount/u);
  assert.match(content.innerHTML, /Website \+ annual hosting bundle/u);
  assert.match(content.innerHTML, /Recheck commission/u);
});

test("dashboard pipeline summary renders scoped aggregate values", () => {
  const content = {
    dataset: {},
    hasMetric: true,
    appended: null,
    querySelector(selector) { return selector === ".metric" && this.hasMetric ? {} : null; },
    append(element) { this.appended = element; },
  };
  const overviewButton = { addEventListener() {} };
  const document = {
    querySelector(selector) {
      if (selector === "#content") return content;
      if (selector === '[data-tab="overview"]') return overviewButton;
      return null;
    },
    createElement() { return { className: "", innerHTML: "" }; },
  };
  class MutationObserver { observe() {} }
  const context = {
    document,
    window: { crmDashboardData: { pipeline: {
      stages: { new: 2, contacted: 1, quoted: 1, accepted: 0, live: 1, lost: 0 },
      leadCount: 5, wonCount: 1, conversionPercent: 20,
      weightedPipelineCents: 50000, unweightedPipelineCents: 100000, monthlyLiveCents: 8000,
    } } },
    Intl,
    MutationObserver,
  };
  runInNewContext(dashboardSource, context);

  assert.ok(content.appended);
  assert.match(content.appended.innerHTML, /Pipeline snapshot/u);
  assert.match(content.appended.innerHTML, /20%/u);
  assert.match(content.appended.innerHTML, /Leads by stage/u);
  assert.equal(content.dataset.pipelineInsights, "true");
});

test("owner invoice print view includes balances and escapes stored client text", async () => {
  const listeners = {};
  const button = {
    classList: { toggle() {} },
    addEventListener(name, callback) { listeners[`button:${name}`] = callback; },
  };
  const content = { innerHTML: "", querySelector() { return null; } };
  const identity = { textContent: "Synthetic Owner · owner" };
  let documentHtml = "";
  const finance = {
    quotes: [],
    invoices: [{
      id: "invoice-1", contact_id: "client-1", invoice_number: "SUD-202612-001",
      business_name: "Client <Test>", description: "<script>alert(1)</script>", amount_cents: 10000,
      recorded_amount_cents: 2500, cleared_amount_cents: 1000, issued_on: "2026-12-01",
      due_on: "2026-12-15", status: "issued",
    }],
    payments: [], recurring: [], projects: [],
  };
  const document = {
    querySelector(selector) {
      if (selector === '[data-tab="billing"]') return button;
      if (selector === "#content") return content;
      if (selector === "#who") return identity;
      return null;
    },
    addEventListener(name, callback) { listeners[`document:${name}`] = callback; },
  };
  const printDocument = {
    documentElement: {},
    importNode(node) { return node; },
    replaceChild(node) { documentHtml = node; },
  };
  const printWindow = { document: printDocument };
  class FakeDOMParser { parseFromString(html) { return { documentElement: html }; } }
  class MutationObserver { observe() {} }
  const context = {
    document,
    window: {
      crmListAllContacts: async () => [{
        id: "client-1", business_name: "Client <Test>", first_name: "Sam", surname: "Example",
        email: "sam@example.test", phone: "", location: "Port Alfred",
      }],
      open: () => printWindow,
    },
    api: async () => finance,
    DOMParser: FakeDOMParser,
    Intl,
    MutationObserver,
    setTimeout,
  };
  runInNewContext(source, context);
  listeners["button:click"]();
  await new Promise(resolve => setTimeout(resolve, 0));
  listeners["document:click"]({
    target: { closest: () => ({ dataset: { printInvoice: "invoice-1" } }) },
    preventDefault() {},
  });

  assert.match(documentHtml, /SUD-202612-001/u);
  assert.match(documentHtml, /Balance due/u);
  assert.ok(documentHtml.includes(new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR" }).format(75)));
  assert.match(documentHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.doesNotMatch(documentHtml, /<script>alert/u);
  assert.match(documentHtml, /not represented as a tax invoice/u);
});
