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
};
export type CommissionResult = {
  eligible: true;
  netCollectedCents: number;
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
} | { eligible: false; reason: string };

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
    monthly_hosting_first: a.terms.monthly_hosting_first_bps,
    monthly_hosting_trail: a.terms.monthly_hosting_trail_bps,
    retainer_trail: a.terms.retainer_trail_bps,
  };
  const rateBps = standardRate[input.item];
  const sourceMultiplierBps = input.leadTier === "tier3" ? a.terms.tier3_multiplier_bps : 10_000;
  const effectiveRateBps = Math.floor((rateBps * sourceMultiplierBps + 5_000) / 10_000);
  const baseCommissionCents = moneyRate(net, effectiveRateBps);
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
  };
}
