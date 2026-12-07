import type { CloudflareWorkerEnv, D1DatabaseBinding, D1StatementBinding } from "./types.ts";

export interface RevenueMetricEvent {
  reference: string;
  planCode: string | null;
  amountSubunit: number;
  currency: "ZAR";
  occurredAt: string;
}

export interface SubscriptionSignupMetricEvent {
  subscriptionCode: string;
  planCode: string | null;
  amountSubunit: number;
  currency: "ZAR";
  occurredAt: string;
}

export interface PaystackMetricsSummary {
  totals: { revenue_subunit: number; successful_charges: number; subscription_signups: number };
  by_plan: Array<{ plan_code: string; revenue_subunit: number; successful_charges: number; subscription_signups: number }>;
}

export interface PaystackMetricsStore {
  recordRevenue(event: RevenueMetricEvent): Promise<"recorded" | "duplicate">;
  recordSubscriptionSignup(event: SubscriptionSignupMetricEvent): Promise<"recorded" | "duplicate">;
  summarize(): Promise<PaystackMetricsSummary>;
}

interface MetricRow extends Record<string, unknown> {
  event_kind: unknown;
  event_key: unknown;
  plan_code: unknown;
  amount_subunit: unknown;
}

const TABLE = "paystack_metrics_events";
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
const PLAN_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;

function databaseFrom(env: Pick<CloudflareWorkerEnv, "APP_ENV" | "PAYMENTS_DB">): D1DatabaseBinding {
  if (env.APP_ENV !== "production" || !env.PAYMENTS_DB) throw new Error("production_payment_store_disabled");
  return env.PAYMENTS_DB;
}

function metricKey(value: string, label: string): string {
  if (!KEY_PATTERN.test(value)) throw new Error(`invalid_${label}`);
  return value;
}

function planCode(value: string | null): string | null {
  if (value === null || value === "") return null;
  if (!PLAN_PATTERN.test(value)) throw new Error("invalid_plan_code");
  return value;
}

function amount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 100) throw new Error("invalid_metric_amount");
  return value;
}

function occurredAt(value: string): string {
  if (!Number.isFinite(Date.parse(value))) throw new Error("invalid_metric_timestamp");
  return value;
}

function resultChanges(result: { meta?: { changes?: number } }): number {
  return result.meta?.changes ?? 0;
}

function addToPlan(map: Map<string, PaystackMetricsSummary["by_plan"][number]>, code: string, field: "revenue_subunit" | "successful_charges" | "subscription_signups", value: number): void {
  const row = map.get(code) ?? { plan_code: code, revenue_subunit: 0, successful_charges: 0, subscription_signups: 0 };
  row[field] += value;
  map.set(code, row);
}

export class D1PaystackMetricsStore implements PaystackMetricsStore {
  private readonly env: Pick<CloudflareWorkerEnv, "APP_ENV" | "PAYMENTS_DB">;

  constructor(env: Pick<CloudflareWorkerEnv, "APP_ENV" | "PAYMENTS_DB">) {
    this.env = env;
  }

  private database(): D1DatabaseBinding {
    return databaseFrom(this.env);
  }

  private async insert(eventKind: "charge" | "subscription_signup", eventKey: string, plan: string | null, amountSubunit: number, occurred: string): Promise<"recorded" | "duplicate"> {
    const statement: D1StatementBinding = this.database()
      .prepare(`INSERT OR IGNORE INTO ${TABLE} (event_kind, event_key, plan_code, amount_subunit, currency, occurred_at) VALUES (?, ?, ?, ?, 'ZAR', ?)`)
      .bind(eventKind, eventKey, plan, amount(amountSubunit), occurredAt(occurred));
    const result = await statement.run();
    return resultChanges(result) > 0 ? "recorded" : "duplicate";
  }

  recordRevenue(event: RevenueMetricEvent): Promise<"recorded" | "duplicate"> {
    return this.insert("charge", metricKey(event.reference, "reference"), planCode(event.planCode), event.amountSubunit, event.occurredAt);
  }

  recordSubscriptionSignup(event: SubscriptionSignupMetricEvent): Promise<"recorded" | "duplicate"> {
    return this.insert("subscription_signup", metricKey(event.subscriptionCode, "subscription_code"), planCode(event.planCode), event.amountSubunit, event.occurredAt);
  }

  async summarize(): Promise<PaystackMetricsSummary> {
    const result = await this.database().prepare(`SELECT event_kind, event_key, plan_code, amount_subunit FROM ${TABLE}`).all<MetricRow>();
    const values = Array.isArray(result.results) ? result.results : [];
    const byPlan = new Map<string, PaystackMetricsSummary["by_plan"][number]>();
    let revenueSubunit = 0;
    let successfulCharges = 0;
    let subscriptionSignups = 0;
    for (const row of values) {
      const kind = row.event_kind;
      const code = typeof row.plan_code === "string" && row.plan_code ? row.plan_code : "unknown";
      const amountSubunit = typeof row.amount_subunit === "number" ? row.amount_subunit : Number(row.amount_subunit);
      if (!Number.isSafeInteger(amountSubunit) || amountSubunit < 0) continue;
      if (kind === "charge") {
        revenueSubunit += amountSubunit;
        successfulCharges += 1;
        addToPlan(byPlan, code, "revenue_subunit", amountSubunit);
        addToPlan(byPlan, code, "successful_charges", 1);
      } else if (kind === "subscription_signup") {
        subscriptionSignups += 1;
        addToPlan(byPlan, code, "subscription_signups", 1);
      }
    }
    return {
      totals: { revenue_subunit: revenueSubunit, successful_charges: successfulCharges, subscription_signups: subscriptionSignups },
      by_plan: [...byPlan.values()].sort((left, right) => left.plan_code.localeCompare(right.plan_code)),
    };
  }
}
