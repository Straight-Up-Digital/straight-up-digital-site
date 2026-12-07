import test from "node:test";
import assert from "node:assert/strict";
import { sweepsApi, parseSerpResults, dailyCap } from "../crm-worker/src/sweeps.ts";

const db = (n = 0) => ({ prepare(sql) { return { bind() { return this; }, async first() { return /COUNT/u.test(sql) ? { n } : null; }, async all() { return { results: [] }; }, async run() { return { meta: { changes: 1 } }; } }; } });
const req = (body) => new Request("https://c/api/admin/sweeps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const owner = { user: { id: "u", role: "owner" } };

test("parses and de-duplicates Google Maps results", () => {
  const out = parseSerpResults({ local_results: [{ title: "Joe Plumbing", place_id: "a", phone: "082 123 4567", website: "https://joe.co.za", rating: 4.5, reviews: 10, type: "Plumber" }, { title: "Joe Plumbing", place_id: "a" }, { title: "", place_id: "b" }, { title: "No Phone", place_id: "c" }] });
  assert.equal(out.length, 2);
  assert.equal(out[1].website, "");
  assert.deepEqual(parseSerpResults(null), []);
});

test("daily cap defaults to 25 and honours the setting", () => {
  assert.equal(dailyCap({}), 25);
  assert.equal(dailyCap({ SWEEP_DAILY_CAP: "10" }), 10);
  assert.equal(dailyCap({ SWEEP_DAILY_CAP: "99999" }), 25);
});

test("consultants cannot sweep and other paths are ignored", async () => {
  assert.equal((await sweepsApi(req({}), "/api/admin/sweeps", "POST", { user: { id: "u", role: "consultant" } }, { CRM_DB: db() })).status, 403);
  assert.equal(await sweepsApi(req({}), "/api/other", "POST", owner, { CRM_DB: db() }), null);
});

test("validates input, needs a key, and stops at the cap before any request", async () => {
  assert.equal((await sweepsApi(req({ town: "x", niche: "" }), "/api/admin/sweeps", "POST", owner, { CRM_DB: db() })).status, 400);
  assert.equal((await sweepsApi(req({ town: "Port Alfred", niche: "plumber" }), "/api/admin/sweeps", "POST", owner, { CRM_DB: db() })).status, 503);
  let called = 0;
  const r = await sweepsApi(req({ town: "Port Alfred", niche: "plumber" }), "/api/admin/sweeps", "POST", owner, { CRM_DB: db(25), SERPAPI_KEY: "k" }, async () => { called++; return new Response("{}"); });
  assert.equal(r.status, 429);
  assert.equal(called, 0);
});
