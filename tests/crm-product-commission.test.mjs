import test from "node:test";
import assert from "node:assert/strict";
import { productCommissionApi, loadProductRule } from "../crm-worker/src/product-commission.ts";

function fakeDb(rows = new Map()) {
  const log = [];
  const stmt = (sql) => { let a = []; return {
    bind(...args) { a = args; return this; },
    async first() { const r = rows.get(a[1]); return r ? { ...r } : null; },
    async all() { return { results: [...rows.entries()].map(([product_id, r]) => ({ product_id, ...r })) }; },
    async run() { log.push({ sql, a }); if (sql.includes("DELETE")) rows.delete(a[1]); return { success: true, meta: { changes: 1 } }; },
    _sql: sql, _a: () => a,
  }; };
  return { log, rows, prepare: stmt, async batch(list) { for (const s of list) { const a = s._a(); log.push({ sql: s._sql, a }); if (s._sql.includes("INSERT INTO crm_product_commission")) rows.set(a[1], { mode: a[2], percent_bps: a[3], rand_cents: a[4] }); } return list.map(() => ({ success: true, meta: { changes: 1 } })); } };
}
const owner = { user: { id: "o1", role: "owner" } }, rep = { user: { id: "r1", role: "consultant" } };
const put = (body) => new Request("https://x/api/admin/product-commissions/edit-small", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const first = async () => { const { commissionProducts } = await import("../cloudflare/commission-products.ts"); return commissionProducts()[0].id; };

test("only the owner can read or change product commissions", async () => {
  const db = fakeDb();
  const r = await productCommissionApi(new Request("https://x/api/admin/product-commissions"), "/api/admin/product-commissions", "GET", rep, db);
  assert.equal(r.status, 403);
  const w = await productCommissionApi(put({ mode: "none" }), "/api/admin/product-commissions/x", "PUT", rep, db);
  assert.equal(w.status, 403);
  assert.equal(await productCommissionApi(new Request("https://x/api/other"), "/api/other", "GET", owner, db), null);
});

test("owner sets a percentage, a rand amount and none, and bad values are refused", async () => {
  const db = fakeDb(); const id = await first(); const path = `/api/admin/product-commissions/${id}`;
  const send = (body) => productCommissionApi(put(body), path, "PUT", owner, db);
  assert.equal((await send({ mode: "percent", percent: 12.5 })).status, 200);
  assert.deepEqual(await loadProductRule(db, id), { mode: "percent", bps: 1250 });
  assert.equal((await send({ mode: "rand", rand: 250 })).status, 200);
  assert.deepEqual(await loadProductRule(db, id), { mode: "rand", cents: 25000 });
  assert.equal((await send({ mode: "none" })).status, 200);
  assert.deepEqual(await loadProductRule(db, id), { mode: "none" });
  for (const bad of [{ mode: "percent", percent: 101 }, { mode: "percent", percent: -1 }, { mode: "percent", percent: 1.234 }, { mode: "rand", rand: 100001 }, { mode: "rand" }, { mode: "bonus" }, {}]) {
    assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
  }
  const unknown = await productCommissionApi(put({ mode: "none" }), "/api/admin/product-commissions/not-a-product", "PUT", owner, db);
  assert.equal(unknown.status, 404);
  assert.ok(db.log.some((l) => l.sql.includes("crm_audit_events")));
});

test("clearing a choice goes back to the agreement rate", async () => {
  const db = fakeDb(); const id = await first(); const path = `/api/admin/product-commissions/${id}`;
  await productCommissionApi(put({ mode: "none" }), path, "PUT", owner, db);
  const del = await productCommissionApi(new Request("https://x" + path, { method: "DELETE" }), path, "DELETE", owner, db);
  assert.equal(del.status, 200);
  assert.equal(await loadProductRule(db, id), null);
  assert.equal(await loadProductRule(db, ""), null);
});
