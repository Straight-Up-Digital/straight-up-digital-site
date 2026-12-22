import test from "node:test";
import assert from "node:assert/strict";
import { extrasApi, publicReportPage, matchPosition, parseMapsResponse, sanitizeExtra } from "../crm-worker/src/extras.ts";
import { encryptVaultPayload, vaultContext } from "../crm-worker/src/vault.ts";

const piiEnv = {
  CRM_PII_ENCRYPTION_KEYRING_JSON: JSON.stringify({ testenc: Buffer.alloc(32, 41).toString("base64url") }),
  CRM_PII_ACTIVE_ENCRYPTION_KEY_ID: "testenc",
  CRM_PII_LOOKUP_KEYRING_JSON: JSON.stringify({ testlookup: Buffer.alloc(32, 42).toString("base64url") }),
  CRM_PII_ACTIVE_LOOKUP_KEY_ID: "testlookup",
};
const owner = { user: { id: "o", role: "owner" } };
const rep = { user: { id: "r", role: "consultant" } };
// Tiny fake D1: handler(sql, args, mode) decides what each statement returns.
function fakeDb(handler) {
  const log = [];
  const make = (sql) => { let a = []; const st = {
    bind(...v) { a = v; return st; },
    async first() { log.push({ sql, a, mode: "first" }); return handler(sql, a, "first") ?? null; },
    async all() { log.push({ sql, a, mode: "all" }); return { results: handler(sql, a, "all") ?? [] }; },
    async run() { log.push({ sql, a, mode: "run" }); handler(sql, a, "run"); return { meta: { changes: 1 } }; },
    _sql: sql, get _a() { return a; },
  }; return st; };
  return { log, prepare: make, async batch(list) { for (const s of list) log.push({ sql: s._sql, a: s._a, mode: "batch" }); return list.map(() => ({ meta: { changes: 1 } })); } };
}
const jsonReq = (path, method, body) => new Request(`https://crm.test${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const encryptContact = async (id, pii) => (await encryptVaultPayload(piiEnv, vaultContext("straight-up-digital", "contact", id), pii)).ciphertext;

test("matching a business in Maps results tolerates punctuation and extra words", () => {
  assert.equal(matchPosition([{ name: "Other Co" }, { name: "Kowie Plumbing & Gas (Pty) Ltd" }], "Kowie Plumbing and Gas"), 2);
  assert.equal(matchPosition([{ name: "Other Co" }], "Kowie Plumbing"), null);
  assert.equal(matchPosition([{ name: "AB" }], "AB"), null);
});
test("a single Maps place is read from place_results", () => {
  const list = parseMapsResponse({ place_results: { title: "Sunny Cafe", rating: 4.6, reviews: 31, place_id: "p1" } });
  assert.equal(list.length, 1); assert.equal(list[0].name, "Sunny Cafe"); assert.equal(list[0].rating, 4.6);
});
test("extra contact details are validated and blank text removes a field", () => {
  assert.deepEqual(sanitizeExtra({ foundVia: " Google Maps ", rating: 4.44, reviewCount: 12, outreachAllowed: true, tiktok: "" }), { value: { foundVia: "Google Maps", rating: 4.4, reviewCount: 12, outreachAllowed: true } });
  assert.ok("error" in sanitizeExtra({ rating: 9 }));
  assert.ok("error" in sanitizeExtra({ secret: "x" }));
  assert.ok("error" in sanitizeExtra({ detailsVerified: "yes" }));
});

test("CSV preview flags bad rows, repeats and keeps good ones", async () => {
  const env = { CRM_DB: fakeDb(() => null), ...piiEnv };
  const rows = [
    { businessName: "Good Co", email: "a@good.co.za", phone: "" },
    { businessName: "X", email: "b@x.co.za" },
    { businessName: "Dup Co", email: "A@GOOD.co.za" },
    { businessName: "No Contact" },
    { businessName: "Bad Email", email: "nope" },
  ];
  const res = await extrasApi(jsonReq("/api/admin/import/preview", "POST", { rows }), "/api/admin/import/preview", "POST", owner, env);
  const data = await res.json();
  assert.deepEqual(data.rows.map((r) => r.status), ["ok", "invalid", "duplicate_in_file", "invalid", "invalid"]);
  assert.equal(data.summary.ok, 1);
});
test("CSV preview refuses reps", async () => {
  const res = await extrasApi(jsonReq("/api/admin/import/preview", "POST", { rows: [{ businessName: "Good Co", email: "a@b.co" }] }), "/api/admin/import/preview", "POST", rep, { CRM_DB: fakeDb(() => null), ...piiEnv });
  assert.equal(res.status, 403);
});

test("next actions lists overdue first and skips first-contact leads that were already messaged", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const c1 = await encryptContact("c1", { businessName: "Late Co", town: "Kenton", phone: "0821234567" });
  const c2 = await encryptContact("c2", { businessName: "New Co", town: "Alice", phone: "" });
  const c3 = await encryptContact("c3", { businessName: "Messaged Co", town: "Alice", phone: "" });
  const db = fakeDb((sql) => sql.includes("FROM crm_contacts c LEFT JOIN crm_pii_vault v") ? [
    { id: "c2", pipeline_stage: "new", next_follow_up_date: "", ciphertext: c2, sent: 0 },
    { id: "c1", pipeline_stage: "contacted", next_follow_up_date: "2020-01-01", ciphertext: c1, sent: 1 },
    { id: "c3", pipeline_stage: "new", next_follow_up_date: "", ciphertext: c3, sent: 2 },
  ] : null);
  const res = await extrasApi(jsonReq("/api/next-actions", "GET"), "/api/next-actions", "GET", owner, { CRM_DB: db, ...piiEnv });
  const data = await res.json();
  assert.deepEqual(data.items.map((i) => [i.businessName, i.kind]), [["Late Co", "overdue"], ["New Co", "first_contact"]]);
  assert.equal(data.today, today);
  assert.ok(!db.log.find((l) => l.mode === "all").sql.includes("c.assigned_user_id=?"), "owner sees every lead");
  await extrasApi(jsonReq("/api/next-actions", "GET"), "/api/next-actions", "GET", rep, { CRM_DB: db, ...piiEnv });
  assert.ok(db.log.filter((l) => l.mode === "all").at(-1).sql.includes("c.assigned_user_id=?"));
});

test("first-contact speed reports the median and those still waiting", async () => {
  const t = (h) => new Date(Date.UTC(2026, 0, 1, h)).toISOString();
  const db = fakeDb(() => [{ created_at: t(0), first_at: t(1) }, { created_at: t(0), first_at: t(5) }, { created_at: t(0), first_at: t(30) }, { created_at: t(0), first_at: null }]);
  const res = await extrasApi(jsonReq("/api/insights/first-contact", "GET"), "/api/insights/first-contact", "GET", owner, { CRM_DB: db, ...piiEnv });
  const d = await res.json();
  assert.equal(d.answered, 3); assert.equal(d.waiting, 1); assert.equal(d.medianHours, 5); assert.equal(d.withinHour, 1); assert.equal(d.withinDay, 2);
});

test("maps check records a not-listed result and uses one credit", async () => {
  const ciphertext = await encryptContact("c1", { businessName: "Hidden Plumbing", town: "Kenton", sector: "plumber" });
  const saved = [];
  const db = fakeDb((sql, a, mode) => {
    if (sql.includes("COUNT(*)")) return { n: 0 };
    if (sql.includes("SELECT v.ciphertext")) return { ciphertext };
    if (sql.includes("INSERT INTO crm_maps_checks")) saved.push(a);
    return null;
  });
  const fetcher = async () => new Response(JSON.stringify({ local_results: [{ title: "Someone Else", place_id: "p1" }] }), { status: 200 });
  const env = { CRM_DB: db, SERPAPI_KEY: "k", ...piiEnv };
  const res = await extrasApi(jsonReq("/api/admin/maps-check", "POST", { contactId: "c1", kind: "listed" }), "/api/admin/maps-check", "POST", owner, env, fetcher);
  const d = await res.json();
  assert.equal(d.status, "not_listed");
  assert.equal(saved[0][3], "not_listed");
  assert.ok(db.log.some((l) => l.sql.includes("INSERT INTO crm_sweep_jobs")), "credit use is recorded");
});
test("maps check needs the SerpApi key and reps can only check their own leads", async () => {
  const env = { CRM_DB: fakeDb(() => null), ...piiEnv };
  assert.equal((await extrasApi(jsonReq("/api/admin/maps-check", "POST", { contactId: "c1", kind: "rank" }), "/api/admin/maps-check", "POST", owner, env)).status, 503);
  assert.equal((await extrasApi(jsonReq("/api/admin/maps-check", "POST", { contactId: "c1", kind: "rank" }), "/api/admin/maps-check", "POST", rep, { ...env, SERPAPI_KEY: "k" })).status, 404);
});

test("a client report link is created, hashed in the database, and shows no business name", async () => {
  const stored = [];
  const summary = JSON.stringify({ host: "kowieplumbing.co.za", checks: [{ key: "https", label: "Secure connection", status: "fail", weight: 10, detail: "No <b>HTTPS</b>", fix: "Install SSL", why: "Trust" }, { key: "h1", label: "Main heading", status: "pass", weight: 5, detail: "", fix: "", why: "" }] });
  let token = "";
  const db = fakeDb((sql, a) => {
    if (sql.includes("FROM crm_contacts c WHERE")) return { x: 1 };
    if (sql.includes("SELECT id FROM crm_audits")) return { id: "a1" };
    if (sql.includes("INSERT INTO crm_audit_shares")) stored.push(a);
    if (sql.includes("FROM crm_audit_shares WHERE")) return { audit_id: "a1", contact_id: "c1", expires_at: new Date(Date.now() + 1e6).toISOString(), revoked_at: "" };
    if (sql.includes("FROM crm_audits WHERE tenant_id=? AND id=? AND contact_id=?") && sql.includes("summary_json")) return { audit_date: "2026-12-09", score: 42, summary_json: summary };
    return null;
  });
  const env = { CRM_DB: db, ...piiEnv };
  const res = await extrasApi(jsonReq("/api/contacts/c1/audits/a1/share", "POST", {}), "/api/contacts/c1/audits/a1/share", "POST", owner, env);
  assert.equal(res.status, 201);
  const data = await res.json();
  token = data.url.split("/report/")[1];
  assert.match(token, /^[A-Za-z0-9_-]{20,}$/u);
  const insert = db.log.find((l) => l.mode === "batch" && l.sql.includes("INSERT INTO crm_audit_shares"));
  assert.notEqual(insert.a[1], token, "the raw token is never stored");
  assert.match(insert.a[1], /^[0-9a-f]{64}$/u);
  const page = await publicReportPage(env, token);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /kowieplumbing\.co\.za/u);
  assert.match(html, /42<\/span> \/ 100/u);
  assert.doesNotMatch(html, /<b>HTTPS<\/b>/u, "findings are escaped");
  assert.match(page.headers.get("x-robots-tag"), /noindex/u);
});
test("an unknown, expired or malformed report link shows a friendly dead page", async () => {
  const db = fakeDb(() => null);
  assert.equal((await publicReportPage({ CRM_DB: db }, "short")).status, 404);
  assert.equal((await publicReportPage({ CRM_DB: db }, "a".repeat(32))).status, 404);
  const expired = fakeDb(() => ({ audit_id: "a", contact_id: "c", expires_at: "2020-01-01T00:00:00.000Z", revoked_at: "" }));
  assert.equal((await publicReportPage({ CRM_DB: expired }, "a".repeat(32))).status, 404);
});

test("merging moves history to the kept lead, fills blanks and removes the other lead", async () => {
  const keep = await encryptContact("k1", { businessName: "Keep Co", firstName: "", surname: "", email: "", phone: "0821234567", location: "", town: "Kenton", websiteUrl: "", sector: "", notes: "Keep note" });
  const gone = await encryptContact("g1", { businessName: "Gone Co", firstName: "Ada", surname: "", email: "ada@x.co.za", phone: "", location: "", town: "", websiteUrl: "gone.co.za", sector: "plumber", notes: "Gone note" });
  const db = fakeDb((sql, a) => sql.includes("FROM crm_contacts c LEFT JOIN") ? (a[1] === "k1" ? { id: "k1", email: "", phone: "tok", quote_amount_cents: null, ciphertext: keep } : { id: "g1", email: "tok", phone: "", quote_amount_cents: 500000, ciphertext: gone }) : null);
  const res = await extrasApi(jsonReq("/api/admin/contacts/merge", "POST", { keepId: "k1", mergeId: "g1" }), "/api/admin/contacts/merge", "POST", owner, { CRM_DB: db, ...piiEnv });
  assert.equal(res.status, 200);
  const sqls = db.log.filter((l) => l.mode === "batch").map((l) => l.sql);
  for (const t of ["crm_activities", "crm_payments", "crm_audits", "crm_quotes", "crm_commissions"]) assert.ok(sqls.some((s) => s.startsWith(`UPDATE ${t} SET contact_id`)), `${t} moved`);
  assert.ok(sqls.some((s) => s.startsWith("DELETE FROM crm_contacts")));
  assert.ok(sqls.at(-2).startsWith("DELETE FROM crm_contacts"));
  assert.equal((await extrasApi(jsonReq("/api/admin/contacts/merge", "POST", { keepId: "k1", mergeId: "k1" }), "/api/admin/contacts/merge", "POST", owner, { CRM_DB: db, ...piiEnv })).status, 400);
  assert.equal((await extrasApi(jsonReq("/api/admin/contacts/merge", "POST", { keepId: "k1", mergeId: "g1" }), "/api/admin/contacts/merge", "POST", { user: { id: "a", role: "admin" } }, { CRM_DB: db, ...piiEnv })).status, 403);
});

test("monthly report hides commission from admins who are not the owner", async () => {
  const db = fakeDb(() => ({ n: 3 }));
  const admin = { user: { id: "a", role: "admin" } };
  const r1 = await (await extrasApi(jsonReq("/api/admin/monthly-report?month=2026-11", "GET"), "/api/admin/monthly-report", "GET", admin, { CRM_DB: db, ...piiEnv })).json();
  assert.equal(r1.commissionCents, null); assert.equal(r1.newLeads, 3);
  const r2 = await (await extrasApi(jsonReq("/api/admin/monthly-report?month=2026-11", "GET"), "/api/admin/monthly-report", "GET", owner, { CRM_DB: db, ...piiEnv })).json();
  assert.equal(r2.commissionCents, 3);
  assert.equal((await extrasApi(jsonReq("/api/admin/monthly-report?month=2026-13", "GET"), "/api/admin/monthly-report", "GET", owner, { CRM_DB: db, ...piiEnv })).status, 400);
});

test("web checks: own website position and platform presence come from organic results", async () => {
  const { parseOrganic, ownSitePosition, platformsFound } = await import("../crm-worker/src/extras.ts");
  const data = { organic_results: [
    { position: 1, title: "Best plumbers Port Alfred", link: "https://www.directory.co.za/plumbers" },
    { position: 2, title: "Kowie Plumbing | Facebook", link: "https://www.facebook.com/kowieplumbing" },
    { position: 3, title: "Kowie Plumbing and Gas", link: "https://kowieplumbing.co.za/" },
  ], knowledge_graph: { rating: 4.6, review_count: 31 } };
  const results = parseOrganic(data);
  assert.equal(results.length, 3);
  assert.equal(ownSitePosition(results, "https://www.kowieplumbing.co.za"), 3);
  assert.equal(ownSitePosition(results, "nothere.co.za"), null);
  assert.equal(ownSitePosition(results, ""), null);
  const f = platformsFound(results, "Kowie Plumbing", "kowieplumbing.co.za", data);
  assert.deepEqual(f.platforms.sort(), ["Facebook", "Own website"]);
  assert.equal(f.rating, 4.6);
  assert.equal(f.reviews, 31);
  assert.deepEqual(parseOrganic({}), []);
});

test("audit review: only owner or admin can read or decide, and approving clears the lead", async () => {
  const db = fakeDb((sql) => (sql.includes("SELECT a.contact_id,a.review_status") ? { contact_id: "c1", review_status: "pending", is_latest: 1 } : null));
  const env = { CRM_DB: db, ...piiEnv };
  const denied = await extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "approved" }), "/api/admin/audit-reviews/a1", "POST", rep, env);
  assert.equal(denied.status, 403);
  const bad = await extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "maybe" }), "/api/admin/audit-reviews/a1", "POST", owner, env);
  assert.equal(bad.status, 400);
  const good = await extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "approved", note: "fine" }), "/api/admin/audit-reviews/a1", "POST", owner, env);
  assert.equal(good.status, 200);
  assert.ok(db.log.some((l) => l.sql.includes("UPDATE crm_contacts SET outreach_cleared") && l.a[0] === 1 && l.a[3] === "c1"));
  const list = await extrasApi(jsonReq("/api/admin/audit-reviews", "GET"), "/api/admin/audit-reviews", "GET", rep, env);
  assert.equal(list.status, 403);
});

const admin = { user: { id: "ad", role: "admin" } };
test("audit review: admins can read the queue but only the owner can decide or change clearance", async () => {
  const db = fakeDb(() => null);
  const env = { CRM_DB: db, ...piiEnv };
  assert.equal((await extrasApi(jsonReq("/api/admin/audit-reviews", "GET"), "/api/admin/audit-reviews", "GET", admin, env)).status, 200);
  assert.equal((await extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "approved" }), "/api/admin/audit-reviews/a1", "POST", admin, env)).status, 403);
  assert.equal((await extrasApi(jsonReq("/api/admin/contacts/c1/clearance", "POST", { cleared: true }), "/api/admin/contacts/c1/clearance", "POST", admin, env)).status, 403);
  assert.equal((await (await extrasApi(jsonReq("/api/admin/audit-reviews", "GET"), "/api/admin/audit-reviews", "GET", admin, env)).json()).canDecide, false);
});
test("audit review: an older audit or an already reviewed audit cannot change clearance", async () => {
  const env = (row) => ({ CRM_DB: fakeDb((sql) => (sql.includes("SELECT a.contact_id,a.review_status") ? row : null)), ...piiEnv });
  const call = (e) => extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "approved" }), "/api/admin/audit-reviews/a1", "POST", owner, e);
  const stale = env({ contact_id: "c1", review_status: "pending", is_latest: 0 });
  assert.equal((await call(stale)).status, 409);
  assert.ok(!stale.CRM_DB.log.some((l) => l.sql.includes("UPDATE crm_contacts")), "no clearance change");
  const done = env({ contact_id: "c1", review_status: "approved", is_latest: 1 });
  assert.equal((await call(done)).status, 409);
  assert.ok(!done.CRM_DB.log.some((l) => l.sql.includes("UPDATE crm_contacts")));
  assert.equal((await call(env(null))).status, 404);
});
test("audit review: if the guarded update changes nothing (a race), the owner gets a conflict", async () => {
  const db = fakeDb((sql) => (sql.includes("SELECT a.contact_id,a.review_status") ? { contact_id: "c1", review_status: "pending", is_latest: 1 } : null));
  db.batch = async (list) => list.map(() => ({ meta: { changes: 0 } }));
  const res = await extrasApi(jsonReq("/api/admin/audit-reviews/a1", "POST", { decision: "rejected" }), "/api/admin/audit-reviews/a1", "POST", owner, { CRM_DB: db, ...piiEnv });
  assert.equal(res.status, 409);
});
test("manual clearance is owner only, logged, and refused while the latest audit is pending", async () => {
  const mk = (latest) => fakeDb((sql) => (sql.includes("SELECT c.outreach_cleared") ? { outreach_cleared: 0, latest_status: latest } : null));
  const pending = mk("pending");
  const r1 = await extrasApi(jsonReq("/api/admin/contacts/c1/clearance", "POST", { cleared: true }), "/api/admin/contacts/c1/clearance", "POST", owner, { CRM_DB: pending, ...piiEnv });
  assert.equal(r1.status, 409);
  const ok = mk("rejected");
  const r2 = await extrasApi(jsonReq("/api/admin/contacts/c1/clearance", "POST", { cleared: true, note: "phoned them" }), "/api/admin/contacts/c1/clearance", "POST", owner, { CRM_DB: ok, ...piiEnv });
  assert.equal(r2.status, 200);
  assert.ok(ok.log.some((l) => l.sql.includes("INSERT INTO crm_audit_events") && l.a.includes("outreach.manually_cleared")), "event written");
  const lock = await extrasApi(jsonReq("/api/admin/contacts/c1/clearance", "POST", { cleared: false }), "/api/admin/contacts/c1/clearance", "POST", owner, { CRM_DB: pending, ...piiEnv });
  assert.equal(lock.status, 200);
});

test("search checks: a provider failure is marked failed, not completed, and gives the credit back", async () => {
  const ciphertext = await encryptContact("c1", { businessName: "Hidden Plumbing", town: "Kenton", sector: "plumber", websiteUrl: "hidden.co.za" });
  const cases = [
    ["timeout", async () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; }],
    ["network", async () => { throw new TypeError("fetch failed"); }],
    ["provider_status", async () => new Response("no", { status: 500 })],
    ["malformed", async () => new Response("<html>", { status: 200 })],
    ["provider_error", async () => new Response(JSON.stringify({ error: "Invalid API key" }), { status: 200 })],
  ];
  for (const [reason, fetcher] of cases) {
    for (const [path, kind] of [["/api/admin/maps-check", "listed"], ["/api/admin/web-check", "web_rank"]]) {
      const db = fakeDb((sql) => (sql.includes("SELECT v.ciphertext") ? { ciphertext } : null));
      const res = await extrasApi(jsonReq(path, "POST", { contactId: "c1", kind }), path, "POST", owner, { CRM_DB: db, SERPAPI_KEY: "secret-key-1", ...piiEnv }, fetcher);
      assert.equal(res.status, 502, reason);
      const text = await res.text();
      assert.ok(!text.includes("secret-key-1"), "no key in the answer");
      const upd = db.log.find((l) => l.sql.includes("UPDATE crm_sweep_jobs"));
      assert.equal(upd.a[0], "failed", reason);
      assert.equal(upd.a[1], reason);
      assert.ok(!db.log.some((l) => l.sql.includes("INSERT INTO crm_maps_checks") || l.sql.includes("INSERT INTO crm_web_checks")), "nothing saved");
    }
  }
});
test("search checks: success marks the job completed and the limit is one atomic insert", async () => {
  const ciphertext = await encryptContact("c1", { businessName: "Hidden Plumbing", town: "Kenton", sector: "plumber" });
  const db = fakeDb((sql) => (sql.includes("SELECT v.ciphertext") ? { ciphertext } : null));
  const res = await extrasApi(jsonReq("/api/admin/maps-check", "POST", { contactId: "c1", kind: "listed" }), "/api/admin/maps-check", "POST", owner, { CRM_DB: db, SERPAPI_KEY: "k", ...piiEnv }, async () => new Response(JSON.stringify({ local_results: [] }), { status: 200 }));
  assert.equal(res.status, 200);
  const ins = db.log.find((l) => l.sql.includes("INSERT INTO crm_sweep_jobs"));
  assert.ok(ins.sql.includes("WHERE (SELECT COUNT(*)") && ins.sql.includes("'processing'"), "reserved in one statement as processing");
  assert.equal(db.log.find((l) => l.sql.includes("UPDATE crm_sweep_jobs")).a[0], "completed");
  const full = fakeDb((sql) => (sql.includes("SELECT v.ciphertext") ? { ciphertext } : null));
  full.prepare = ((orig) => (sql) => { const st = orig(sql); if (sql.includes("INSERT INTO crm_sweep_jobs")) st.run = async () => ({ meta: { changes: 0 } }); return st; })(full.prepare);
  const blocked = await extrasApi(jsonReq("/api/admin/maps-check", "POST", { contactId: "c1", kind: "listed" }), "/api/admin/maps-check", "POST", owner, { CRM_DB: full, SERPAPI_KEY: "k", ...piiEnv }, async () => { throw new Error("must not be called"); });
  assert.equal(blocked.status, 429);
});

test("a rep's new audit locks a previously cleared lead straight away; an owner audit clears it", async () => {
  const { auditApi } = await import("../crm-worker/src/audit.ts");
  const ciphertext = await encryptContact("c1", { businessName: "Kowie Plumbing", town: "Kenton", websiteUrl: "https://kowie.co.za" });
  const page = "<html><head><title>Kowie Plumbing</title></head><body><h1>Plumber</h1></body></html>";
  const fetcher = async (u) => (String(u).endsWith("/robots.txt") || String(u).endsWith("/sitemap.xml") ? new Response("", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } }));
  for (const [session, expectedCleared, expectedStatus, awaitingApproval] of [
    [rep, 0, "pending", true], [admin, 0, "pending", true], [owner, 1, "approved", false],
  ]) {
    const db = fakeDb((sql) => {
      if (sql.includes("ciphertext")) return { id: "c1", ciphertext, assigned_user_id: "r", lead_status: "new" };
      return null;
    });
    const res = await auditApi(jsonReq("/api/contacts/c1/audit", "POST", {}), "/api/contacts/c1/audit", "POST", session, { CRM_DB: db, ...piiEnv }, fetcher);
    assert.equal(res.status, 201, await res.clone().text());
    const data = await res.json();
    assert.equal(data.awaitingApproval, awaitingApproval, `${session.user.role} approval state`);
    const auditInsert = db.log.find((l) => l.sql.includes("INSERT INTO crm_audits"));
    assert.equal(auditInsert.a[9], expectedStatus, `${session.user.role} audit review status`);
    const upd = db.log.find((l) => l.sql.includes("UPDATE crm_contacts SET audit_score"));
    assert.equal(upd.a[3], expectedCleared, `${session.user.role} outreach clearance`);
    assert.match(upd.sql, /EXISTS \(SELECT 1 FROM crm_audits/u, "contact clearance is tied to a saved audit");
  }
});

test("erase contact: owner only, needs DELETE, deletes when there is no money, anonymises when there is", async () => {
  const { eraseApi } = await import("../crm-worker/src/erase.ts");
  const ciphertext = await encryptContact("c1", { businessName: "Kowie Plumbing", email: "Jo@Kowie.co.za", phone: "0821234567" });
  const mk = (money) => fakeDb((sql, _values, mode) => {
    if (sql.includes("SELECT v.ciphertext")) return { ciphertext };
    if (money && mode === "first" && sql.includes("FROM crm_invoices")) return { x: 1 };
    if (money && mode === "all" && /SELECT id FROM crm_(quotes|invoices|payments|recurring_items|projects)/u.test(sql)) {
      const entityId = sql.match(/FROM (crm_[a-z_]+)/u)?.[1] || "";
      return [{ id: `${entityId}_1` }];
    }
    return null;
  });
  const call = (db, session, body) => eraseApi(jsonReq("/api/admin/contacts/c1/erase", "POST", body), "/api/admin/contacts/c1/erase", "POST", session, { CRM_DB: db, ...piiEnv });
  assert.equal((await call(mk(false), admin, { confirm: "DELETE" })).status, 403);
  assert.equal((await call(mk(false), rep, { confirm: "DELETE" })).status, 403);
  assert.equal((await call(mk(false), owner, { confirm: "delete" })).status, 400);
  const gone = mk(false);
  const r1 = await (await call(gone, owner, { confirm: "DELETE" })).json();
  assert.equal(r1.mode, "deleted");
  const sqls = gone.log.map((l) => l.sql);
  assert.ok(sqls.some((q) => q.startsWith("DELETE FROM crm_contacts")), "contact row deleted");
  assert.ok(sqls.some((q) => q.includes("entity_type='activity'")), "activity vault records deleted");
  assert.ok(sqls.some((q) => q.includes("DELETE FROM crm_website_enquiries WHERE tenant_id=? AND linked_contact_id=?")), "linked enquiry rows deleted with their vault records");
  assert.ok(sqls.some((q) => q.includes("DELETE FROM crm_report_files")), "contact and audit report files deleted");
  assert.ok(sqls.filter((q) => q.includes("INTO crm_suppression_hashes")).length >= 2, "email and phone hashed onto the do-not-contact list");
  assert.ok(gone.log.some((l) => l.sql.includes("INTO crm_audit_events") && l.a.includes("contact.erased")));
  assert.ok(!JSON.stringify(gone.log).includes("kowie.co.za"), "no plain email in any statement");
  const kept = mk(true);
  const r2 = await (await call(kept, owner, { confirm: "DELETE" })).json();
  assert.equal(r2.mode, "anonymised");
  assert.ok(!kept.log.some((l) => l.sql.startsWith("DELETE FROM crm_contacts")), "contact row kept for the money records");
  const anonymise = kept.log.find((l) => l.sql.includes("UPDATE crm_contacts SET business_name='Erased contact'"));
  assert.ok(anonymise, "contact row is anonymised");
  assert.match(anonymise.sql, /legacy_payload_json='\{\}'/u, "legacy payload is cleared");
  const financeVaultTypes = kept.log.filter((l) => l.sql.includes("INSERT INTO crm_pii_vault") && ["quote", "invoice", "payment", "recurring_item", "project"].includes(l.a[1])).map((l) => l.a[1]);
  assert.deepEqual(new Set(financeVaultTypes), new Set(["quote", "invoice", "payment", "recurring_item", "project"]), "all retained finance vault payloads are anonymised");
  for (const table of ["crm_quotes", "crm_invoices", "crm_payments", "crm_recurring_items", "crm_projects", "crm_commissions"]) {
    assert.ok(kept.log.some((l) => l.sql.startsWith(`UPDATE ${table} SET`)), `${table} legacy PII columns are cleared`);
  }
  const noVault = fakeDb((sql) => sql.includes("SELECT v.ciphertext") ? { ciphertext: null } : null);
  assert.equal((await call(noVault, owner, { confirm: "DELETE" })).status, 409);
  assert.equal(noVault.log.some((l) => l.mode === "batch"), false, "no deletion is attempted without identity data");
  const corruptVault = fakeDb((sql) => sql.includes("SELECT v.ciphertext") ? { ciphertext: "enc:v2:corrupt" } : null);
  assert.equal((await call(corruptVault, owner, { confirm: "DELETE" })).status, 409);
  assert.equal(corruptVault.log.some((l) => l.mode === "batch"), false, "no deletion is attempted when decryption fails");
  const missing = fakeDb(() => null);
  assert.equal((await call(missing, owner, { confirm: "DELETE" })).status, 404);
});

test("price list is open to reps and carries prices only", async () => {
  const { productCommissionApi } = await import("../crm-worker/src/product-commission.ts");
  const res = await productCommissionApi(new Request("https://crm.test/api/pricing"), "/api/pricing", "GET", rep, fakeDb(() => null));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.products.length > 20);
  assert.deepEqual(Object.keys(data.products[0]).sort(), ["group", "id", "label", "priceCents"]);
});
