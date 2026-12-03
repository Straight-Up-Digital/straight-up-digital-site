import test from "node:test";
import assert from "node:assert/strict";
import { calculateBundleCommission, calculateCommission } from "../crm-worker/src/commissions.ts";

const agreement = (userId = "synthetic-rep-1") => ({
  id: "synthetic-agreement-1", version: "2026-11", userId, verifiedAt: "2026-11-01T00:00:00.000Z",
  effectiveFrom: "2026-11-01", active: true,
  terms: {
    once_off_bps: 3500, annual_hosting_bps: 3000, monthly_hosting_first_bps: 10000,
    monthly_hosting_trail_bps: 2000, retainer_trail_bps: 2000,
    audit_conversion_bonus_cents: 20000, audit_conversion_days: 30,
    tier3_multiplier_bps: 5000, clawback_days: 60, payout_day: 7,
  },
});
const agreementWith = (overrides) => ({ ...agreement(), ...overrides });
const base = (overrides = {}) => ({
  agreement: agreement(), representativeId: "synthetic-rep-1", assignedRepresentativeId: "synthetic-rep-1",
  leadTier: "tier1", leadSource: "crm_outbound", item: "once_off", amountCents: 150000,
  vatCents: 0, passThroughCents: 0, clearedAt: "2026-11-25T12:00:00.000Z", ...overrides,
});

test("verified Tier 1/2 once-off rate is 35% of net funds and records payout/clawback dates", () => {
  const r = calculateCommission(base({ bonusAvailable: true, auditConversionDays: 30, auditConversionId: "synthetic-audit-1" }));
  assert.equal(r.eligible, true);
  assert.equal(r.netCollectedCents, 150000);
  assert.equal(r.baseCommissionCents, 52500);
  assert.equal(r.auditBonusCents, 20000);
  assert.equal(r.commissionCents, 72500);
  assert.equal(r.auditConversionId, "synthetic-audit-1");
  assert.equal(r.payoutDueOn, "2026-12-07");
  assert.equal(r.clawbackUntil, "2027-01-24");
});

test("each cleared 50/50 instalment is calculated pro-rata from that instalment only", () => {
  const first = calculateCommission(base({ amountCents: 75000 }));
  const second = calculateCommission(base({ amountCents: 75000, clearedAt: "2026-12-03T12:00:00.000Z" }));
  assert.equal(first.eligible && first.baseCommissionCents, 26250);
  assert.equal(second.eligible && second.baseCommissionCents, 26250);
  assert.equal(first.eligible && first.payoutDueOn, "2026-12-07");
  assert.equal(second.eligible && second.payoutDueOn, "2027-01-07");
});

test("audit-conversion bonus requires a unique audit ID and is not inferred for later instalments", () => {
  const withoutId = calculateCommission(base({ bonusAvailable: true, auditConversionDays: 5 }));
  const laterInstalment = calculateCommission(base({ bonusAvailable: false, auditConversionDays: 5, auditConversionId: "synthetic-audit-1", clearedAt: "2026-12-03T12:00:00.000Z" }));
  const invalidId = calculateCommission(base({ bonusAvailable: true, auditConversionDays: 5, auditConversionId: "\n" }));
  assert.equal(withoutId.eligible && withoutId.auditBonusCents, 0);
  assert.equal(laterInstalment.eligible && laterInstalment.auditBonusCents, 0);
  assert.equal(invalidId.eligible && invalidId.auditBonusCents, 0);
});

test("effective-from and effective-to dates are inclusive, with payments outside denied", () => {
  const bounded = { ...agreement(), effectiveTo: "" };
  bounded.effectiveFrom = "2026-11-25";
  bounded.effectiveTo = "2026-12-31";
  assert.equal(calculateCommission(base({ agreement: bounded, clearedAt: "2026-11-25T00:00:00.000Z" })).eligible, true);
  assert.equal(calculateCommission(base({ agreement: bounded, clearedAt: "2026-12-31T23:59:59.000Z" })).eligible, true);
  assert.deepEqual(calculateCommission(base({ agreement: bounded, clearedAt: "2026-11-24T23:59:59.000Z" })), { eligible: false, reason: "agreement_not_effective" });
  assert.deepEqual(calculateCommission(base({ agreement: bounded, clearedAt: "2027-01-01T00:00:00.000Z" })), { eligible: false, reason: "agreement_not_effective" });
});

test("invalid agreement dates and ambiguous payment timestamps cannot calculate commission", () => {
  assert.deepEqual(calculateCommission(base({ agreement: agreementWith({ effectiveFrom: "2026-02-30" }) })), { eligible: false, reason: "invalid_agreement_dates" });
  assert.deepEqual(calculateCommission(base({ agreement: agreementWith({ effectiveTo: "2026-10-31" }) })), { eligible: false, reason: "invalid_agreement_dates" });
  assert.deepEqual(calculateCommission(base({ clearedAt: "2026-11-25T12:00:00" })), { eligible: false, reason: "cleared_payment_required" });
});

test("annual hosting, month-one hosting, hosting trail, and retainer trail use their own verified rates", () => {
  const annual = calculateCommission(base({ item: "annual_hosting", amountCents: 129000 }));
  const first = calculateCommission(base({ item: "monthly_hosting_first", amountCents: 12900 }));
  const trail = calculateCommission(base({ item: "monthly_hosting_trail", amountCents: 12900 }));
  const retainer = calculateCommission(base({ item: "retainer_trail", amountCents: 100000 }));
  assert.equal(annual.eligible && annual.baseCommissionCents, 38700);
  assert.equal(first.eligible && first.baseCommissionCents, 12900);
  assert.equal(trail.eligible && trail.baseCommissionCents, 2580);
  assert.equal(retainer.eligible && retainer.baseCommissionCents, 20000);
});

test("Tier 3 website-inbound leads receive half of standard rates and no audit bonus", () => {
  const r = calculateCommission(base({ leadTier: "tier3", leadSource: "website_inbound", bonusAvailable: true, auditConversionDays: 1 }));
  assert.equal(r.eligible, true);
  assert.equal(r.sourceMultiplierBps, 5000);
  assert.equal(r.baseCommissionCents, 26250);
  assert.equal(r.auditBonusCents, 0);
});

test("commission is denied without this representative's own verified agreement and assignment", () => {
  assert.deepEqual(calculateCommission(base({ agreement: null })), { eligible: false, reason: "verified_agreement_required" });
  assert.deepEqual(calculateCommission(base({ agreement: agreement("synthetic-rep-other") })), { eligible: false, reason: "representative_not_assigned" });
  assert.deepEqual(calculateCommission(base({ assignedRepresentativeId: null, leadTier: "tier3", leadSource: "website_inbound" })), { eligible: false, reason: "representative_not_assigned" });
});

test("commission excludes VAT and pass-through fees, and declines non-cleared or non-positive net funds", () => {
  const r = calculateCommission(base({ amountCents: 120000, vatCents: 15000, passThroughCents: 5000 }));
  assert.equal(r.eligible && r.netCollectedCents, 100000);
  assert.equal(r.eligible && r.baseCommissionCents, 35000);
  assert.deepEqual(calculateCommission(base({ amountCents: 20000, vatCents: 10000, passThroughCents: 10000 })), { eligible: false, reason: "no_net_collected_revenue" });
  assert.deepEqual(calculateCommission(base({ clearedAt: "" })), { eligible: false, reason: "cleared_payment_required" });
});

test("discounted website bundle allocates its paid amount by list price and applies build and annual rates separately", () => {
  const result = calculateBundleCommission({
    ...base({ amountCents: 455000, bonusAvailable: true, auditConversionDays: 30, auditConversionId: "synthetic-bundle-audit" }),
    buildListAmountCents: 350000,
    annualHostingListAmountCents: 129000,
  });
  assert.equal(result.eligible, true);
  if (!result.eligible) return;
  assert.deepEqual(result.components.map(({ item, result: component }) => ({
    item, net: component.netCollectedCents, base: component.baseCommissionCents, bonus: component.auditBonusCents,
  })), [
    { item: "once_off", net: 332463, base: 116362, bonus: 20000 },
    { item: "annual_hosting", net: 122537, base: 36761, bonus: 0 },
  ]);
});

test("bundle allocation proportionally excludes VAT and pass-through fees and suppresses Tier 3 audit bonuses", () => {
  const result = calculateBundleCommission({
    ...base({
      amountCents: 455000, vatCents: 45500, passThroughCents: 10000, leadTier: "tier3",
      leadSource: "website_inbound", bonusAvailable: true, auditConversionDays: 5, auditConversionId: "synthetic-bundle-audit",
    }),
    buildListAmountCents: 350000,
    annualHostingListAmountCents: 129000,
  });
  assert.equal(result.eligible, true);
  if (!result.eligible) return;
  assert.deepEqual(result.components.map(({ item, result: component }) => ({
    item, net: component.netCollectedCents, vat: component.vatExcludedCents,
    passThrough: component.passThroughExcludedCents, bonus: component.auditBonusCents,
  })), [
    { item: "once_off", net: 291910, vat: 33246, passThrough: 7307, bonus: 0 },
    { item: "annual_hosting", net: 107590, vat: 12254, passThrough: 2693, bonus: 0 },
  ]);
  assert.deepEqual(calculateBundleCommission({
    ...base(),
    buildListAmountCents: 0,
    annualHostingListAmountCents: 129000,
  }), { eligible: false, reason: "invalid_bundle_components" });
});
