import test from "node:test";
import assert from "node:assert/strict";
import { safeWebsiteUrl, analyzeHtml, fetchSite, auditApi } from "../crm-worker/src/audit.ts";

test("unsafe addresses are refused", () => {
  for (const bad of ["http://localhost/", "http://127.0.0.1/", "https://192.168.1.1/", "http://[::1]/", "ftp://example.co.za", "https://user:pw@site.co.za/", "https://site.co.za:8080/", "https://intranet/", "https://printer.local/", "file:///etc/passwd", ""]) {
    assert.equal(safeWebsiteUrl(bad), null, bad);
  }
  assert.equal(safeWebsiteUrl("www.joesplumbing.co.za").hostname, "www.joesplumbing.co.za");
});

const good = `<!doctype html><html><head><title>Joe's Plumbing | Plumber in Port Alfred</title>
<meta name="viewport" content="width=device-width"><meta name="description" content="Reliable plumbing in Port Alfred and surrounds. Call Joe for blocked drains, geysers, leaks and bathroom renovations today.">
<link rel="canonical" href="https://x.co.za/"><meta property="og:title" content="a"><meta property="og:image" content="b">
<script type="application/ld+json">{}</script><link rel="icon" href="/f.ico"></head>
<body><h1>Plumber in Port Alfred</h1><a href="tel:0461234567">Call us</a><a href="https://wa.me/27821234567">WhatsApp</a>
<a href="mailto:a@b.co.za">Mail</a><form></form><a>Get a quote</a><p>${"We fix leaks and drains fast. ".repeat(20)}</p><img src="a.jpg" alt="van">
<footer>© 2026 Joe</footer><script>gtag('x')</script></body></html>`;
const base = { finalUrl: "https://x.co.za/", status: 200, loadMs: 800, bytes: 20000, robots: true, sitemap: true, blocked: false };

test("a healthy site scores high and a bare one scores low", () => {
  const a = analyzeHtml({ ...base, html: good }, new Date("2026-12-07"));
  assert.ok(a.score >= 90, String(a.score));
  const b = analyzeHtml({ ...base, finalUrl: "http://x.co.za/", loadMs: 5000, robots: false, sitemap: false, html: "<html><body><p>Hello</p></body></html>" }, new Date("2026-12-07"));
  assert.ok(b.score < 35, String(b.score));
  assert.ok(b.findings.length > 5);
  assert.ok(b.pitch.length > 10);
  assert.ok(!/[—–]/u.test(JSON.stringify(b.checks)));
});

test("blocked sites cap the score and lower confidence", () => {
  const r = analyzeHtml({ ...base, status: 403, blocked: true, html: "" });
  assert.equal(r.confidence, "low");
  assert.ok(r.score <= 60);
});

test("redirects to private hosts are not followed", async () => {
  const seen = [];
  const fetcher = async (u) => { seen.push(u); return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest" } }); };
  const r = await fetchSite(new URL("https://x.co.za/"), fetcher);
  assert.equal(r.blocked, true);
  assert.deepEqual(seen, ["https://x.co.za/"]);
});

test("normal fetch reads html and probes robots and sitemap", async () => {
  const fetcher = async (u) => {
    if (u.endsWith("/robots.txt")) return new Response("User-agent: *", { status: 200, headers: { "content-type": "text/plain" } });
    if (u.endsWith("/sitemap.xml")) return new Response("", { status: 404 });
    return new Response(good, { status: 200, headers: { "content-type": "text/html" } });
  };
  const r = await fetchSite(new URL("https://x.co.za/"), fetcher);
  assert.equal(r.status, 200);
  assert.equal(r.robots, true);
  assert.equal(r.sitemap, false);
  assert.ok(r.html.includes("Plumber"));
});

function scopeDb(done = "[]") {
  const state = { done, writes: [] };
  return { state, prepare(sql) { let v = []; const st = {
    bind(...a) { v = a; return st; },
    async first() { if (/FROM crm_contacts c LEFT JOIN crm_pii_vault/u.test(sql)) return { ciphertext: "x" }; if (/SELECT scope_items_json/u.test(sql)) return { scope_items_json: state.done }; return null; },
    async run() { if (/UPDATE crm_audits SET scope_items_json/u.test(sql)) { state.done = v[0]; state.writes.push(v); } return { success: true, meta: { changes: 1 } }; },
  }; return st; } };
}
const scopeReq = (body) => new Request("https://crm.test/x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const scopePath = "/api/contacts/c1/audits/a1/scope";

test("scope checklist ticks are saved per audit, can be undone, and bad input is refused", async () => {
  const db = scopeDb();
  const env = { CRM_DB: db };
  const sess = { user: { id: "o", role: "owner" } };
  let r = await auditApi(scopeReq({ key: "meta_description", done: true }), scopePath, "PATCH", sess, env);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(db.state.done), ["meta_description"]);
  r = await auditApi(scopeReq({ key: "title", done: true }), scopePath, "PATCH", sess, env);
  assert.deepEqual(JSON.parse(db.state.done), ["meta_description", "title"]);
  r = await auditApi(scopeReq({ key: "meta_description", done: false }), scopePath, "PATCH", sess, env);
  assert.deepEqual(JSON.parse(db.state.done), ["title"]);
  assert.equal((await auditApi(scopeReq({ key: "bad key!", done: true }), scopePath, "PATCH", sess, env)).status, 400);
  assert.equal((await auditApi(scopeReq({ key: "title", done: "yes" }), scopePath, "PATCH", sess, env)).status, 400);
});
