import { commissionProducts } from "../../cloudflare/commission-products.ts";

type PcSession = { user: { id: string; role: string } };
const TENANT = "straight-up-digital";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: HEADERS });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: HEADERS });

export type ProductRule = { mode: "percent"; bps: number } | { mode: "rand"; cents: number } | { mode: "none" };

export async function loadProductRule(db: D1Database, productId: string): Promise<ProductRule | null> {
  if (!productId) return null;
  const row = await db.prepare("SELECT mode,percent_bps,rand_cents FROM crm_product_commission WHERE tenant_id=? AND product_id=?").bind(TENANT, productId).first<{ mode: string; percent_bps: number; rand_cents: number }>();
  if (!row) return null;
  if (row.mode === "percent") return { mode: "percent", bps: row.percent_bps };
  if (row.mode === "rand") return { mode: "rand", cents: row.rand_cents };
  if (row.mode === "none") return { mode: "none" };
  return null;
}

/** Parse "12.5" style percent into basis points (0 to 10000) without float drift. */
function percentToBps(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) return null;
  const bps = Math.round(v * 100);
  return Math.abs(bps / 100 - v) < 1e-9 ? bps : null;
}
function randToCents(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100_000) return null;
  const cents = Math.round(v * 100);
  return Math.abs(cents / 100 - v) < 1e-9 ? cents : null;
}

export async function productCommissionApi(request: Request, path: string, method: string, session: PcSession, db: D1Database): Promise<Response | null> {
  // Price list for every signed-in user. Prices only, never commission.
  if (path === "/api/pricing" && method === "GET") return ok({ products: commissionProducts().map(({ id, label, group, priceCents }) => ({ id, label, group, priceCents })) });
  const one = path.match(/^\/api\/admin\/product-commissions\/([A-Za-z0-9._-]{1,120})$/u);
  if (path !== "/api/admin/product-commissions" && !one) return null;
  if (session.user.role !== "owner") return fail(403, "Owner access required");
  const products = commissionProducts();
  if (!one) {
    if (method !== "GET") return fail(405, "Method not allowed");
    const rows = await db.prepare("SELECT product_id,mode,percent_bps,rand_cents FROM crm_product_commission WHERE tenant_id=?").bind(TENANT).all<{ product_id: string; mode: string; percent_bps: number; rand_cents: number }>();
    const byId = new Map((rows.results || []).map((r) => [r.product_id, r]));
    return ok({ products: products.map((p) => { const r = byId.get(p.id); return { ...p, rule: r ? { mode: r.mode, percent: r.percent_bps / 100, rand: r.rand_cents / 100 } : null }; }) });
  }
  const productId = one[1];
  if (!products.some((p) => p.id === productId)) return fail(404, "Product not found");
  if (method === "DELETE") {
    await db.prepare("DELETE FROM crm_product_commission WHERE tenant_id=? AND product_id=?").bind(TENANT, productId).run();
    await db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)").bind(TENANT, crypto.randomUUID(), session.user.id, "product_commission.cleared", "product", productId, new Date().toISOString(), "{}").run();
    return ok({ ok: true });
  }
  if (method !== "PUT") return fail(405, "Method not allowed");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
  let body: Record<string, unknown>;
  try { body = JSON.parse(await request.text()); } catch { return fail(400, "Invalid request"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "A JSON object is required");
  const mode = body.mode;
  let bps = 0, cents = 0;
  if (mode === "percent") { const v = percentToBps(body.percent); if (v === null) return fail(400, "Enter a percentage from 0 to 100, with at most 2 decimals"); bps = v; }
  else if (mode === "rand") { const v = randToCents(body.rand); if (v === null) return fail(400, "Enter a rand amount from 0 to 100000, with at most 2 decimals"); cents = v; }
  else if (mode !== "none") return fail(400, "Choose percent, rand or none");
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO crm_product_commission (tenant_id,product_id,mode,percent_bps,rand_cents,updated_by_user_id,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,product_id) DO UPDATE SET mode=excluded.mode,percent_bps=excluded.percent_bps,rand_cents=excluded.rand_cents,updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at`).bind(TENANT, productId, mode, bps, cents, session.user.id, now),
    db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)").bind(TENANT, crypto.randomUUID(), session.user.id, "product_commission.set", "product", productId, now, JSON.stringify({ mode, percent_bps: bps, rand_cents: cents })),
  ]);
  return ok({ ok: true });
}
