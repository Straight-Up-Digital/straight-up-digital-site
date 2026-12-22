// Website audit engine. Fetches a lead's homepage from the Worker, scores it and stores the result.
// Findings are about the business website, not personal data. The lead's URL stays in the encrypted vault.
import { decryptVaultPayload, vaultContext } from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type AuditSession = { user: { id: string; role: string } };
type AuditEnv = PiiCryptoEnv & { CRM_DB: D1Database };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const MAX_BYTES = 1_500_000;
const DAILY_CAP = 600;

export type CheckStatus = "pass" | "warn" | "fail" | "info";
export interface Check { key: string; label: string; status: CheckStatus; weight: number; detail: string; fix: string; why: string; pitch: string }
export interface AuditFetch { finalUrl: string; status: number; loadMs: number; bytes: number; html: string; robots: boolean | null; sitemap: boolean | null; blocked: boolean; linkProbes?: Array<{ url: string; status: number }> }
export interface AuditResult { score: number; coverage: number; confidence: "high" | "medium" | "low"; checks: Check[]; findings: Check[]; pitch: string; loadMs: number; bytes: number; builder: string }

// ---------- URL safety ----------
export function safeWebsiteUrl(raw: string): URL | null {
  const text = raw.trim();
  if (!text || text.length > 300) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`); } catch { return null; }
  return safeUrlObject(url) ? url : null;
}
function safeUrlObject(url: URL): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "80" && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/u.test(host) || /^\d+$/u.test(host.replace(/\./gu, ""))) return false;
  if (host === "localhost" || /\.(local|internal|localhost|lan|home|corp|test|invalid|example)$/u.test(host)) return false;
  return /^[a-z0-9.-]+$/u.test(host);
}

// ---------- analysis ----------
const has = (re: RegExp, text: string) => re.test(text);
const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "iu").exec(tag)?.slice(2).find((v) => v !== undefined) ?? "";
const decodeText = (s: string) => s.replace(/&amp;/giu, "&").replace(/&#39;|&apos;/giu, "'").replace(/&quot;/giu, "\"").replace(/&nbsp;/giu, " ").replace(/\s+/gu, " ").trim();
const visibleText = (html: string) => decodeText(html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/giu, " ").replace(/<[^>]+>/gu, " "));

export function analyzeHtml(f: AuditFetch, now = new Date()): AuditResult {
  const html = f.html.slice(0, MAX_BYTES);
  const lower = html.toLowerCase();
  const text = visibleText(html);
  const checks: Check[] = [];
  const add = (key: string, label: string, status: CheckStatus, weight: number, detail: string, fix: string, why: string, pitch: string) =>
    checks.push({ key, label, status, weight, detail, fix, why, pitch });

  const isHttps = f.finalUrl.startsWith("https://");
  add("https", "Secure connection (HTTPS)", isHttps ? "pass" : "fail", 10, isHttps ? "The site loads securely." : "The site loads without HTTPS, so browsers warn visitors.",
    "Install an SSL certificate and redirect all pages to HTTPS.", "Browsers label non-HTTPS sites \"Not secure\", which scares customers away and hurts Google rankings.", "your site shows a \"Not secure\" warning in the browser");

  const speed = f.loadMs < 1500 ? "pass" : f.loadMs < 3500 ? "warn" : "fail";
  add("speed", "Loading speed", speed, 8, `Homepage responded in about ${(f.loadMs / 1000).toFixed(1)} seconds from our server.`,
    "Compress images, switch to faster hosting and remove heavy plugins.", "Most visitors leave if a page takes more than 3 seconds, and Google ranks slow sites lower.", "your site is slow to load");

  const kb = Math.round(f.bytes / 1024);
  add("weight", "Page size", f.bytes < 600_000 ? "pass" : f.bytes < 1_200_000 ? "warn" : "fail", 3, `The homepage HTML is about ${kb} KB.`,
    "Trim bloated code and inline scripts.", "Heavy pages are slow on phones and mobile data.", "your pages are heavier than they need to be");

  const viewport = has(/<meta[^>]+name\s*=\s*["']viewport["']/iu, html);
  add("mobile", "Works on phones", viewport ? "pass" : "fail", 10, viewport ? "The page tells phones how to fit the screen." : "No mobile viewport setting, so the site probably looks tiny or broken on phones.",
    "Rebuild or update the site so it adapts to phone screens.", "Most local searches happen on a phone. A site that does not fit the screen loses the enquiry.", "your site isn't set up properly for phones");

  const title = decodeText(/<title[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "");
  const titleOk = title.length >= 15 && title.length <= 70;
  add("title", "Page title", !title ? "fail" : titleOk ? "pass" : "warn", 8, title ? `Title is ${title.length} characters.` : "No page title found.",
    "Write a clear title with the business name, what you do and the town (about 50 to 60 characters).", "The title is the blue headline in Google results. It decides whether people click.", "your Google search listing has a weak or missing title");

  const descTag = /<meta[^>]+name\s*=\s*["']description["'][^>]*>/iu.exec(html)?.[0] ?? "";
  const desc = decodeText(attr(descTag, "content"));
  add("description", "Search description", !desc ? "fail" : desc.length >= 70 && desc.length <= 170 ? "pass" : "warn", 6, desc ? `Description is ${desc.length} characters.` : "No meta description found.",
    "Add a 120 to 155 character description that says what you offer and where.", "Google shows this text under your title. A good one gets more clicks.", "there's no proper description under your Google listing");

  const h1s = (html.match(/<h1[\s>]/giu) || []).length;
  add("h1", "Main heading", h1s === 1 ? "pass" : "warn", 5, h1s === 1 ? "One clear main heading." : h1s === 0 ? "No main heading (H1) found." : `${h1s} main headings found.`,
    "Use one H1 that says what the business does and where.", "Search engines and visitors use the main heading to understand the page.", "your homepage doesn't have a clear main heading");

  const imgs = html.match(/<img\b[^>]*>/giu) || [];
  const withAlt = imgs.filter((i) => attr(i, "alt").trim().length > 0).length;
  if (imgs.length) add("alt", "Image descriptions", withAlt / imgs.length >= 0.8 ? "pass" : withAlt / imgs.length >= 0.4 ? "warn" : "fail", 4, `${withAlt} of ${imgs.length} images have descriptions.`,
    "Add short descriptions (alt text) to your images.", "It helps Google Images, screen readers and search rankings.", "most of your images have no descriptions for Google");

  const tel = has(/href\s*=\s*["']tel:/iu, html), wa = has(/wa\.me\/|api\.whatsapp\.com|whatsapp:\/\//iu, html), mail = has(/href\s*=\s*["']mailto:/iu, html);
  const phoneText = has(/(\+27|\b0)[1-9][0-9][\s-]?\d{3}[\s-]?\d{4}\b/u, text);
  const contactOk = tel || wa || phoneText;
  add("contact", "Easy to call or message", tel && wa ? "pass" : contactOk || mail ? "warn" : "fail", 10,
    `${tel ? "Tap-to-call link. " : ""}${wa ? "WhatsApp link. " : ""}${mail ? "Email link. " : ""}${!contactOk && !mail ? "No phone, WhatsApp or email found on the homepage." : ""}`.trim(),
    "Add a tap-to-call button and a WhatsApp button at the top of every page.", "People searching on a phone want to call or message in one tap. Make them hunt and they go to a competitor.", tel || wa ? "your contact options could be easier to spot" : "it's hard to find a phone number or WhatsApp button on your site");

  const forms = (html.match(/<form\b/giu) || []).length;
  add("form", "Enquiry form", forms ? "pass" : "warn", 4, forms ? "An enquiry form is on the page." : "No form on the homepage.", "Add a short enquiry form (name, number, message).", "Not everyone wants to phone. A form catches the rest.", "there's no quick enquiry form on your homepage");

  const cta = has(/>\s*(get a quote|request a quote|book( now| online| a)?|contact us|call (us|now)|enquire|get started|whatsapp us|order now)/iu, html);
  add("cta", "Clear next step", cta ? "pass" : "warn", 5, cta ? "A clear call to action is on the page." : "No obvious button telling visitors what to do next.", "Add one clear button such as \"Get a quote\" or \"Book now\".", "Visitors who are not told what to do next leave without doing anything.", "visitors aren't told clearly what to do next");

  add("social", "Social links", has(/(facebook|instagram|linkedin|tiktok|youtube|x)\.com\//iu, html) ? "pass" : "info", 2, "Links to social profiles help trust.", "Link your active social profiles.", "Shows the business is real and active.", "");

  add("canonical", "Canonical link", has(/<link[^>]+rel\s*=\s*["']canonical["']/iu, html) ? "pass" : "warn", 2, "A canonical link stops duplicate-page confusion.", "Add a canonical link tag.", "Helps Google pick the right version of each page.", "");
  const og = has(/property\s*=\s*["']og:title["']/iu, html) && has(/property\s*=\s*["']og:image["']/iu, html);
  add("og", "Link previews", og ? "pass" : "warn", 3, og ? "Pages show a proper preview when shared." : "Shared links on WhatsApp and Facebook will look plain.", "Add Open Graph title and image tags.", "A good preview image gets more clicks when your link is shared.", "your site shows a plain preview when shared on WhatsApp or Facebook");
  const ld = has(/application\/ld\+json/iu, html);
  add("schema", "Business details for Google", ld ? "pass" : "warn", 5, ld ? "Structured business data found." : "No structured business data found.", "Add LocalBusiness structured data (name, address, hours, phone).", "Helps Google show your hours, rating and phone number in search.", "Google can't easily read your business details from your site");
  add("favicon", "Browser icon", has(/rel\s*=\s*["'](shortcut )?icon["']|apple-touch-icon/iu, html) ? "pass" : "warn", 2, "A small icon shows in browser tabs and bookmarks.", "Add a favicon.", "A small trust signal that makes the site look finished.", "");
  const analytics = has(/googletagmanager\.com|google-analytics\.com|gtag\(|plausible\.io|connect\.facebook\.net|fbq\(|clarity\.ms|matomo/iu, html);
  add("analytics", "Visitor tracking", analytics ? "pass" : "warn", 3, analytics ? "Visitor tracking is installed." : "No visitor tracking found.", "Install Google Analytics or a privacy-friendly tracker.", "Without it you cannot tell what is working.", "you can't tell how many people visit your site");

  const years = [...text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/giu)].map((m) => Number(m[1])).filter((y) => y > 1995 && y < 2100);
  const latest = years.length ? Math.max(...years) : 0;
  if (latest) add("fresh", "Looks up to date", latest >= now.getUTCFullYear() - 1 ? "pass" : "warn", 3, `Footer says ${latest}.`, "Update the footer year and refresh old content.", "An old copyright year makes the site look abandoned.", `your site still says ${latest} in the footer, so it looks abandoned`);

  if (f.robots !== null) add("robots", "Robots file", f.robots ? "pass" : "warn", 2, f.robots ? "robots.txt found." : "No robots.txt.", "Add a robots.txt file.", "Tells search engines what they can read.", "");
  if (f.sitemap !== null) add("sitemap", "Sitemap", f.sitemap ? "pass" : "warn", 3, f.sitemap ? "sitemap.xml found." : "No sitemap.xml found.", "Publish a sitemap and submit it to Google Search Console.", "Helps Google find every page.", "Google may not be finding all your pages");

  if (f.linkProbes && f.linkProbes.length) {
    const broken = f.linkProbes.filter((p) => p.status === 0 || p.status >= 400);
    add("links", "Working links", broken.length === 0 ? "pass" : broken.length === 1 ? "warn" : "fail", 5,
      broken.length === 0 ? `Checked ${f.linkProbes.length} pages linked from the homepage and they all load.` : `${broken.length} of ${f.linkProbes.length} linked pages did not load.`,
      "Fix or remove the links that lead to missing pages.", "Broken links frustrate visitors and tell Google the site is not looked after.", "some pages linked from your homepage don't load");
  }
  const privacyLink = has(/<a\b[^>]*>[^<]*(privacy|popia)/iu, html) || has(/href\s*=\s*["'][^"']*privacy/iu, html);
  if (forms || has(/type\s*=\s*["']email["']/iu, html)) add("privacy", "Privacy policy", privacyLink ? "pass" : "warn", 3, privacyLink ? "A privacy policy is linked." : "The site collects details but has no privacy policy link.",
    "Add a privacy policy that covers POPIA and link it in the footer.", "South African law (POPIA) expects a clear notice when you collect customer details.", "you collect customer details but have no privacy policy, which POPIA expects");

  const builders: [RegExp, string][] = [[/wp-content|wp-includes/iu, "WordPress"], [/wix\.com|wixstatic/iu, "Wix"], [/squarespace/iu, "Squarespace"], [/godaddy|secureserver\.net|websitebuilder/iu, "GoDaddy builder"], [/shopify/iu, "Shopify"], [/weebly/iu, "Weebly"], [/webflow/iu, "Webflow"]];
  const builder = builders.find(([re]) => re.test(lower))?.[1] ?? "";

  // Score
  const weights = checks.filter((c) => c.status !== "info");
  const total = weights.reduce((a, c) => a + c.weight, 0) || 1;
  const earned = weights.reduce((a, c) => a + c.weight * (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0), 0);
  let score = Math.round((earned / total) * 100);
  const thin = text.length < 250;
  let confidence: AuditResult["confidence"] = "high";
  if (f.blocked || f.status >= 400) confidence = "low";
  else if (thin) confidence = "medium";
  if (confidence === "low") score = Math.min(score, 60);
  const coverage = confidence === "low" ? 40 : thin ? 70 : f.robots === null || f.sitemap === null ? 90 : 100;
  const findings = checks.filter((c) => c.status === "fail" || c.status === "warn")
    .sort((a, b) => (b.weight * (b.status === "fail" ? 1 : 0.5)) - (a.weight * (a.status === "fail" ? 1 : 0.5))).filter((c) => c.pitch);
  const pitch = findings[0]?.pitch ?? "your site is in decent shape, with a few small things that could win you more enquiries";
  return { score, coverage, confidence, checks, findings: checks.filter((c) => c.status === "fail" || c.status === "warn").sort((a, b) => (b.weight * (b.status === "fail" ? 1 : 0.5)) - (a.weight * (a.status === "fail" ? 1 : 0.5))), pitch, loadMs: f.loadMs, bytes: f.bytes, builder };
}

// ---------- fetching ----------
async function readCapped(res: Response): Promise<{ html: string; bytes: number }> {
  const reader = res.body?.getReader();
  if (!reader) return { html: "", bytes: 0 };
  const chunks: Uint8Array[] = []; let bytes = 0;
  while (bytes < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value); bytes += value.byteLength;
  }
  try { await reader.cancel(); } catch { /* ignore */ }
  const all = new Uint8Array(bytes); let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.byteLength; }
  return { html: new TextDecoder("utf-8", { fatal: false }).decode(all), bytes };
}

export async function fetchSite(start: URL, fetcher: typeof fetch = fetch): Promise<AuditFetch> {
  const ua = "Mozilla/5.0 (compatible; StraightUpDigitalAudit/1.0; +https://straightupdigital.co.za)";
  let url = start; const began = Date.now();
  for (let hop = 0; hop < 5; hop++) {
    if (!safeUrlObject(url)) return { finalUrl: url.toString(), status: 0, loadMs: Date.now() - began, bytes: 0, html: "", robots: null, sitemap: null, blocked: true };
    let res: Response;
    try { res = await fetcher(url.toString(), { redirect: "manual", headers: { "user-agent": ua, accept: "text/html,*/*;q=0.8" }, signal: AbortSignal.timeout(9000) }); }
    catch { return { finalUrl: url.toString(), status: 0, loadMs: Date.now() - began, bytes: 0, html: "", robots: null, sitemap: null, blocked: true }; }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      try { url = new URL(res.headers.get("location") as string, url); } catch { break; }
      continue;
    }
    const loadMs = Date.now() - began;
    const type = res.headers.get("content-type") || "";
    const body = /text\/html|xml|text\/plain|^$/iu.test(type) ? await readCapped(res) : { html: "", bytes: 0 };
    const probe = async (path: string): Promise<boolean | null> => {
      try {
        const p = new URL(path, url);
        if (!safeUrlObject(p)) return null;
        const r = await fetcher(p.toString(), { redirect: "follow", headers: { "user-agent": ua }, signal: AbortSignal.timeout(4000) });
        const ct = r.headers.get("content-type") || "";
        const okStatus = r.status === 200 && !/text\/html/iu.test(ct);
        try { await r.body?.cancel(); } catch { /* ignore */ }
        return okStatus;
      } catch { return null; }
    };
    const [robots, sitemap] = await Promise.all([probe("/robots.txt"), probe("/sitemap.xml")]);
    const hostName = url.hostname.replace(/^www\./u, "");
    const hrefs = [...new Set([...body.html.matchAll(/<a\b[^>]*\shref\s*=\s*("([^"]*)"|'([^']*)')/giu)].map((m) => (m[2] ?? m[3] ?? "").trim()))]
      .filter((h) => h && !/^(#|mailto:|tel:|javascript:|sms:|whatsapp:)/iu.test(h) && !/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?)(\?|$)/iu.test(h));
    const targets: URL[] = [];
    for (const h of hrefs) {
      try { const u = new URL(h, url); u.hash = ""; if (safeUrlObject(u) && u.hostname.replace(/^www\./u, "") === hostName && u.pathname !== url.pathname && !targets.some((t) => t.toString() === u.toString())) targets.push(u); } catch { /* skip */ }
      if (targets.length >= 5) break;
    }
    const linkProbes = await Promise.all(targets.map(async (t) => {
      try { const r = await fetcher(t.toString(), { redirect: "follow", headers: { "user-agent": ua }, signal: AbortSignal.timeout(4000) }); try { await r.body?.cancel(); } catch { /* ignore */ } return { url: t.toString(), status: r.status }; }
      catch { return { url: t.toString(), status: 0 }; }
    }));
    const blocked = res.status === 403 || res.status === 429 || /just a moment|attention required|access denied/iu.test(body.html.slice(0, 4000));
    return { finalUrl: url.toString(), status: res.status, loadMs, bytes: body.bytes, html: body.html, robots, sitemap, blocked, linkProbes };
  }
  return { finalUrl: url.toString(), status: 0, loadMs: Date.now() - began, bytes: 0, html: "", robots: null, sitemap: null, blocked: true };
}

// ---------- API ----------
async function visibleContact(session: AuditSession, env: AuditEnv, id: string): Promise<{ ciphertext: string } | null> {
  const consultant = session.user.role === "consultant";
  const row = await env.CRM_DB.prepare(`SELECT v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id
    WHERE c.tenant_id=? AND c.id=?${consultant ? " AND c.assigned_user_id=?" : ""}`).bind(TENANT, id, ...(consultant ? [session.user.id] : [])).first<{ ciphertext: string | null }>();
  return row && typeof row.ciphertext === "string" ? { ciphertext: row.ciphertext } : null;
}

export async function auditApi(request: Request, path: string, method: string, session: AuditSession, env: AuditEnv, fetcher: typeof fetch = fetch): Promise<Response | null> {
  const scopeMatch = path.match(/^\/api\/contacts\/([A-Za-z0-9_-]{1,128})\/audits\/([A-Za-z0-9_-]{1,128})\/scope$/u);
  if (scopeMatch && method === "PATCH") {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
    let body: { key?: unknown; done?: unknown };
    try { body = JSON.parse(await request.text()); } catch { return fail(400, "Invalid request"); }
    if (typeof body?.key !== "string" || !/^[a-z0-9_-]{1,60}$/iu.test(body.key) || typeof body.done !== "boolean") return fail(400, "Send a check key and done true or false");
    if (!await visibleContact(session, env, scopeMatch[1])) return fail(404, "Contact not found");
    const row = await env.CRM_DB.prepare("SELECT scope_items_json FROM crm_audits WHERE tenant_id=? AND id=? AND contact_id=?").bind(TENANT, scopeMatch[2], scopeMatch[1]).first<{ scope_items_json: string }>();
    if (!row) return fail(404, "Audit not found");
    let done: string[] = [];
    try { const v = JSON.parse(row.scope_items_json || "[]"); if (Array.isArray(v)) done = v.filter((x) => typeof x === "string"); } catch { /* start fresh */ }
    done = body.done ? [...new Set([...done, body.key])].slice(0, 60) : done.filter((x) => x !== body.key);
    await env.CRM_DB.prepare("UPDATE crm_audits SET scope_items_json=? WHERE tenant_id=? AND id=? AND contact_id=?").bind(JSON.stringify(done), TENANT, scopeMatch[2], scopeMatch[1]).run();
    return ok({ ok: true, scopeDone: done });
  }
  const match = path.match(/^\/api\/contacts\/([A-Za-z0-9_-]{1,128})\/(audit|audits)$/u);
  if (!match) return null;
  const [, contactId, kind] = match;
  const db = env.CRM_DB;
  const contact = await visibleContact(session, env, contactId);
  if (!contact) return fail(404, "Contact not found");
  if (kind === "audits" && method === "GET") {
    const rows = await db.prepare("SELECT id,audit_date,score,coverage,confidence,summary_json,scope_items_json,created_at FROM crm_audits WHERE tenant_id=? AND contact_id=? ORDER BY created_at DESC LIMIT 10").bind(TENANT, contactId).all();
    const audits = (rows.results || []).map((r) => { let summary: unknown = {}; try { summary = JSON.parse(String(r.summary_json || "{}")); } catch { /* ignore */ } let scopeDone: string[] = []; try { const v = JSON.parse(String(r.scope_items_json || "[]")); if (Array.isArray(v)) scopeDone = v.filter((x) => typeof x === "string").slice(0, 60); } catch { /* ignore */ } return { id: r.id, auditDate: r.audit_date, score: r.score, coverage: r.coverage, confidence: r.confidence, summary, scopeDone }; });
    return ok({ audits });
  }
  if (kind !== "audit" || method !== "POST") return fail(405, "Method not allowed");
  const pii = await decryptVaultPayload<Record<string, unknown>>(env, vaultContext(TENANT, "contact", contactId), contact.ciphertext);
  const rawUrl = typeof pii?.websiteUrl === "string" ? pii.websiteUrl : "";
  if (!rawUrl.trim()) return ok({ ok: false, noWebsite: true, pitch: "you don't seem to have a website yet, so customers searching for you online can't find you" });
  const url = safeWebsiteUrl(rawUrl);
  if (!url) return fail(422, "The saved website address is not something we can audit. Check it on the profile.");
  const recent = await db.prepare("SELECT created_at FROM crm_audits WHERE tenant_id=? AND contact_id=? ORDER BY created_at DESC LIMIT 1").bind(TENANT, contactId).first<{ created_at: string }>();
  if (recent && Date.now() - Date.parse(recent.created_at) < 20_000) return fail(429, "This lead was just audited. Wait a few seconds.");
  const today = new Date().toISOString().slice(0, 10);
  const count = await db.prepare("SELECT COUNT(*) n FROM crm_audits WHERE tenant_id=? AND created_at>=?").bind(TENANT, `${today}T00:00:00.000Z`).first<{ n: number }>();
  if ((count?.n || 0) >= DAILY_CAP) return fail(429, "Daily audit limit reached. Try again tomorrow.");
  const fetched = await fetchSite(url, fetcher);
  if (fetched.status === 0 && fetched.html === "") {
    return ok({ ok: false, unreachable: true, pitch: "your website wasn't loading when I tried to open it", message: "The website could not be reached. It may be down, or the address may be wrong." });
  }
  const result = analyzeHtml(fetched);
  const id = crypto.randomUUID(), now = new Date().toISOString();
  const summary = JSON.stringify({ version: 1, host: url.hostname, checks: result.checks.map(({ key, label, status, weight, detail, fix, why }) => ({ key, label, status, weight, detail, fix, why })), pitch: result.pitch, loadMs: result.loadMs, bytes: result.bytes, builder: result.builder });
  const ownerApproval = session.user.role === "owner";
  const reviewStatus = ownerApproval ? "approved" : "pending";
  const guard = "EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)";
  const results = await db.batch([
    db.prepare(`INSERT INTO crm_audits (tenant_id,id,contact_id,audit_date,score,coverage,confidence,summary_json,report_url,created_at,review_status,run_by_user_id)
      SELECT ?,?,?,?,?,?,?,?,'',?,?,? WHERE ${guard}`).bind(TENANT, id, contactId, today, result.score, result.coverage, result.confidence, summary, now, reviewStatus, session.user.id, TENANT, contactId),
    db.prepare(`UPDATE crm_contacts SET audit_score=?,audit_date=?,updated_at=?,outreach_cleared=? WHERE tenant_id=? AND id=? AND EXISTS (SELECT 1 FROM crm_audits WHERE tenant_id=? AND id=? AND contact_id=?)`).bind(result.score, today, now, ownerApproval ? 1 : 0, TENANT, contactId, TENANT, id, contactId),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'audit.created','contact',?,?,? WHERE ${guard}`).bind(TENANT, crypto.randomUUID(), session.user.id, contactId, now, JSON.stringify({ score: result.score, confidence: result.confidence }), TENANT, contactId),
  ]);
  if (results.some((r) => r?.meta?.changes !== 1)) return fail(500, "The audit could not be saved");
  return ok({ ok: true, awaitingApproval: !ownerApproval, audit: { id, auditDate: today, score: result.score, coverage: result.coverage, confidence: result.confidence, summary: JSON.parse(summary) } }, 201);
}
