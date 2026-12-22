import { loadProductRule } from "./product-commission.ts";
import {
  calculateBundleCommission,
  calculateCommission,
  type AgreementTerms,
  type CommissionItem,
  type LeadTier,
  type VerifiedAgreement,
} from "./commissions.ts";

type PaymentSession = { user: { id: string; role: string } };
const TENANT = "straight-up-digital";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: HEADERS });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: HEADERS });
const ITEMS: CommissionItem[] = ["once_off", "annual_hosting", "monthly_hosting_first", "monthly_hosting_trail", "retainer_trail"];

function validTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value.slice(0, 10);
}
function parseTerms(raw: string): AgreementTerms | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as AgreementTerms : null;
  } catch { return null; }
}
function daysBetween(startDate: string, endDate: string): number | null {
  const start = Date.parse(`${startDate}T00:00:00.000Z`), end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.floor((end - start) / 86_400_000);
}

export async function clearPaymentApi(request: Request, session: PaymentSession, db: D1Database, paymentId: string): Promise<Response> {
  if (session.user.role !== "owner") return fail(403, "Owner access required");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
  if (Number(request.headers.get("content-length") || 0) > 512) return fail(413, "Request is too large");
  let body: unknown;
  try { body = await request.json(); } catch { return fail(400, "Invalid request"); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) return fail(400, "No payment details may be changed during clearing");

  const payment = await db.prepare(`SELECT id,contact_id,invoice_id,amount_cents,vat_amount_cents,pass_through_amount_cents,
      payment_status,cleared_at,commission_item_type,commission_user_id,commission_source_tier,commission_source_type,
      commission_bundle_build_list_cents,commission_bundle_annual_hosting_list_cents,commission_product_id
    FROM crm_payments WHERE tenant_id=? AND id=?`).bind(TENANT, paymentId).first<{
      id: string; contact_id: string; invoice_id: string | null; amount_cents: number; vat_amount_cents: number; pass_through_amount_cents: number;
      payment_status: string; cleared_at: string; commission_item_type: string; commission_user_id: string;
      commission_source_tier: string; commission_source_type: string; commission_bundle_build_list_cents: number;
      commission_bundle_annual_hosting_list_cents: number; commission_product_id: string;
    }>();
  if (!payment) return fail(404, "Payment not found");
  if (["refunded", "reversed"].includes(payment.payment_status)) return fail(409, "A refunded or reversed payment cannot be cleared");
  if (!(["unverified", "cleared"].includes(payment.payment_status))) return fail(409, "Payment status cannot be cleared");
  const isAlreadyCleared = payment.payment_status === "cleared";
  const clearedAt = isAlreadyCleared ? payment.cleared_at : new Date().toISOString();
  if (!validTimestamp(clearedAt)) return fail(409, "A valid cleared timestamp is required before commission can be calculated");

  const itemType = payment.commission_item_type;
  if (itemType && !ITEMS.includes(itemType as CommissionItem)) return fail(409, "Payment has an invalid commission category");
  const hasBundleComponents = payment.commission_bundle_build_list_cents > 0 || payment.commission_bundle_annual_hosting_list_cents > 0;
  if (hasBundleComponents && (itemType !== "once_off" || payment.commission_bundle_build_list_cents <= 0 || payment.commission_bundle_annual_hosting_list_cents <= 0)) {
    return fail(409, "Payment has an invalid bundle commission allocation");
  }
  const expectedItems = hasBundleComponents ? ["once_off", "annual_hosting"] : itemType ? [itemType as CommissionItem] : [];
  if (isAlreadyCleared && !itemType) return ok({ ok: true, paymentStatus: "cleared", commissionCreated: false, commissionReason: "commission_item_not_selected", idempotent: true });

  const existingCommissions = new Map<string, { id: string; commission_amount_cents: number }>();
  if (itemType && payment.commission_user_id) {
    for (const expectedItem of expectedItems) {
      const existing = await db.prepare(`SELECT id,commission_amount_cents FROM crm_commissions
        WHERE tenant_id=? AND payment_id=? AND user_id=? AND item_type=? LIMIT 1`)
        .bind(TENANT, payment.id, payment.commission_user_id, expectedItem).first<{ id: string; commission_amount_cents: number }>();
      if (existing) existingCommissions.set(expectedItem, existing);
    }
  }
  if (!isAlreadyCleared && existingCommissions.size > 0) return fail(409, "Commission rows exist for an uncleared payment; verify the payment ledger before continuing");
  if (isAlreadyCleared && expectedItems.length > 0 && expectedItems.every(expectedItem => existingCommissions.has(expectedItem))) {
    const saved = [...existingCommissions.values()];
    const total = saved.reduce((sum, row) => sum + row.commission_amount_cents, 0);
    return ok({
      ok: true, paymentStatus: "cleared", commissionCreated: false, commissionId: saved[0].id,
      commissionIds: saved.map(row => row.id), commissionCents: total, idempotent: true,
    });
  }

  const commissionEntries: Array<{ item: CommissionItem; result: Extract<ReturnType<typeof calculateCommission>, { eligible: true }>; id: string }> = [];
  let commissionCreated = false;
  let commissionReason = itemType ? "verified_agreement_required" : "commission_item_not_selected";
  let auditConversionId: string | null = null;
  let auditConversionDays: number | null = null;

  if (itemType && payment.commission_user_id) {
    const agreementRow = await db.prepare(`SELECT a.id,a.user_id,a.agreement_version,a.verified_at,a.verified_by_user_id,
        a.effective_from,a.effective_to,a.active,a.terms_json
      FROM crm_commission_agreements a JOIN crm_users u ON u.tenant_id=a.tenant_id AND u.id=a.user_id
      WHERE a.tenant_id=? AND a.user_id=? AND u.role='consultant' AND u.active=1
        AND a.active=1 AND a.verified_at<>'' AND a.verified_by_user_id<>''
        AND a.effective_from<=? AND (a.effective_to='' OR a.effective_to>=?)
      ORDER BY a.effective_from DESC,a.created_at DESC LIMIT 1`)
      .bind(TENANT, payment.commission_user_id, clearedAt.slice(0, 10), clearedAt.slice(0, 10)).first<{
        id: string; user_id: string; agreement_version: string; verified_at: string; verified_by_user_id: string;
        effective_from: string; effective_to: string; active: number; terms_json: string;
      }>();
    if (agreementRow) {
      const terms = parseTerms(agreementRow.terms_json);
      if (!terms) commissionReason = "invalid_agreement_terms";
      else {
        const agreement: VerifiedAgreement = {
          id: agreementRow.id, version: agreementRow.agreement_version, userId: agreementRow.user_id, verifiedAt: agreementRow.verified_at,
          effectiveFrom: agreementRow.effective_from, effectiveTo: agreementRow.effective_to || undefined, active: agreementRow.active === 1, terms,
        };
        if (itemType === "once_off" && payment.invoice_id) {
          const conversion = await db.prepare(`SELECT a.id,a.audit_date,q.accepted_at
            FROM crm_invoices i JOIN crm_quotes q ON q.tenant_id=i.tenant_id AND q.id=i.quote_id AND q.contact_id=i.contact_id
            JOIN crm_audits a ON a.tenant_id=i.tenant_id AND a.contact_id=i.contact_id
            WHERE i.tenant_id=? AND i.id=? AND i.contact_id=? AND q.status='accepted' AND q.accepted_at<>''
              AND a.audit_date<=substr(q.accepted_at,1,10)
            ORDER BY a.audit_date DESC,a.created_at DESC,a.id DESC LIMIT 1`)
            .bind(TENANT, payment.invoice_id, payment.contact_id).first<{ id: string; audit_date: string; accepted_at: string }>();
          if (conversion) {
            auditConversionDays = daysBetween(conversion.audit_date, conversion.accepted_at.slice(0, 10));
            auditConversionId = auditConversionDays === null ? null : conversion.id;
          }
        }
        const bonusAlreadyUsed = auditConversionId
          ? await db.prepare("SELECT id FROM crm_commissions WHERE tenant_id=? AND audit_conversion_id=? AND audit_bonus_cents>0 LIMIT 1").bind(TENANT, auditConversionId).first<{ id: string }>()
          : null;
        const commonInput = {
          agreement, representativeId: payment.commission_user_id, assignedRepresentativeId: payment.commission_user_id,
          leadTier: payment.commission_source_tier as LeadTier, leadSource: payment.commission_source_type,
          amountCents: payment.amount_cents, vatCents: payment.vat_amount_cents,
          passThroughCents: payment.pass_through_amount_cents, clearedAt,
          bonusAvailable: Boolean(auditConversionId) && !bonusAlreadyUsed, auditConversionDays, auditConversionId,
          productRule: await loadProductRule(db, payment.commission_product_id || ""),
        };
        if (hasBundleComponents) {
          const calculation = calculateBundleCommission({
            ...commonInput,
            buildListAmountCents: payment.commission_bundle_build_list_cents,
            annualHostingListAmountCents: payment.commission_bundle_annual_hosting_list_cents,
          });
          if (calculation.eligible) {
            for (const component of calculation.components) {
              if (!existingCommissions.has(component.item)) commissionEntries.push({ item: component.item, result: component.result, id: crypto.randomUUID() });
            }
            commissionReason = commissionEntries.length ? "" : "zero_commission";
            commissionCreated = commissionEntries.length > 0;
          } else commissionReason = calculation.reason;
        } else {
          const calculation = calculateCommission({ ...commonInput, item: itemType as CommissionItem });
          if (calculation.eligible) {
            if (!existingCommissions.has(itemType)) commissionEntries.push({ item: itemType as CommissionItem, result: calculation, id: crypto.randomUUID() });
            commissionReason = commissionEntries.length ? "" : "zero_commission";
            commissionCreated = commissionEntries.length > 0;
          } else commissionReason = calculation.reason;
          }
      }
    }
  } else if (itemType) commissionReason = "representative_not_assigned";

  if (isAlreadyCleared && !commissionCreated) {
    return ok({ ok: true, paymentStatus: "cleared", commissionCreated: false, commissionReason: commissionReason || "no_commission", idempotent: true });
  }

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (!isAlreadyCleared) {
    statements.push(db.prepare("UPDATE crm_payments SET payment_status='cleared',cleared_at=? WHERE tenant_id=? AND id=? AND payment_status='unverified'")
      .bind(clearedAt, TENANT, payment.id));
  }
  if (payment.invoice_id) {
    statements.push(db.prepare(`UPDATE crm_invoices SET status=CASE
        WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM crm_payments WHERE tenant_id=? AND invoice_id=? AND payment_status='cleared')>=amount_cents THEN 'paid'
        ELSE 'part_paid' END
      WHERE tenant_id=? AND id=? AND status<>'void'
        AND EXISTS (SELECT 1 FROM crm_payments WHERE tenant_id=? AND id=? AND payment_status='cleared' AND cleared_at=?)`)
      .bind(TENANT, payment.invoice_id, TENANT, payment.invoice_id, TENANT, payment.id, clearedAt));
  }
  const commissionInsertStart = statements.length;
  for (const entry of commissionEntries) {
    const r = entry.result;
    statements.push(db.prepare(`INSERT INTO crm_commissions (
      tenant_id,id,user_id,contact_id,source_type,source_id,commission_amount_cents,currency,status,agreement_reference,earned_at,paid_at,notes,
      created_by_user_id,created_at,updated_at,item_type,source_tier,rate_bps,source_multiplier_bps,net_collected_cents,vat_excluded_cents,
      pass_through_excluded_cents,audit_bonus_cents,agreement_id,agreement_version,payment_id,payment_reference,payout_due_on,clawback_until,clawback_of_id,audit_conversion_id,calc_mode,fixed_amount_cents)
      SELECT ?,?,?,?,?,?,?,'ZAR','owed',?,?,'','',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?,?,?
      WHERE EXISTS (SELECT 1 FROM crm_payments WHERE tenant_id=? AND id=? AND payment_status='cleared' AND cleared_at=?)`)
      .bind(TENANT, entry.id, payment.commission_user_id, payment.contact_id, payment.commission_source_type, payment.id,
        r.commissionCents, "", clearedAt, session.user.id, now, now, entry.item, payment.commission_source_tier,
        r.rateBps, r.sourceMultiplierBps, r.netCollectedCents, r.vatExcludedCents, r.passThroughExcludedCents,
        r.auditBonusCents, r.agreementId, r.agreementVersion, payment.id, "", r.payoutDueOn, r.clawbackUntil,
        r.auditConversionId || "", r.calcMode, r.fixedAmountCents, TENANT, payment.id, clearedAt));
  }
  const action = commissionCreated ? (isAlreadyCleared ? "payment.commission_reconciled" : "payment.cleared_commission_created") : "payment.cleared";
  const commissionIds = commissionEntries.map(entry => entry.id);
  const metadata = {
    payment_status: "cleared", commission_created: commissionCreated, commission_id: commissionIds[0] || "",
    commission_ids: commissionIds, commission_item_types: commissionEntries.map(entry => entry.item), commission_reason: commissionReason || "",
  };
  statements.push(db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
    SELECT ?,?,?,?,'payment',?,?,? WHERE EXISTS (SELECT 1 FROM crm_payments WHERE tenant_id=? AND id=? AND payment_status='cleared' AND cleared_at=?)`)
    .bind(TENANT, crypto.randomUUID(), session.user.id, action, payment.id, now, JSON.stringify(metadata), TENANT, payment.id, clearedAt));
  const results = await db.batch(statements);
  if (!isAlreadyCleared && results[0]?.meta?.changes !== 1) return fail(409, "Payment status changed; reload and verify it before continuing");
  for (let index = 0; index < commissionEntries.length; index += 1) {
    if (results[commissionInsertStart + index]?.meta?.changes !== 1) return fail(409, "Payment clearing did not produce the expected commission row; reload before retrying");
  }
  return ok({ ok: true, paymentStatus: "cleared", commissionCreated, commissionId: commissionIds[0],
    commissionIds, commissionCents: commissionCreated ? commissionEntries.reduce((sum, entry) => sum + entry.result.commissionCents, 0) : undefined,
    commissionReason: commissionCreated ? undefined : (commissionReason || "no_commission"), idempotent: false });
}
