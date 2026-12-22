export type ProductRule = { mode: "percent"; bps: number } | { mode: "rand"; cents: number } | { mode: "none" };
export type LeadTier = "tier1" | "tier2" | "tier3" | "unknown";
export type CommissionItem = "once_off" | "annual_hosting" | "monthly_hosting_first" | "monthly_hosting_trail" | "retainer_trail";
export type AgreementTerms = {
  once_off_bps: number;
  annual_hosting_bps: number;
  monthly_hosting_first_bps: number;
  monthly_hosting_trail_bps: number;
  retainer_trail_bps: number;
  audit_conversion_bonus_cents: number;
  audit_conversion_days: number;
  tier3_multiplier_bps: number;
  clawback_days: number;
  payout_day: number;
};
export type VerifiedAgreement = {
  id: string;
  version: string;
  userId: string;
  verifiedAt: string;
  effectiveFrom: string;
  effectiveTo?: string;
  active: boolean;
  terms: AgreementTerms;
};
export type CommissionInput = {
  agreement: VerifiedAgreement | null;
  representativeId: string;
  assignedRepresentativeId: string | null;
  leadTier: LeadTier;
  leadSource: string;
  item: CommissionItem;
  amountCents: number;
  vatCents: number;
  passThroughCents: number;
  clearedAt: string;
  bonusAvailable?: boolean;
  auditConversionDays?: number | null;
  auditConversionId?: string | null;
  /** The owner's choice for this product: a percentage, a fixed rand amount, or none. Missing means the agreement rate applies. */
  productRule?: ProductRule | null;
};
export type BundleCommissionInput = Omit<CommissionInput, "item"> & {
  buildListAmountCents: number;
  annualHostingListAmountCents: number;
};
export type CommissionResult = {
  eligible: true;
  netCollectedCents: number;
  vatExcludedCents: number;
  passThroughExcludedCents: number;
  rateBps: number;
  sourceMultiplierBps: number;
  baseCommissionCents: number;
  auditBonusCents: number;
  commissionCents: number;
  agreementId: string;
  agreementVersion: string;
  payoutDueOn: string;
  clawbackUntil: string;
  auditConversionId: string | null;
  calcMode: "percent" | "rand";
  fixedAmountCents: number;
} | { eligible: false; reason: string };
export type BundleCommissionResult =
  | { eligible: true; components: Array<{ item: "once_off" | "annual_hosting"; result: Extract<CommissionResult, { eligible: true }> }> }
  | { eligible: false; reason: string };

const DENIED = (reason: string): CommissionResult => ({ eligible: false, reason });
const dateOnly = (date: Date): string => date.toISOString().slice(0, 10);
function validDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && dateOnly(date) === value;
}
function validTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && validDateOnly(value.slice(0, 10));
}
function moneyRate(baseCents: number, rateBps: number): number {
  return Math.floor((baseCents * rateBps + 5_000) / 10_000);
}
function proportionalShare(total: number, weight: number, totalWeight: bigint): number {
  const numerator = BigInt(total) * BigInt(weight);
  return Number((numerator + totalWeight / 2n) / totalWeight);
}
function validTerms(t: AgreementTerms): boolean {
  return [t.once_off_bps, t.annual_hosting_bps, t.monthly_hosting_first_bps, t.monthly_hosting_trail_bps, t.retainer_trail_bps, t.audit_conversion_bonus_cents, t.audit_conversion_days, t.tier3_multiplier_bps, t.clawback_days, t.payout_day].every(Number.isSafeInteger)
    && [t.once_off_bps, t.annual_hosting_bps, t.monthly_hosting_first_bps, t.monthly_hosting_trail_bps, t.retainer_trail_bps, t.audit_conversion_bonus_cents, t.audit_conversion_days, t.tier3_multiplier_bps, t.clawback_days].every(x => x >= 0)
    && t.tier3_multiplier_bps <= 10_000 && t.payout_day >= 1 && t.payout_day <= 28;
}

/**
 * Calculate one ledger row from one cleared payment instalment. The caller must
 * load `agreement` by its `user_id` and only pass an active, verified agreement.
 * No representative-level default rates are applied when the agreement is absent.
 */
export function calculateCommission(input: CommissionInput): CommissionResult {
  const { agreement: a } = input;
  if (!a || !a.active || !a.verifiedAt || !a.id || !a.version) return DENIED("verified_agreement_required");
  if (!validTimestamp(a.verifiedAt) || !validDateOnly(a.effectiveFrom)
    || (a.effectiveTo !== undefined && !validDateOnly(a.effectiveTo))
    || (a.effectiveTo !== undefined && a.effectiveTo < a.effectiveFrom)) return DENIED("invalid_agreement_dates");
  if (a.userId !== input.representativeId || input.assignedRepresentativeId !== input.representativeId) return DENIED("representative_not_assigned");
  if (!validTerms(a.terms)) return DENIED("invalid_agreement_terms");
  if (!Number.isSafeInteger(input.amountCents) || !Number.isSafeInteger(input.vatCents) || !Number.isSafeInteger(input.passThroughCents) || input.amountCents <= 0 || input.vatCents < 0 || input.passThroughCents < 0) return DENIED("invalid_payment_amount");
  if (!validTimestamp(input.clearedAt)) return DENIED("cleared_payment_required");
  const cleared = new Date(input.clearedAt);
  if (dateOnly(cleared) < a.effectiveFrom || (a.effectiveTo && dateOnly(cleared) > a.effectiveTo)) return DENIED("agreement_not_effective");
  const net = input.amountCents - input.vatCents - input.passThroughCents;
  if (net <= 0) return DENIED("no_net_collected_revenue");

  const isWebsiteInbound = input.leadSource === "website_inbound";
  if ((isWebsiteInbound && input.leadTier !== "tier3") || (input.leadTier === "tier3" && !isWebsiteInbound)) return DENIED("source_tier_mismatch");
  if (isWebsiteInbound && !input.assignedRepresentativeId) return DENIED("unassigned_website_lead");
  if (!["tier1", "tier2", "tier3"].includes(input.leadTier)) return DENIED("verified_lead_tier_required");

  const standardRate: Record<CommissionItem, number> = {
    once_off: a.terms.once_off_bps,
    annual_hosting: a.terms.annual_hosting_bps,
    // There is no special first-month rate: every monthly hosting payment pays the same flat rate.
    monthly_hosting_first: a.terms.monthly_hosting_trail_bps,
    monthly_hosting_trail: a.terms.monthly_hosting_trail_bps,
    retainer_trail: a.terms.retainer_trail_bps,
  };
  const rule = input.productRule ?? null;
  if (rule && rule.mode === "none") return DENIED("no_commission_for_product");
  if (rule && rule.mode === "percent" && (!Number.isSafeInteger(rule.bps) || rule.bps < 0 || rule.bps > 10_000)) return DENIED("invalid_product_rule");
  if (rule && rule.mode === "rand" && (!Number.isSafeInteger(rule.cents) || rule.cents < 0)) return DENIED("invalid_product_rule");
  const rateBps = rule && rule.mode === "percent" ? rule.bps : rule && rule.mode === "rand" ? 0 : standardRate[input.item];
  const sourceMultiplierBps = input.leadTier === "tier3" ? a.terms.tier3_multiplier_bps : 10_000;
  const effectiveRateBps = Math.floor((rateBps * sourceMultiplierBps + 5_000) / 10_000);
  // A rand amount can never be more than what was actually collected (after VAT and pass-through costs).
  const fixedAmountCents = rule && rule.mode === "rand" ? Math.min(rule.cents, net) : 0;
  const baseCommissionCents = rule && rule.mode === "rand" ? moneyRate(fixedAmountCents, sourceMultiplierBps) : moneyRate(net, effectiveRateBps);
  const withinWindow = input.auditConversionDays !== null && input.auditConversionDays !== undefined
    && Number.isInteger(input.auditConversionDays) && input.auditConversionDays >= 0 && input.auditConversionDays <= a.terms.audit_conversion_days;
  const auditId = typeof input.auditConversionId === "string" ? input.auditConversionId.trim() : "";
  const hasUniqueAuditId = auditId.length > 0 && auditId.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(auditId);
  const auditBonusCents = input.leadTier !== "tier3" && input.bonusAvailable === true && withinWindow && hasUniqueAuditId
    ? a.terms.audit_conversion_bonus_cents : 0;
  const payout = new Date(Date.UTC(cleared.getUTCFullYear(), cleared.getUTCMonth() + 1, a.terms.payout_day));
  const clawback = new Date(cleared.getTime());
  clawback.setUTCDate(clawback.getUTCDate() + a.terms.clawback_days);
  return {
    eligible: true,
    netCollectedCents: net,
    vatExcludedCents: input.vatCents,
    passThroughExcludedCents: input.passThroughCents,
    rateBps,
    sourceMultiplierBps,
    baseCommissionCents,
    auditBonusCents,
    commissionCents: baseCommissionCents + auditBonusCents,
    agreementId: a.id,
    agreementVersion: a.version,
    payoutDueOn: dateOnly(payout),
    clawbackUntil: dateOnly(clawback),
    auditConversionId: auditBonusCents > 0 ? auditId : null,
    calcMode: rule && rule.mode === "rand" ? "rand" : "percent",
    fixedAmountCents,
  };
}

/**
 * Split a single bundle payment in proportion to its undiscounted build and
 * first-year hosting prices, then apply each signed-agreement rate separately.
 */
export function calculateBundleCommission(input: BundleCommissionInput): BundleCommissionResult {
  if (!Number.isSafeInteger(input.buildListAmountCents) || input.buildListAmountCents <= 0
    || !Number.isSafeInteger(input.annualHostingListAmountCents) || input.annualHostingListAmountCents <= 0) {
    return { eligible: false, reason: "invalid_bundle_components" };
  }
  if (!Number.isSafeInteger(input.amountCents) || !Number.isSafeInteger(input.vatCents) || !Number.isSafeInteger(input.passThroughCents)
    || input.amountCents <= 0 || input.vatCents < 0 || input.passThroughCents < 0
    || input.vatCents + input.passThroughCents >= input.amountCents) {
    return { eligible: false, reason: input.amountCents - input.vatCents - input.passThroughCents <= 0 ? "no_net_collected_revenue" : "invalid_payment_amount" };
  }

  const buildWeight = BigInt(input.buildListAmountCents);
  const hostingWeight = BigInt(input.annualHostingListAmountCents);
  const totalWeight = buildWeight + hostingWeight;
  const buildAmount = proportionalShare(input.amountCents, input.buildListAmountCents, totalWeight);
  const buildVat = proportionalShare(input.vatCents, input.buildListAmountCents, totalWeight);
  const buildPassThrough = proportionalShare(input.passThroughCents, input.buildListAmountCents, totalWeight);
  const componentInputs: Array<{ item: "once_off" | "annual_hosting"; amountCents: number; vatCents: number; passThroughCents: number }> = [
    { item: "once_off", amountCents: buildAmount, vatCents: buildVat, passThroughCents: buildPassThrough },
    {
      item: "annual_hosting",
      amountCents: input.amountCents - buildAmount,
      vatCents: input.vatCents - buildVat,
      passThroughCents: input.passThroughCents - buildPassThrough,
    },
  ];
  const components: Array<{ item: "once_off" | "annual_hosting"; result: Extract<CommissionResult, { eligible: true }> }> = [];
  for (const component of componentInputs) {
    if (component.amountCents <= component.vatCents + component.passThroughCents) continue;
    const componentWeight = component.item === "once_off" ? input.buildListAmountCents : input.annualHostingListAmountCents;
    const productRule = input.productRule && input.productRule.mode === "rand"
      ? { mode: "rand" as const, cents: proportionalShare(input.productRule.cents, componentWeight, totalWeight) }
      : input.productRule;
    const result = calculateCommission({
      ...input,
      productRule,
      item: component.item,
      amountCents: component.amountCents,
      vatCents: component.vatCents,
      passThroughCents: component.passThroughCents,
      bonusAvailable: component.item === "once_off" && input.bonusAvailable === true,
      auditConversionDays: component.item === "once_off" ? input.auditConversionDays : null,
      auditConversionId: component.item === "once_off" ? input.auditConversionId : null,
    });
    if (!result.eligible) return result;
    if (result.commissionCents > 0) components.push({ item: component.item, result });
  }
  return components.length ? { eligible: true, components } : { eligible: false, reason: "zero_commission" };
}
