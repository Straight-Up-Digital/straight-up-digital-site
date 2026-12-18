import { websiteBuildHostingBundles, websiteHostingBundles } from "../src/data/bundles.ts";
import { hostingAddOns, hostingPlans, monthlyRetainers, onceOffEdits, websiteBuildPackages } from "../src/data/pricing.ts";
import { htmlResponse, jsonResponse, validEmail } from "./http.ts";
import type { PaystackMetricsStore } from "./paystack-metrics-store.ts";
import type { CloudflareWorkerEnv } from "./types.ts";

export type PaymentOrderStatus = "pending" | "paid";

export interface PaymentOrder {
  reference: string;
  productId: string;
  amountSubunit: number;
  currency: "ZAR";
  status: PaymentOrderStatus;
  createdAt: string;
  paidAt?: string;
}

export interface PaymentOrderStore {
  createOrder(order: PaymentOrder): Promise<void>;
  getOrder(reference: string): Promise<PaymentOrder | null>;
  markPaid(reference: string, paidAt: string): Promise<"paid" | "already_paid" | "missing">;
}

export interface PaystackRouteDeps {
  store?: PaymentOrderStore;
  metrics?: PaystackMetricsStore;
  fetcher?: typeof fetch;
  now?: () => number;
  newReference?: () => string;
  crm?: (input: PaidCustomerSyncInput) => Promise<{ contactId: string; duplicate: boolean }>;
}

export type LiveCheckoutProduct = {
  label: string;
  amountSubunit: number;
  kind: "once_off" | "recurring";
  purchaseType: "once_off" | "recurring";
  planCode?: string;
  frequency?: "monthly" | "annual";
};

export type PaidCustomerSyncInput = {
  name: string;
  whatsapp: string;
  email: string;
  reference: string;
  amountSubunit: number;
  currency: "ZAR";
  paidAt: string;
  productId: string;
  product: LiveCheckoutProduct;
  planCode?: string | null;
  consentTextVersion?: string;
  consentRecordedAt?: string;
};

interface TestProduct {
  label: string;
  amountZar: number;
}

const TEST_CATALOG: Record<string, TestProduct> = {
  ...Object.fromEntries(websiteBuildPackages.flatMap((websitePackage) => {
    const milestoneZar = websitePackage.priceZar / 2;
    return [
      [`website-${websitePackage.slug}-deposit`, { label: `${websitePackage.title} 50% start deposit`, amountZar: milestoneZar }],
    ];
  })),
  ...Object.fromEntries(hostingPlans.map((plan) => [`hosting-${plan.slug}-annual`, { label: `${plan.name} annual prepayment`, amountZar: plan.priceAnnualZar }])),
  ...Object.fromEntries(onceOffEdits.map((edit) => [`edit-${edit.slug}`, { label: edit.title, amountZar: edit.priceZar }])),
  ...Object.fromEntries(websiteHostingBundles.map((bundle) => [`bundle-${bundle.slug}-annual`, { label: `${bundle.name} annual bundle`, amountZar: bundle.annual.priceZar }])),
};

const livePlanCodes = {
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
} as const;

/**
 * Paystack plan codes for the recurring add-ons. Create the two plans in the
 * Paystack dashboard (R60 monthly, R149 yearly), paste the codes here and set
 * checkoutReady to true for each in src/data/pricing.ts. Blank means not live.
 */
const addOnPlanCodes: Record<string, string> = {
  "addon-extra-storage-monthly": "PLN_b7d1pqkggn0sp90",
  "addon-extra-domain-annual": "PLN_gl5zas18zw4dl5o",
};

const addOnProducts: Record<string, LiveCheckoutProduct> = Object.fromEntries(
  hostingAddOns.flatMap((addOn): [string, LiveCheckoutProduct][] => {
    if (!addOn.recurring) {
      return [[addOn.productId, { label: addOn.name, amountSubunit: addOn.amountZar * 100, kind: "once_off", purchaseType: "once_off" }]];
    }
    const planCode = addOnPlanCodes[addOn.productId];
    if (!planCode) return [];
    return [[addOn.productId, { label: `${addOn.name} ${addOn.billing}`, amountSubunit: addOn.amountZar * 100, kind: "recurring", purchaseType: "recurring", planCode, frequency: addOn.productId.endsWith("annual") ? "annual" : "monthly" }]];
  }),
);

const recurringProducts: Record<string, LiveCheckoutProduct> = {
  ...Object.fromEntries(hostingPlans.flatMap((plan) => [
    [`hosting-${plan.slug}-monthly`, { label: `${plan.name} monthly hosting`, amountSubunit: plan.priceMonthlyZar * 100, kind: "recurring", purchaseType: "recurring", planCode: livePlanCodes[`hosting-${plan.slug}-monthly` as keyof typeof livePlanCodes], frequency: "monthly" }],
    [`hosting-${plan.slug}-annual`, { label: `${plan.name} annual hosting`, amountSubunit: plan.priceAnnualZar * 100, kind: "recurring", purchaseType: "recurring", planCode: livePlanCodes[`hosting-${plan.slug}-annual` as keyof typeof livePlanCodes], frequency: "annual" }],
  ])),
  ...Object.fromEntries(monthlyRetainers.map((retainer) => {
    const slug = retainer.name.toLowerCase().replaceAll(" ", "-");
    return [`retainer-${slug}-monthly`, { label: `${retainer.name} monthly support`, amountSubunit: retainer.priceZarPerMonth * 100, kind: "recurring", purchaseType: "recurring", planCode: livePlanCodes[`retainer-${slug}-monthly` as keyof typeof livePlanCodes], frequency: "monthly" }];
  })),
  "addon-extra-storage-monthly": { label: "Extra 10 GB storage", amountSubunit: 60 * 100, kind: "recurring", purchaseType: "recurring", planCode: livePlanCodes["addon-extra-storage-monthly"], frequency: "monthly" },
  "addon-extra-domain-annual": { label: "Additional domain extension", amountSubunit: 149 * 100, kind: "recurring", purchaseType: "recurring", planCode: livePlanCodes["addon-extra-domain-annual"], frequency: "annual" },
};

export const LIVE_CATALOGUE: Record<string, LiveCheckoutProduct> = {
  ...Object.fromEntries(websiteBuildPackages.map((websitePackage) => [`website-${websitePackage.slug}-deposit`, {
    label: `${websitePackage.title} 50% start deposit`, amountSubunit: websitePackage.priceZar * 50, kind: "once_off", purchaseType: "once_off",
  }])),
  ...Object.fromEntries(websiteHostingBundles.map((bundle) => [`bundle-${bundle.slug}-annual`, {
    label: `${bundle.name} annual bundle`, amountSubunit: bundle.annual.priceZar * 100, kind: "once_off", purchaseType: "once_off",
  }])),
  ...Object.fromEntries(websiteBuildHostingBundles.map((bundle) => [`bundle-build-${bundle.slug}-annual`, {
    label: `${bundle.name} annual bundle`, amountSubunit: bundle.annual.priceZar * 100, kind: "once_off", purchaseType: "once_off",
  }])),
  ...Object.fromEntries(onceOffEdits.map((edit) => [`edit-${edit.slug}`, {
    label: edit.title, amountSubunit: edit.priceZar * 100, kind: "once_off", purchaseType: "once_off",
  }])),
  "addon-email-migration": { label: "Email migration", amountSubunit: 450 * 100, kind: "once_off", purchaseType: "once_off" },
  ...addOnProducts,
  ...recurringProducts,
};

const PAYSTACK_API = "https://api.paystack.co";
const TEST_CALLBACK_URL = "https://straight-up-digital-migration-test.stjohn-toperformer.workers.dev/api/paystack/callback";
const MAX_CHECKOUT_BODY = 8_192;
const MAX_WEBHOOK_BODY = 32_000;
const REQUEST_TIMEOUT_MS = 8_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const encoder = new TextEncoder();

const notFound = (): Response => new Response(null, {
  status: 404,
  headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
});

const methodNotAllowed = (allow: string): Response => new Response("Method not allowed", {
  status: 405,
  headers: { Allow: allow, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function parseCheckoutCustomer(body: Record<string, unknown>): { name: string; whatsapp: string; email: string } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const whatsapp = typeof body.whatsapp === "string" ? body.whatsapp.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (body.consent_given !== true || name.length < 2 || name.length > 240 || whatsapp.length > 40 || whatsapp.replace(/\D/gu, "").length < 7 || !validEmail(email)) {
    throw new Error("Invalid checkout customer details");
  }
  return { name, whatsapp, email };
}

const testApiSecret = (env: CloudflareWorkerEnv): string | null => {
  const secret = env.PAYSTACK_SECRET_KEY || "";
  return env.APP_ENV === "test" && /^sk_test_[A-Za-z0-9_-]{16,256}$/.test(secret) ? secret : null;
};

const webhookApiSecret = (env: CloudflareWorkerEnv): string | null => {
  const secret = env.PAYSTACK_SECRET_KEY || "";
  if (env.APP_ENV === "test" && /^sk_test_[A-Za-z0-9_-]{16,256}$/.test(secret)) return secret;
  if (env.APP_ENV === "production" && /^sk_live_[A-Za-z0-9_-]{16,256}$/.test(secret)) return secret;
  return null;
};

const safeReference = (value: string): boolean => /^[A-Za-z0-9.=\-]{1,100}$/.test(value);

function fetcherFrom(deps: PaystackRouteDeps): typeof fetch {
  return deps.fetcher ?? globalThis.fetch.bind(globalThis);
}

async function readLimitedBody(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > limit || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return null;
  const bytes = await readLimitedBody(request, MAX_CHECKOUT_BODY);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function parseResponseJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await response.json();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function timeoutSignal(): AbortSignal | undefined {
  return typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined;
}

// Best-effort per-visitor limit on starting checkouts, so nobody can hammer Paystack through us.
// It lives in memory per Worker instance, so pair it with a Cloudflare rate limiting rule on the zone.
const INITIALIZE_LIMIT = 12;
const INITIALIZE_WINDOW_MS = 10 * 60 * 1000;
const initializeHits = new Map<string, { count: number; resetAt: number }>();

function initializeRateLimited(request: Request, nowMs: number): boolean {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  for (const [key, bucket] of initializeHits) if (bucket.resetAt <= nowMs) initializeHits.delete(key);
  const bucket = initializeHits.get(ip);
  if (!bucket) {
    initializeHits.set(ip, { count: 1, resetAt: nowMs + INITIALIZE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > INITIALIZE_LIMIT;
}

export async function handlePaystackInitialize(request: Request, env: CloudflareWorkerEnv, deps: PaystackRouteDeps = {}): Promise<Response> {
  if (env.APP_ENV !== "test" && env.APP_ENV !== "production") return notFound();
  if (request.method !== "POST") return methodNotAllowed("POST");
  const production = env.APP_ENV === "production";
  const secret = production ? webhookApiSecret(env) : testApiSecret(env);
  if (!secret || (!production && !deps.store)) return jsonResponse({ ok: false, code: "checkout_unavailable" }, 503);
  if (production && initializeRateLimited(request, (deps.now ?? Date.now)())) {
    return new Response(JSON.stringify({ ok: false, code: "too_many_requests" }), { status: 429, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "600" } });
  }

  const body = await parseJsonBody(request);
  if (!body) return jsonResponse({ ok: false, code: "invalid_request" }, 400);
  let customer: { name: string; whatsapp: string; email: string } | null = null;
  if (production) {
    try { customer = parseCheckoutCustomer(body); }
    catch { return jsonResponse({ ok: false, code: "invalid_checkout_customer" }, 422); }
  }
  const email = customer?.email || (typeof body.email === "string" ? body.email.trim().toLowerCase() : "");
  const productId = typeof body.product_id === "string" ? body.product_id.trim() : "";
  const liveProduct = production ? LIVE_CATALOGUE[productId] : undefined;
  const testProduct = production ? undefined : TEST_CATALOG[productId];
  const product = liveProduct || testProduct;
  if (!validEmail(email) || !product) return jsonResponse({ ok: false, code: "invalid_checkout_details" }, 422);

  const amountSubunit = liveProduct ? liveProduct.amountSubunit : Math.round(testProduct!.amountZar * 100);
  if (!Number.isSafeInteger(amountSubunit) || amountSubunit < 100) return jsonResponse({ ok: false, code: "invalid_catalog_amount" }, 503);
  const reference = (deps.newReference ?? (() => `sud-${production ? "live" : "test"}-${crypto.randomUUID()}`))();
  if (!safeReference(reference)) return jsonResponse({ ok: false, code: "checkout_unavailable" }, 503);

  let paystackResponse: Response;
  try {
    const signal = timeoutSignal();
    paystackResponse = await fetcherFrom(deps)(`${PAYSTACK_API}/transaction/initialize`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        email,
        amount: amountSubunit,
        currency: "ZAR",
        reference,
        callback_url: production ? "https://straightupdigital.co.za/api/paystack/callback" : TEST_CALLBACK_URL,
        ...(liveProduct?.kind === "recurring" ? { plan: liveProduct.planCode } : {}),
        metadata: {
          product_id: productId,
          app_environment: env.APP_ENV,
          ...(liveProduct ? { customer_name: customer?.name, customer_whatsapp: customer?.whatsapp, purchase_type: liveProduct.purchaseType, frequency: liveProduct.frequency || "", consent_given: true, consent_text_version: "checkout-v1" } : {}),
        },
      }),
      ...(signal ? { signal } : {}),
    });
  } catch {
    console.warn(JSON.stringify({ event: "paystack_test_initialize_failed", reason: "upstream_unavailable" }));
    return jsonResponse({ ok: false, code: "checkout_temporarily_unavailable" }, 502);
  }

  const payload = await parseResponseJson(paystackResponse);
  const data = payload && isRecord(payload.data) ? payload.data : null;
  let authorizationUrl = "";
  try {
    const parsedUrl = new URL(typeof data?.authorization_url === "string" ? data.authorization_url : "");
    if (parsedUrl.protocol === "https:" && parsedUrl.hostname === "checkout.paystack.com" && !parsedUrl.username && !parsedUrl.password) authorizationUrl = parsedUrl.toString();
  } catch {
    // An invalid or unexpected redirect host is rejected below.
  }
  if (!paystackResponse.ok || payload?.status !== true || !data || !authorizationUrl || data.reference !== reference) {
    console.warn(JSON.stringify({ event: "paystack_test_initialize_failed", reason: "invalid_upstream_response" }));
    return jsonResponse({ ok: false, code: "checkout_temporarily_unavailable" }, 502);
  }

  const order: PaymentOrder = {
    reference,
    productId,
    amountSubunit,
    currency: "ZAR",
    status: "pending",
    createdAt: new Date((deps.now ?? Date.now)()).toISOString(),
  };
  if (!production) {
    try {
      await deps.store!.createOrder(order);
    } catch {
      console.error(JSON.stringify({ event: "paystack_test_order_store_failed" }));
      return jsonResponse({ ok: false, code: "checkout_temporarily_unavailable" }, 503);
    }
  }

  return jsonResponse({
    ok: true,
    authorization_url: authorizationUrl,
    reference,
    product_id: productId,
    amount_subunit: amountSubunit,
    currency: "ZAR",
    test_mode: !production,
    purchase_type: liveProduct?.purchaseType || "once_off",
  });
}

interface VerifiedTransaction {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  domain: string;
  paidAt: string | null;
}

type VerificationResult =
  | { kind: "success"; transaction: VerifiedTransaction }
  | { kind: "not_paid"; status: string }
  | { kind: "mismatch" }
  | { kind: "unavailable" };

async function verifyTransaction(reference: string, order: PaymentOrder, env: CloudflareWorkerEnv, deps: PaystackRouteDeps): Promise<VerificationResult> {
  const secret = testApiSecret(env);
  if (!secret) return { kind: "unavailable" };
  let response: Response;
  try {
    const signal = timeoutSignal();
    response = await fetcherFrom(deps)(`${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { kind: "unavailable" };
  }
  if (!response.ok) return { kind: "unavailable" };
  const payload = await parseResponseJson(response);
  const data = payload && isRecord(payload.data) ? payload.data : null;
  if (payload?.status !== true || !data || data.reference !== reference || data.domain !== "test" || typeof data.status !== "string") return { kind: "mismatch" };
  if (data.status !== "success") return { kind: "not_paid", status: data.status };
  if (data.amount !== order.amountSubunit || data.currency !== order.currency) return { kind: "mismatch" };
  return {
    kind: "success",
    transaction: {
      reference,
      status: data.status,
      amount: data.amount as number,
      currency: data.currency as string,
      domain: data.domain as string,
      paidAt: typeof data.paid_at === "string" ? data.paid_at : null,
    },
  };
}

const paymentResultPage = (paid: boolean, status = 200): Response => {
  const title = paid ? "Payment verified" : "Payment not confirmed";
  const detail = paid
    ? "Paystack confirmed this payment. Straight Up Digital will contact you using the details you supplied at checkout."
    : "Paystack has not confirmed a successful payment. No service has been marked as paid.";
  return htmlResponse(`<!doctype html><html lang="en-ZA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | Straight Up Digital</title><meta name="robots" content="noindex"><style>body{margin:0;background:#080a09;color:#f2f4ef;font-family:system-ui,sans-serif;line-height:1.6}main{max-width:620px;margin:0 auto;padding:64px 24px}h1{font-size:1.8rem;line-height:1.1}p{color:#c9cfcb}a{color:#a8ff65}</style></head><body><main><h1>${title}</h1><p>${detail}</p><p><a href="/pricing">Return to pricing</a></p></main></body></html>`, status);
};

export async function handlePaystackCallback(request: Request, env: CloudflareWorkerEnv, deps: PaystackRouteDeps = {}): Promise<Response> {
  if (env.APP_ENV !== "test" && env.APP_ENV !== "production") return notFound();
  if (request.method !== "GET") return methodNotAllowed("GET");
  if (env.APP_ENV === "production") {
    if (!webhookApiSecret(env)) return paymentResultPage(false, 503);
    const reference = new URL(request.url).searchParams.get("reference") || "";
    if (!safeReference(reference)) return paymentResultPage(false, 400);
    const transaction = await verifyLiveMetricTransaction(reference, env, deps);
    return paymentResultPage(Boolean(transaction), transaction ? 200 : 503);
  }
  const secret = testApiSecret(env);
  if (!secret || !deps.store) return paymentResultPage(false, 503);
  const reference = new URL(request.url).searchParams.get("reference") || "";
  if (!safeReference(reference)) return paymentResultPage(false, 400);

  let order: PaymentOrder | null;
  try { order = await deps.store.getOrder(reference); }
  catch { return paymentResultPage(false, 503); }
  if (!order) return paymentResultPage(false, 404);

  const result = await verifyTransaction(reference, order, env, deps);
  if (result.kind === "unavailable") return paymentResultPage(false, 503);
  if (result.kind !== "success") return paymentResultPage(false, result.kind === "mismatch" ? 409 : 200);

  try {
    const stored = await deps.store.markPaid(reference, result.transaction.paidAt || new Date((deps.now ?? Date.now)()).toISOString());
    return stored === "missing" ? paymentResultPage(false, 503) : paymentResultPage(true);
  } catch {
    return paymentResultPage(false, 503);
  }
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacSha512Hex(secret: string, bytes: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const input = new Uint8Array(bytes.byteLength);
  input.set(bytes);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, input.buffer as ArrayBuffer)));
}

function constantTimeHexEqual(expected: string, supplied: string): boolean {
  if (!/^[a-f0-9]{128}$/i.test(expected) || !/^[a-f0-9]{128}$/i.test(supplied)) return false;
  const left = expected.toLowerCase();
  const right = supplied.toLowerCase();
  let difference = 0;
  for (let index = 0; index < 128; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function verifyVersionedSignature(rawBody: Uint8Array, header: string, secrets: string[], nowMs: number): Promise<boolean> {
  if (header.length > 4_096) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name === "t") {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) return false;
      timestamp = Number(value);
    } else if (name === "v1") {
      const colon = value.indexOf(":");
      if (colon < 1) continue;
      const keyId = value.slice(0, colon);
      const signature = value.slice(colon + 1);
      if (/^[A-Za-z0-9_-]{1,100}$/.test(keyId) && /^[a-f0-9]{128}$/i.test(signature)) signatures.push(signature);
    }
  }
  if (timestamp === null || signatures.length === 0 || !Number.isSafeInteger(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const prefix = encoder.encode(`${timestamp}.`);
  const signedBytes = new Uint8Array(prefix.byteLength + rawBody.byteLength);
  signedBytes.set(prefix, 0);
  signedBytes.set(rawBody, prefix.byteLength);
  for (const signingSecret of secrets) {
    if (!signingSecret || signingSecret.length > 512) continue;
    const expected = await hmacSha512Hex(signingSecret, signedBytes);
    for (const signature of signatures) if (constantTimeHexEqual(expected, signature)) return true;
  }
  return false;
}

export async function verifyPaystackWebhookSignature(rawBody: Uint8Array, headers: Headers, env: CloudflareWorkerEnv, nowMs = Date.now()): Promise<boolean> {
  const versionedHeader = headers.get("paystack-signature");
  if (versionedHeader) {
    const secrets = [env.PAYSTACK_WEBHOOK_SECRET, env.PAYSTACK_WEBHOOK_PREVIOUS_SECRET]
      .filter((value): value is string => typeof value === "string" && value.length > 0);
    if (!secrets.length) return false;
    return verifyVersionedSignature(rawBody, versionedHeader, secrets, nowMs);
  }

  const legacySignature = headers.get("x-paystack-signature") || "";
  const apiSecret = webhookApiSecret(env);
  if (!apiSecret || !/^[a-f0-9]{128}$/i.test(legacySignature)) return false;
  try {
    const expected = await hmacSha512Hex(apiSecret, rawBody);
    return constantTimeHexEqual(expected, legacySignature);
  } catch {
    return false;
  }
}

export async function handlePaystackWebhook(request: Request, env: CloudflareWorkerEnv, deps: PaystackRouteDeps = {}): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (env.APP_ENV === "production") return handleProductionMetricsWebhook(request, env, deps);
  if (env.APP_ENV !== "test") return notFound();
  if (!testApiSecret(env) || !deps.store) return jsonResponse({ ok: false, code: "webhook_unavailable" }, 503);
  const rawBody = await readLimitedBody(request, MAX_WEBHOOK_BODY);
  if (!rawBody) return jsonResponse({ ok: false, code: "invalid_webhook" }, 413);

  const validSignature = await verifyPaystackWebhookSignature(rawBody, request.headers, env, (deps.now ?? Date.now)());
  if (!validSignature) return jsonResponse({ ok: false, code: "invalid_signature" }, 401);

  let event: unknown;
  try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)); }
  catch { return jsonResponse({ ok: false, code: "invalid_webhook" }, 400); }
  if (!isRecord(event) || typeof event.event !== "string" || !isRecord(event.data)) return jsonResponse({ ok: false, code: "invalid_webhook" }, 400);
  if (event.event !== "charge.success") return jsonResponse({ ok: true, ignored: true });
  const reference = typeof event.data.reference === "string" ? event.data.reference : "";
  if (!safeReference(reference)) return jsonResponse({ ok: true, ignored: true });

  let order: PaymentOrder | null;
  try { order = await deps.store.getOrder(reference); }
  catch { return jsonResponse({ ok: false, code: "order_store_unavailable" }, 503); }
  if (!order) return jsonResponse({ ok: true, ignored: true });

  const result = await verifyTransaction(reference, order, env, deps);
  if (result.kind === "unavailable") return jsonResponse({ ok: false, code: "verification_temporarily_unavailable" }, 503);
  if (result.kind !== "success") return jsonResponse({ ok: true, ignored: true });

  try {
    const stored = await deps.store.markPaid(reference, result.transaction.paidAt || new Date((deps.now ?? Date.now)()).toISOString());
    return stored === "missing"
      ? jsonResponse({ ok: true, ignored: true })
      : jsonResponse({ ok: true, duplicate: stored === "already_paid" });
  } catch {
    return jsonResponse({ ok: false, code: "order_store_unavailable" }, 503);
  }
}

function nestedString(value: unknown, key: string): string | null {
  return isRecord(value) && typeof value[key] === "string" && value[key] ? value[key] as string : null;
}

function nestedAmount(value: unknown): number | null {
  if (!isRecord(value)) return null;
  const amount = typeof value.amount === "number" ? value.amount : Number(value.amount);
  return Number.isSafeInteger(amount) && amount >= 100 ? amount : null;
}

async function verifyLiveMetricTransaction(reference: string, env: CloudflareWorkerEnv, deps: PaystackRouteDeps): Promise<VerifiedTransaction | null> {
  const secret = webhookApiSecret(env);
  if (!secret) return null;
  let response: Response;
  try {
    response = await fetcherFrom(deps)(`${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      ...(timeoutSignal() ? { signal: timeoutSignal() } : {}),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const payload = await parseResponseJson(response);
  const data = payload && isRecord(payload.data) ? payload.data : null;
  const amount = data ? nestedAmount(data) : null;
  if (payload?.status !== true || !data || data.reference !== reference || data.domain !== "live" || data.status !== "success" || data.currency !== "ZAR" || amount === null) return null;
  return {
    reference,
    status: "success",
    amount,
    currency: "ZAR",
    domain: "live",
    paidAt: typeof data.paid_at === "string" ? data.paid_at : null,
  };
}

async function handleProductionMetricsWebhook(request: Request, env: CloudflareWorkerEnv, deps: PaystackRouteDeps): Promise<Response> {
  if (!webhookApiSecret(env) || !deps.metrics) return jsonResponse({ ok: false, code: "webhook_unavailable" }, 503);
  const rawBody = await readLimitedBody(request, MAX_WEBHOOK_BODY);
  if (!rawBody) return jsonResponse({ ok: false, code: "invalid_webhook" }, 413);
  if (!await verifyPaystackWebhookSignature(rawBody, request.headers, env, (deps.now ?? Date.now)())) return jsonResponse({ ok: false, code: "invalid_signature" }, 401);

  let event: unknown;
  try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)); }
  catch { return jsonResponse({ ok: false, code: "invalid_webhook" }, 400); }
  if (!isRecord(event) || typeof event.event !== "string" || !isRecord(event.data)) return jsonResponse({ ok: false, code: "invalid_webhook" }, 400);
  const occurredAt = new Date((deps.now ?? Date.now)()).toISOString();

  if (event.event === "subscription.create") {
    const subscriptionCode = nestedString(event.data, "subscription_code");
    if (!subscriptionCode) return jsonResponse({ ok: true, ignored: true });
    const plan = isRecord(event.data.plan) ? event.data.plan : null;
    const planCode = nestedString(plan, "plan_code") ?? nestedString(event.data, "plan_code");
    const amountSubunit = nestedAmount(event.data) ?? nestedAmount(plan);
    if (amountSubunit === null) return jsonResponse({ ok: true, ignored: true });
    try {
      const stored = await deps.metrics.recordSubscriptionSignup({ subscriptionCode, planCode, amountSubunit, currency: "ZAR", occurredAt });
      return jsonResponse({ ok: true, duplicate: stored === "duplicate" });
    } catch {
      return jsonResponse({ ok: false, code: "metrics_store_unavailable" }, 503);
    }
  }

  if (event.event !== "charge.success") return jsonResponse({ ok: true, ignored: true });
  const reference = nestedString(event.data, "reference");
  if (!reference) return jsonResponse({ ok: true, ignored: true });
  const transaction = await verifyLiveMetricTransaction(reference, env, deps);
  if (!transaction) return jsonResponse({ ok: false, code: "verification_temporarily_unavailable" }, 503);
  const plan = isRecord(event.data.plan) ? event.data.plan : null;
  const planCode = nestedString(plan, "plan_code") ?? nestedString(event.data, "plan_code");
  const metadata = isRecord(event.data.metadata) ? event.data.metadata : null;
  const customer = isRecord(event.data.customer) ? event.data.customer : null;
  // Subscription renewals usually arrive without our checkout metadata, so fall back to the plan code.
  const metadataProductId = nestedString(metadata, "product_id") || "";
  const productId = metadataProductId
    || (planCode ? Object.keys(LIVE_CATALOGUE).find((id) => LIVE_CATALOGUE[id].planCode === planCode) || "" : "");
  const product = LIVE_CATALOGUE[productId];
  if (!product || transaction.amount !== product.amountSubunit || (product.kind === "recurring" && planCode !== product.planCode) || (product.kind === "once_off" && planCode)) {
    return jsonResponse({ ok: false, code: "catalogue_mismatch" }, 422);
  }
  try {
    const stored = await deps.metrics.recordRevenue({ reference, planCode, amountSubunit: transaction.amount, currency: "ZAR", occurredAt: transaction.paidAt || occurredAt });
    if (deps.crm && product) {
      const name = nestedString(metadata, "customer_name") || [nestedString(customer, "first_name"), nestedString(customer, "last_name")].filter(Boolean).join(" ");
      const whatsapp = nestedString(metadata, "customer_whatsapp") || nestedString(customer, "phone") || "";
      const email = nestedString(customer, "email") || "";
      // A renewal is matched to the existing customer by email, so name and WhatsApp may be missing.
      if ((metadataProductId && (!name || !whatsapp)) || !validEmail(email)) throw new Error("verified_payment_customer_details_missing");
      await deps.crm({ name, whatsapp, email, reference, amountSubunit: transaction.amount, currency: "ZAR", paidAt: transaction.paidAt || occurredAt, productId, product, planCode, consentTextVersion: nestedString(metadata, "consent_text_version") || "checkout-v1", consentRecordedAt: transaction.paidAt || occurredAt });
    }
    console.log(JSON.stringify({ event: "paystack_revenue_recorded", entry_point: "paystack_webhook", reference, duplicate: stored === "duplicate", amount_subunit: transaction.amount, plan_code: planCode }));
    return jsonResponse({ ok: true, duplicate: stored === "duplicate" });
  } catch {
    return jsonResponse({ ok: false, code: "metrics_store_unavailable" }, 503);
  }
}

export async function handlePaystackMetrics(request: Request, env: CloudflareWorkerEnv, deps: PaystackRouteDeps = {}): Promise<Response> {
  if (env.APP_ENV !== "production") return notFound();
  if (request.method !== "GET") return methodNotAllowed("GET");
  const configured = env.PAYSTACK_METRICS_TOKEN || "";
  const authorization = request.headers.get("authorization") || "";
  if (!configured || authorization !== `Bearer ${configured}` || !deps.metrics) return jsonResponse({ ok: false, code: "unauthorized" }, 401);
  try {
    return jsonResponse({ ok: true, ...(await deps.metrics.summarize()) });
  } catch {
    return jsonResponse({ ok: false, code: "metrics_store_unavailable" }, 503);
  }
}
