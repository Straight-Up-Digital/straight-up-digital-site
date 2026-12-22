// Day-to-day tools: next actions, first-contact speed, duplicate merge, audit queue, Google Maps checks,
// client report links, monthly report and CSV import preview. Personal data stays in the encrypted vault.
import { auditApi } from "./audit.ts";
import { dailyCap, parseSerpResults } from "./sweeps.ts";
import type { Candidate } from "./sweeps.ts";
import { isSuppressed } from "./suppression.ts";
import { decryptVaultPayload, encryptVaultPayload, lookupHashStatements, lookupIdentityCandidates, lookupToken, vaultContext, vaultUpsertStatement } from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type XSession = { user: { id: string; role: string; [k: string]: unknown } };
type XEnv = PiiCryptoEnv & { CRM_DB: D1Database; SERPAPI_KEY?: string; SWEEP_DAILY_CAP?: string };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const isAdmin = (s: XSession) => s.user.role === "owner" || s.user.role === "admin";
/** Final authority over audit approval and outreach clearance. Admins can read the queue but cannot decide. */
const isOwner = (s: XSession) => s.user.role === "owner";
/** True when no newer audit exists for the same contact. Use with alias `a` for crm_audits. */
const LATEST_AUDIT = "NOT EXISTS (SELECT 1 FROM crm_audits b WHERE b.tenant_id=a.tenant_id AND b.contact_id=a.contact_id AND (b.created_at>a.created_at OR (b.created_at=a.created_at AND b.id>a.id)))";
const ID = "[A-Za-z0-9_-]{1,128}";

type Pii = Record<string, unknown> & { businessName?: string; town?: string; websiteUrl?: string; sector?: string; phone?: string; email?: string; notes?: string; extra?: Record<string, unknown> };
async function readPii(env: XEnv, id: string, ciphertext: unknown): Promise<Pii | null> {
  if (typeof ciphertext !== "string") return null;
  try { return await decryptVaultPayload<Pii>(env, vaultContext(TENANT, "contact", id), ciphertext); } catch { return null; }
}
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return null;
  try { const v = JSON.parse(await request.text()); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}
export const normName = (s: string) => s.toLowerCase().replace(/&/gu, "and").replace(/[^a-z0-9]/gu, "");

/** 1-based position of the business among Maps results, or null when it is not there. */
export function matchPosition(candidates: Array<{ name: string }>, businessName: string): number | null {
  const want = normName(businessName);
  if (want.length < 3) return null;
  const i = candidates.findIndex((c) => { const got = normName(c.name); return got.length >= 3 && (got === want || got.includes(want) || want.includes(got)); });
  return i < 0 ? null : i + 1;
}
export function parseMapsResponse(data: unknown): Candidate[] {
  const list = parseSerpResults(data);
  const place = (data as { place_results?: Record<string, unknown> })?.place_results;
  if (!list.length && place && typeof place.title === "string") {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return [{ placeId: String(place.place_id || "single"), name: place.title.slice(0, 120), phone: "", website: "", address: "", rating: num(place.rating), reviews: num(place.reviews), category: "" }];
  }
  return list;
}


const hostOf = (url: string) => { try { return new URL(url.includes("//") ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./u, ""); } catch { return ""; } };
const PLATFORMS: Array<[string, RegExp]> = [
  ["Facebook", /(^|\.)facebook\.com$/u], ["Instagram", /(^|\.)instagram\.com$/u], ["LinkedIn", /(^|\.)linkedin\.com$/u],
  ["Booking.com", /(^|\.)booking\.com$/u], ["Tripadvisor", /(^|\.)tripadvisor\./u], ["Airbnb", /(^|\.)airbnb\./u],
  ["Yellow Pages", /(^|\.)yellosa\.co\.za$|(^|\.)yellowpages\.co\.za$/u], ["Hello Peter", /(^|\.)hellopeter\.com$/u],
];
export type Organic = { position: number; title: string; link: string };
export function parseOrganic(data: unknown): Organic[] {
  const list = (data as { organic_results?: unknown })?.organic_results;
  if (!Array.isArray(list)) return [];
  const out: Organic[] = [];
  for (const raw of list.slice(0, 30)) {
    const r = raw as Record<string, unknown>;
    if (typeof r.link !== "string") continue;
    out.push({ position: typeof r.position === "number" ? r.position : out.length + 1, title: typeof r.title === "string" ? r.title.slice(0, 200) : "", link: r.link.slice(0, 500) });
  }
  return out;
}
/** Position of the business's own website among organic results, or null. */
export function ownSitePosition(results: Organic[], websiteUrl: string): number | null {
  const own = hostOf(websiteUrl);
  if (!own) return null;
  const hit = results.find((r) => { const h = hostOf(r.link); return h === own || h.endsWith(`.${own}`); });
  return hit ? hit.position : null;
}
/** Which known platforms carry a result that mentions the business name, plus any rating shown in the knowledge panel. */
export function platformsFound(results: Organic[], businessName: string, websiteUrl: string, data?: unknown): { platforms: string[]; rating: number | null; reviews: number | null } {
  const want = normName(businessName), found = new Set<string>();
  if (want.length >= 3) {
    for (const r of results) {
      const t = normName(r.title) + normName(r.link);
      if (!t.includes(want)) continue;
      const h = hostOf(r.link);
      const p = PLATFORMS.find(([, re]) => re.test(h));
      if (p) found.add(p[0]); else if (websiteUrl && hostOf(websiteUrl) === h) found.add("Own website");
    }
  }
  const kg = (data as { knowledge_graph?: Record<string, unknown> })?.knowledge_graph;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return { platforms: [...found], rating: num(kg?.rating), reviews: num(kg?.review_count ?? kg?.reviews) };
}

const CREDIT_WHERE = "tenant_id=? AND created_at>=? AND status<>'failed' AND payload_json NOT LIKE '%\"cached\":true%'";
/** Searches used today. A job that failed at the provider does not count; running and finished jobs do. */
async function creditsUsedToday(db: D1Database): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  return (await db.prepare(`SELECT COUNT(*) n FROM crm_sweep_jobs WHERE ${CREDIT_WHERE}`).bind(TENANT, `${today}T00:00:00.000Z`).first<{ n: number }>())?.n || 0;
}
/** Reserve one search in a single statement, so parallel requests cannot go past the daily limit.
 *  Failed jobs are also capped at the same number, so a broken provider cannot be hammered all day. */
async function reserveCredit(db: D1Database, cap: number, town: string, trade: string): Promise<string | null> {
  const now = new Date().toISOString(), since = `${now.slice(0, 10)}T00:00:00.000Z`, jobId = crypto.randomUUID();
  const res = await db.prepare(`INSERT INTO crm_sweep_jobs (tenant_id,id,job_id,town,trade,status,payload_json,created_at,updated_at)
    SELECT ?,?,?,?,?,'processing','{}',?,? WHERE (SELECT COUNT(*) FROM crm_sweep_jobs WHERE ${CREDIT_WHERE}) < ?
    AND (SELECT COUNT(*) FROM crm_sweep_jobs WHERE tenant_id=? AND created_at>=? AND status='failed') < ?`)
    .bind(TENANT, jobId, jobId, town.slice(0, 80), trade, now, now, TENANT, since, cap, TENANT, since, cap).run();
  return res.meta?.changes === 1 ? jobId : null;
}
async function finishJob(db: D1Database, jobId: string, failure: string | null): Promise<void> {
  try {
    await db.prepare("UPDATE crm_sweep_jobs SET status=?,error_log=?,updated_at=? WHERE tenant_id=? AND id=?").bind(failure ? "failed" : "completed", failure || "", new Date().toISOString(), TENANT, jobId).run();
  } catch { /* the job row stays as processing and still counts, which is the safe side */ }
}
type SerpOutcome = { ok: true; data: unknown } | { ok: false; reason: "timeout" | "network" | "provider_status" | "provider_error" | "malformed"; message: string };
/** One SerpApi call. Never returns the provider's text or the key, only a short reason. */
async function serpFetch(fetcher: typeof fetch, params: Record<string, string>): Promise<SerpOutcome> {
  let res: Response;
  try {
    const url = new URL("https://serpapi.com/search.json");
    url.search = new URLSearchParams(params).toString();
    res = await fetcher(url.toString(), { signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    return (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) ? { ok: false, reason: "timeout", message: "The search timed out." } : { ok: false, reason: "network", message: "The search could not connect." };
  }
  if (!res.ok) return { ok: false, reason: "provider_status", message: `The search service returned ${res.status}.` };
  let data: unknown;
  try { data = await res.json(); } catch { return { ok: false, reason: "malformed", message: "The search service sent an unreadable answer." }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "malformed", message: "The search service sent an unreadable answer." };
  const err = (data as { error?: unknown }).error;
  if (typeof err === "string" && err) {
    if (/hasn't returned any results|no results/iu.test(err)) return { ok: true, data: {} };
    return { ok: false, reason: "provider_error", message: "The search service reported a problem." };
  }
  return { ok: true, data };
}

async function sha256Hex(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c] as string));

/** Public client report. No business name or contact details are ever shown, only the website address and findings. */
export async function publicReportPage(env: { CRM_DB: D1Database }, token: string): Promise<Response> {
  const htmlHeaders = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
  const gone = () => new Response("<!doctype html><meta charset=utf-8><title>Report unavailable</title><body style=\"font:16px system-ui;max-width:560px;margin:15vh auto;padding:0 16px\"><h1>This report link is no longer active</h1><p>Please ask Straight Up Digital for a fresh link.</p>", { status: 404, headers: htmlHeaders });
  if (!/^[A-Za-z0-9_-]{20,80}$/u.test(token)) return gone();
  const share = await env.CRM_DB.prepare("SELECT audit_id,contact_id,expires_at,revoked_at FROM crm_audit_shares WHERE tenant_id=? AND token_hash=?").bind(TENANT, await sha256Hex(token)).first<{ audit_id: string; contact_id: string; expires_at: string; revoked_at: string }>();
  if (!share || share.revoked_at || Date.parse(share.expires_at) < Date.now()) return gone();
  const audit = await env.CRM_DB.prepare("SELECT audit_date,score,summary_json FROM crm_audits WHERE tenant_id=? AND id=? AND contact_id=?").bind(TENANT, share.audit_id, share.contact_id).first<{ audit_date: string; score: number; summary_json: string }>();
  if (!audit) return gone();
  let s: { host?: string; checks?: Array<{ label: string; status: string; weight: number; detail: string; fix: string; why: string }> } = {};
  try { s = JSON.parse(audit.summary_json || "{}"); } catch { /* empty */ }
  const checks = Array.isArray(s.checks) ? s.checks : [];
  const problems = checks.filter((c) => c.status === "fail" || c.status === "warn").sort((a, b) => b.weight * (b.status === "fail" ? 1 : 0.5) - a.weight * (a.status === "fail" ? 1 : 0.5));
  const passed = checks.filter((c) => c.status === "pass");
  const band = audit.score >= 75 ? "Strong" : audit.score >= 50 ? "Needs work" : "Weak";
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Website audit</title><style>
body{font:16px/1.5 system-ui,sans-serif;color:#111;max-width:760px;margin:0 auto;padding:24px 16px 48px}h1{font-size:26px;margin:0 0 4px}h2{font-size:20px;margin:28px 0 8px}.score{font-size:48px;font-weight:700}.m{color:#555}li{margin:0 0 16px}.tag{display:inline-block;font-size:12px;font-weight:700;border:1px solid #111;border-radius:4px;padding:0 6px;margin-right:6px}.foot{margin-top:36px;border-top:1px solid #ccc;padding-top:12px;font-size:14px}@media print{body{padding:0}}
</style></head><body><h1>Website audit for ${esc(s.host || "your website")}</h1><p class="m">Checked on ${esc(audit.audit_date)}. Prepared by Straight Up Digital.</p>
<p><span class="score">${esc(audit.score)}</span> / 100 &middot; ${esc(band)}</p>
<h2>What to fix</h2>${problems.length ? `<ol>${problems.map((c) => `<li><span class="tag">${c.status === "fail" ? "Fix" : "Improve"}</span><strong>${esc(c.label)}</strong><br>${esc(c.detail)}<br><span class="m">What to do: ${esc(c.fix)}</span><br><span class="m">Why it matters: ${esc(c.why)}</span></li>`).join("")}</ol>` : "<p>No problems found.</p>"}
<h2>What is already working</h2>${passed.length ? `<ul>${passed.map((c) => `<li>${esc(c.label)}</li>`).join("")}</ul>` : "<p>Nothing passed yet.</p>"}
<p class="foot">This is an automated review of the public parts of your website. It does not guarantee rankings or results. Want help fixing these? Visit straightupdigital.co.za or reply to the person who sent you this link. Use your browser's Print option to save this page as a PDF.</p></body></html>`;
  return new Response(body, { status: 200, headers: htmlHeaders });
}

export async function extrasApi(request: Request, path: string, method: string, session: XSession, env: XEnv, fetcher: typeof fetch = fetch): Promise<Response | null> {
  const db = env.CRM_DB, consultant = session.user.role === "consultant";
  const visible = consultant ? " AND c.assigned_user_id=?" : "";
  const vb = consultant ? [session.user.id] : [];
  const today = new Date().toISOString().slice(0, 10);

  // ---------- Next actions ----------
  if (path === "/api/next-actions" && method === "GET") {
    const open = "c.lead_status NOT IN ('do_not_contact','not_interested','active_client') AND c.pipeline_stage NOT IN ('lost','live')";
    const rows = await db.prepare(`SELECT c.id,c.pipeline_stage,c.next_follow_up_date,c.quote_amount_cents,c.assigned_user_id,c.created_at,c.updated_at,v.ciphertext,
        (SELECT COUNT(*) FROM crm_activities a WHERE a.tenant_id=c.tenant_id AND a.contact_id=c.id AND a.direction='outbound') sent
      FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id
      WHERE c.tenant_id=? AND ${open}${visible} AND ((c.next_follow_up_date<>'' AND c.next_follow_up_date<=?) OR (c.pipeline_stage='new' AND c.next_follow_up_date='') OR (c.pipeline_stage='quoted' AND c.updated_at<?))
      ORDER BY CASE WHEN c.next_follow_up_date<>'' THEN c.next_follow_up_date ELSE '9999' END, c.created_at DESC LIMIT 150`)
      .bind(TENANT, ...vb, today, new Date(Date.now() - 7 * 86_400_000).toISOString()).all<Record<string, unknown>>();
    const items = [];
    for (const r of rows.results || []) {
      const pii = await readPii(env, String(r.id), r.ciphertext);
      const due = String(r.next_follow_up_date || "");
      const kind = due && due < today ? "overdue" : due === today ? "today" : r.pipeline_stage === "quoted" ? "quote_chase" : "first_contact";
      if (kind === "first_contact" && Number(r.sent) > 0) continue;
      items.push({ id: r.id, kind, businessName: pii?.businessName || "", town: pii?.town || "", phone: pii?.phone || "", stage: r.pipeline_stage, dueDate: due, quoteCents: r.quote_amount_cents ?? null });
    }
    const order = { overdue: 0, today: 1, quote_chase: 2, first_contact: 3 } as Record<string, number>;
    items.sort((a, b) => order[a.kind] - order[b.kind]);
    return ok({ items: items.slice(0, 100), today });
  }

  // ---------- First-contact speed ----------
  if (path === "/api/insights/first-contact" && method === "GET") {
    const rows = await db.prepare(`SELECT c.created_at, (SELECT MIN(a.created_at) FROM crm_activities a WHERE a.tenant_id=c.tenant_id AND a.contact_id=c.id AND a.direction='outbound') first_at
      FROM crm_contacts c WHERE c.tenant_id=? AND c.source='website_inbound'${visible} ORDER BY c.created_at DESC LIMIT 500`).bind(TENANT, ...vb).all<{ created_at: string; first_at: string | null }>();
    const hours: number[] = []; let waiting = 0;
    for (const r of rows.results || []) {
      if (!r.first_at) { waiting++; continue; }
      const h = (Date.parse(r.first_at) - Date.parse(r.created_at)) / 3_600_000;
      if (Number.isFinite(h)) hours.push(Math.max(0, h));
    }
    hours.sort((a, b) => a - b);
    const median = hours.length ? hours[Math.floor(hours.length / 2)] : null;
    return ok({ answered: hours.length, waiting, medianHours: median === null ? null : Math.round(median * 10) / 10,
      withinHour: hours.filter((h) => h <= 1).length, withinDay: hours.filter((h) => h <= 24).length });
  }

  // ---------- CSV import preview ----------
  if (path === "/api/admin/import/preview" && method === "POST") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const body = await readJson(request);
    const rows = Array.isArray(body?.rows) ? (body?.rows as unknown[]) : null;
    if (!rows || rows.length < 1 || rows.length > 500) return fail(400, "Send between 1 and 500 rows");
    const seen = new Set<string>();
    const out: { row: number; status: string; reason: string }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = (rows[i] && typeof rows[i] === "object" ? rows[i] : {}) as Record<string, unknown>;
      const name = typeof r.businessName === "string" ? r.businessName.trim() : "";
      const email = typeof r.email === "string" ? r.email.trim().toLowerCase() : "";
      const phone = typeof r.phone === "string" ? r.phone.trim() : "";
      let status = "ok", reason = "";
      if (name.length < 2 || name.length > 120) { status = "invalid"; reason = "Business name is missing or too long"; }
      else if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) { status = "invalid"; reason = "Email address looks wrong"; }
      else if (phone && phone.replace(/\D/gu, "").length < 7) { status = "invalid"; reason = "Phone number looks wrong"; }
      else if (!email && !phone) { status = "invalid"; reason = "Needs an email or a phone number"; }
      if (status === "ok" && await isSuppressed(env, { email, phone })) { status = "opted_out"; reason = "Asked not to be contacted"; }
      if (status === "ok") {
        const keys = [email && `e:${email}`, phone && `p:${phone.replace(/\D/gu, "").slice(-9)}`].filter(Boolean) as string[];
        if (keys.some((k) => seen.has(k))) { status = "duplicate_in_file"; reason = "Repeated in this file"; } else keys.forEach((k) => seen.add(k));
      }
      if (status === "ok") {
        for (const [kind, value] of [["email", email], ["phone", phone]] as const) {
          if (!value || status !== "ok") continue;
          for (const cand of await lookupIdentityCandidates(env, TENANT, kind, value)) {
            const hit = await db.prepare("SELECT 1 x FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='contact' AND identity_type=? AND key_id=? AND lookup_hmac=? LIMIT 1").bind(TENANT, kind, cand.keyId, cand.digest).first();
            if (hit) { status = "duplicate"; reason = "Already in the CRM"; break; }
          }
        }
      }
      out.push({ row: i, status, reason });
    }
    const count = (s: string) => out.filter((o) => o.status === s).length;
    return ok({ rows: out, summary: { ok: count("ok"), invalid: count("invalid"), duplicate: count("duplicate") + count("duplicate_in_file"), optedOut: count("opted_out") } });
  }

  // ---------- Duplicate merge ----------
  if (path === "/api/admin/contacts/merge" && method === "POST") {
    if (session.user.role !== "owner") return fail(403, "Owner access required");
    const body = await readJson(request);
    const keepId = body?.keepId, mergeId = body?.mergeId;
    if (typeof keepId !== "string" || typeof mergeId !== "string" || !new RegExp(`^${ID}$`, "u").test(keepId) || !new RegExp(`^${ID}$`, "u").test(mergeId) || keepId === mergeId) return fail(400, "Choose two different contacts");
    const load = (id: string) => db.prepare("SELECT c.id,c.email,c.phone,c.quote_amount_cents,v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id WHERE c.tenant_id=? AND c.id=?").bind(TENANT, id).first<Record<string, unknown>>();
    const [keep, gone] = await Promise.all([load(keepId), load(mergeId)]);
    if (!keep || !gone) return fail(404, "Contact not found");
    const kp = await readPii(env, keepId, keep.ciphertext), gp = await readPii(env, mergeId, gone.ciphertext);
    if (!kp || !gp) return fail(409, "Contact details could not be read, so they cannot be merged");
    const merged: Pii = { ...kp };
    for (const k of ["firstName", "surname", "email", "phone", "location", "town", "websiteUrl", "sector"]) if (!String(merged[k] || "").trim() && String(gp[k] || "").trim()) merged[k] = gp[k];
    const nk = String(kp.notes || "").trim(), ng = String(gp.notes || "").trim();
    merged.notes = (ng && ng !== nk ? [nk, ng].filter(Boolean).join("\n\n") : nk).slice(0, 5000);
    merged.extra = { ...(gp.extra || {}), ...(kp.extra || {}) };
    const now = new Date().toISOString();
    const context = vaultContext(TENANT, "contact", keepId);
    const encrypted = await encryptVaultPayload(env, context, merged);
    const guard = { sql: "EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)", bindings: [TENANT, keepId] };
    const move = (table: string) => db.prepare(`UPDATE ${table} SET contact_id=? WHERE tenant_id=? AND contact_id=?`).bind(keepId, TENANT, mergeId);
    const statements: D1PreparedStatement[] = [
      ...["crm_activities", "crm_quotes", "crm_invoices", "crm_payments", "crm_recurring_items", "crm_audits", "crm_commissions", "crm_audit_jobs", "crm_report_files", "crm_audit_shares"].map(move),
      db.prepare("UPDATE OR IGNORE crm_projects SET contact_id=? WHERE tenant_id=? AND contact_id=?").bind(keepId, TENANT, mergeId),
      db.prepare("UPDATE crm_website_enquiries SET linked_contact_id=? WHERE tenant_id=? AND linked_contact_id=?").bind(keepId, TENANT, mergeId),
      db.prepare("UPDATE OR IGNORE crm_maps_checks SET contact_id=? WHERE tenant_id=? AND contact_id=?").bind(keepId, TENANT, mergeId),
      db.prepare("UPDATE crm_contacts SET quote_amount_cents=COALESCE(quote_amount_cents,?),updated_at=? WHERE tenant_id=? AND id=?").bind(gone.quote_amount_cents ?? null, now, TENANT, keepId),
      db.prepare("DELETE FROM crm_pii_lookup_hashes WHERE tenant_id=? AND entity_type='contact' AND entity_id=?").bind(TENANT, mergeId),
    ];
    for (const kind of ["email", "phone"] as const) {
      const value = String(merged[kind] || "").trim();
      if (!value || String(kp[kind] || "").trim()) continue;
      const cands = await lookupIdentityCandidates(env, TENANT, kind, kind === "email" ? value.toLowerCase() : value);
      const active = cands.find((c) => c.keyId === (env as unknown as { CRM_PII_ACTIVE_LOOKUP_KEY_ID?: string }).CRM_PII_ACTIVE_LOOKUP_KEY_ID);
      statements.push(db.prepare(`UPDATE crm_contacts SET ${kind}=? WHERE tenant_id=? AND id=?`).bind(active ? lookupToken(active) : "", TENANT, keepId));
      statements.push(...lookupHashStatements(db, context, kind, cands, now, guard));
    }
    statements.push(vaultUpsertStatement(db, context, encrypted, now, guard));
    statements.push(db.prepare("DELETE FROM crm_pii_vault WHERE tenant_id=? AND entity_type='contact' AND entity_id=?").bind(TENANT, mergeId));
    statements.push(db.prepare("DELETE FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, mergeId));
    statements.push(db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'contact.merged','contact',?,?,? WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=?)`).bind(TENANT, crypto.randomUUID(), session.user.id, keepId, now, JSON.stringify({ mergedId: mergeId }), TENANT, keepId));
    const results = await db.batch(statements);
    if (results.at(-1)?.meta?.changes !== 1) return fail(500, "The merge could not be recorded");
    return ok({ ok: true, keptId: keepId });
  }

  // ---------- Audit queue ----------
  if (path === "/api/admin/audit-queue" && method === "GET") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const town = (new URL(request.url).searchParams.get("town") || "").trim().toLowerCase();
    const rows = await db.prepare(`SELECT c.id,v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id
      WHERE c.tenant_id=? AND c.lead_status NOT IN ('do_not_contact','not_interested') AND NOT EXISTS (SELECT 1 FROM crm_audits a WHERE a.tenant_id=c.tenant_id AND a.contact_id=c.id)
      ORDER BY c.created_at DESC LIMIT 600`).bind(TENANT).all<{ id: string; ciphertext: string | null }>();
    const queue = []; let noWebsite = 0; const towns: Record<string, number> = {};
    for (const r of rows.results || []) {
      const pii = await readPii(env, r.id, r.ciphertext); if (!pii) continue;
      const t = String(pii.town || "").trim();
      if (!String(pii.websiteUrl || "").trim()) { noWebsite++; continue; }
      towns[t || "(no town)"] = (towns[t || "(no town)"] || 0) + 1;
      if (town && t.toLowerCase() !== town) continue;
      queue.push({ id: r.id, businessName: pii.businessName || "", town: t, website: pii.websiteUrl });
    }
    return ok({ queue: queue.slice(0, 200), total: queue.length, noWebsite, towns });
  }
  if (path === "/api/admin/audit-queue/run" && method === "POST") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const body = await readJson(request);
    const ids = Array.isArray(body?.contactIds) ? (body?.contactIds as unknown[]).filter((x): x is string => typeof x === "string" && new RegExp(`^${ID}$`, "u").test(x)).slice(0, 5) : [];
    if (!ids.length) return fail(400, "Pick up to 5 leads to audit");
    const results = [];
    for (const id of ids) {
      const res = await auditApi(new Request(`https://crm.internal/api/contacts/${id}/audit`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), `/api/contacts/${id}/audit`, "POST", session, env, fetcher);
      const data = res ? await res.json().catch(() => ({})) as Record<string, unknown> : {};
      results.push({ id, ok: Boolean(data.ok), score: (data.audit as { score?: number } | undefined)?.score ?? null, message: String(data.error || data.message || (data.noWebsite ? "No website saved" : "")) });
    }
    return ok({ results });
  }

  // ---------- Google Maps checks (listed / rank) ----------
  if (path === "/api/admin/maps-checks" && method === "GET") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const rows = await db.prepare(`SELECT m.contact_id,m.kind,m.status,m.position,m.rating,m.reviews,m.checked_at,v.ciphertext FROM crm_maps_checks m
      LEFT JOIN crm_pii_vault v ON v.tenant_id=m.tenant_id AND v.entity_type='contact' AND v.entity_id=m.contact_id WHERE m.tenant_id=? ORDER BY m.checked_at DESC LIMIT 200`).bind(TENANT).all<Record<string, unknown>>();
    const checks = [];
    for (const r of rows.results || []) { const pii = await readPii(env, String(r.contact_id), r.ciphertext); checks.push({ contactId: r.contact_id, businessName: pii?.businessName || "", town: pii?.town || "", kind: r.kind, status: r.status, position: r.position, rating: r.rating, reviews: r.reviews, checkedAt: r.checked_at }); }
    return ok({ checks, usedToday: await creditsUsedToday(db), cap: dailyCap(env), configured: Boolean(env.SERPAPI_KEY) });
  }
  if (path === "/api/admin/maps-check" && method === "POST") {
    const body = await readJson(request);
    const id = body?.contactId, kind = body?.kind;
    if (typeof id !== "string" || !new RegExp(`^${ID}$`, "u").test(id) || (kind !== "listed" && kind !== "rank")) return fail(400, "Choose a lead and a check type");
    if (!env.SERPAPI_KEY) return fail(503, "Maps checks are not switched on yet. The SerpApi key has not been added to the CRM.");
    const row = await db.prepare("SELECT v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id WHERE c.tenant_id=? AND c.id=?"+(session.user.role === "consultant" ? " AND c.assigned_user_id=?" : "")).bind(TENANT, id, ...(session.user.role === "consultant" ? [session.user.id] : [])).first<{ ciphertext: string | null }>();
    const pii = row ? await readPii(env, id, row.ciphertext) : null;
    if (!pii || !pii.businessName) return fail(404, "Contact not found");
    const town = String(pii.town || "").trim();
    const category = String(pii.sector || (pii.extra?.categories as string) || "").trim();
    if (!town || (kind === "rank" && !category)) return fail(422, kind === "rank" ? "This lead needs a town and a business type (sector) first." : "This lead needs a town first.");
    const cap = dailyCap(env);
    const jobId = cap === 0 ? null : await reserveCredit(db, cap, town, `maps-${kind}`);
    if (!jobId) return fail(429, `Daily search limit of ${cap} reached.`);
    const now = new Date().toISOString();
    const got = await serpFetch(fetcher, { engine: "google_maps", q: kind === "listed" ? `${pii.businessName} ${town}` : `${category} in ${town}`, type: "search", hl: "en", gl: "za", api_key: env.SERPAPI_KEY });
    if (!got.ok) { await finishJob(db, jobId, got.reason); return fail(502, `${got.message} It was not counted against today's limit. Try again shortly.`); }
    const candidates: Candidate[] = parseMapsResponse(got.data);
    const position = matchPosition(candidates, pii.businessName);
    const hit = position ? candidates[position - 1] : null;
    const status = kind === "listed" ? (position ? "listed" : "not_listed") : (position ? "ranked" : "not_ranked");
    await db.prepare(`INSERT INTO crm_maps_checks (tenant_id,contact_id,kind,status,position,rating,reviews,checked_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,contact_id,kind) DO UPDATE SET status=excluded.status,position=excluded.position,rating=excluded.rating,reviews=excluded.reviews,checked_at=excluded.checked_at`)
      .bind(TENANT, id, kind, status, position, hit?.rating ?? null, hit?.reviews ?? null, now).run();
    await finishJob(db, jobId, null);
    return ok({ ok: true, status, position, rating: hit?.rating ?? null, reviews: hit?.reviews ?? null, resultsSeen: candidates.length, usedToday: await creditsUsedToday(db), cap });
  }


  // ---------- Web search checks (own-site rank, platform presence) ----------
  if (path === "/api/admin/web-checks" && method === "GET") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const rows = await db.prepare(`SELECT m.contact_id,m.kind,m.status,m.position,m.platforms,m.rating,m.reviews,m.checked_at,v.ciphertext FROM crm_web_checks m
      LEFT JOIN crm_pii_vault v ON v.tenant_id=m.tenant_id AND v.entity_type='contact' AND v.entity_id=m.contact_id WHERE m.tenant_id=? ORDER BY m.checked_at DESC LIMIT 200`).bind(TENANT).all<Record<string, unknown>>();
    const checks = [];
    for (const r of rows.results || []) { const pii = await readPii(env, String(r.contact_id), r.ciphertext); checks.push({ contactId: r.contact_id, businessName: pii?.businessName || "", town: pii?.town || "", kind: r.kind, status: r.status, position: r.position, platforms: r.platforms, rating: r.rating, reviews: r.reviews, checkedAt: r.checked_at }); }
    return ok({ checks, usedToday: await creditsUsedToday(db), cap: dailyCap(env), configured: Boolean(env.SERPAPI_KEY) });
  }
  if (path === "/api/admin/web-check" && method === "POST") {
    const body = await readJson(request);
    const id = body?.contactId, kind = body?.kind;
    if (typeof id !== "string" || !new RegExp(`^${ID}$`, "u").test(id) || (kind !== "web_rank" && kind !== "platforms")) return fail(400, "Choose a lead and a check type");
    if (!env.SERPAPI_KEY) return fail(503, "Web checks are not switched on yet. The SerpApi key has not been added to the CRM.");
    const row = await db.prepare("SELECT v.ciphertext FROM crm_contacts c LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id WHERE c.tenant_id=? AND c.id=?"+(session.user.role === "consultant" ? " AND c.assigned_user_id=?" : "")).bind(TENANT, id, ...(session.user.role === "consultant" ? [session.user.id] : [])).first<{ ciphertext: string | null }>();
    const pii = row ? await readPii(env, id, row.ciphertext) : null;
    if (!pii || !pii.businessName) return fail(404, "Contact not found");
    const town = String(pii.town || "").trim(), category = String(pii.sector || (pii.extra?.categories as string) || "").trim();
    const website = String(pii.websiteUrl || "").trim();
    if (!town || (kind === "web_rank" && !category)) return fail(422, kind === "web_rank" ? "This lead needs a town and a business type (sector) first." : "This lead needs a town first.");
    const now = new Date().toISOString();
    const save = (status: string, position: number | null, platforms: string, rating: number | null, reviews: number | null) => db.prepare(`INSERT INTO crm_web_checks (tenant_id,contact_id,kind,status,position,platforms,rating,reviews,checked_at) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,contact_id,kind) DO UPDATE SET status=excluded.status,position=excluded.position,platforms=excluded.platforms,rating=excluded.rating,reviews=excluded.reviews,checked_at=excluded.checked_at`)
      .bind(TENANT, id, kind, status, position, platforms, rating, reviews, now).run();
    if (kind === "web_rank" && !website) { await save("no_website", null, "", null, null); return ok({ ok: true, status: "no_website", position: null, platforms: [], usedToday: await creditsUsedToday(db), cap: dailyCap(env) }); }
    const cap = dailyCap(env);
    const jobId = cap === 0 ? null : await reserveCredit(db, cap, town, `web-${kind}`);
    if (!jobId) return fail(429, `Daily search limit of ${cap} reached.`);
    const got = await serpFetch(fetcher, { engine: "google", q: kind === "web_rank" ? `${category} ${town}` : `${pii.businessName} ${town}`, hl: "en", gl: "za", google_domain: "google.co.za", num: "20", api_key: env.SERPAPI_KEY });
    if (!got.ok) { await finishJob(db, jobId, got.reason); return fail(502, `${got.message} It was not counted against today's limit. Try again shortly.`); }
    const data = got.data;
    const results = parseOrganic(data);
    let out: { status: string; position: number | null; platforms: string[]; rating: number | null; reviews: number | null };
    if (kind === "web_rank") {
      const position = ownSitePosition(results, website);
      out = { status: position ? "ranked" : "not_ranked", position, platforms: [], rating: null, reviews: null };
    } else {
      const f = platformsFound(results, pii.businessName, website, data);
      out = { status: f.platforms.length ? "found" : "not_found", position: null, ...f };
    }
    await save(out.status, out.position, out.platforms.join(", "), out.rating, out.reviews);
    await finishJob(db, jobId, null);
    return ok({ ok: true, ...out, resultsSeen: results.length, usedToday: await creditsUsedToday(db), cap });
  }


  // ---------- Online presence summary for one lead (all saved checks) ----------
  const presenceMatch = path.match(new RegExp(`^/api/contacts/(${ID})/online-presence$`, "u"));
  if (presenceMatch && method === "GET") {
    const own = await db.prepare(`SELECT 1 ok FROM crm_contacts c WHERE c.tenant_id=? AND c.id=?${consultant ? " AND c.assigned_user_id=?" : ""}`).bind(TENANT, presenceMatch[1], ...(consultant ? [session.user.id] : [])).first();
    if (!own) return fail(404, "Contact not found");
    const maps = await db.prepare("SELECT kind,status,position,rating,reviews,checked_at FROM crm_maps_checks WHERE tenant_id=? AND contact_id=?").bind(TENANT, presenceMatch[1]).all<Record<string, unknown>>();
    const web = await db.prepare("SELECT kind,status,position,platforms,rating,reviews,checked_at FROM crm_web_checks WHERE tenant_id=? AND contact_id=?").bind(TENANT, presenceMatch[1]).all<Record<string, unknown>>();
    return ok({ checks: [...(maps.results || []).map((r) => ({ source: "maps", ...r })), ...(web.results || []).map((r) => ({ source: "web", ...r }))] });
  }

  // ---------- Audit review: rep audits wait for owner approval ----------
  if (path === "/api/admin/audit-reviews" && method === "GET") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const status = new URL(request.url).searchParams.get("status");
    const want = status === "approved" || status === "rejected" ? status : "pending";
    const rows = await db.prepare(`SELECT a.id audit_id,a.contact_id,a.audit_date,a.score,a.coverage,a.summary_json,a.created_at,a.review_status,a.review_note,a.reviewed_at,a.reviewed_by_user_id,u.full_name rep_name,rv.full_name reviewer_name,c.outreach_cleared,v.ciphertext
      FROM crm_audits a JOIN crm_contacts c ON c.tenant_id=a.tenant_id AND c.id=a.contact_id
      LEFT JOIN crm_users u ON u.tenant_id=a.tenant_id AND u.id=a.run_by_user_id
      LEFT JOIN crm_users rv ON rv.tenant_id=a.tenant_id AND rv.id=a.reviewed_by_user_id
      LEFT JOIN crm_pii_vault v ON v.tenant_id=c.tenant_id AND v.entity_type='contact' AND v.entity_id=c.id
      WHERE a.tenant_id=? AND a.review_status=? ${want === "pending" ? `AND ${LATEST_AUDIT}` : ""} ORDER BY a.created_at DESC LIMIT 100`).bind(TENANT, want).all<Record<string, unknown>>();
    const reviews = [];
    for (const r of rows.results || []) {
      const pii = await readPii(env, String(r.contact_id), r.ciphertext);
      let findings: string[] = [], pitch = "";
      try { const sm = JSON.parse(String(r.summary_json || "{}")); pitch = typeof sm.pitch === "string" ? sm.pitch : ""; findings = (Array.isArray(sm.checks) ? sm.checks : []).filter((c: { status?: string }) => c.status === "fail").slice(0, 4).map((c: { label?: string }) => String(c.label || "")); } catch { /* ignore */ }
      reviews.push({ auditId: r.audit_id, contactId: r.contact_id, businessName: pii?.businessName || "", town: pii?.town || "", website: pii?.websiteUrl || "", repName: r.rep_name || "Owner", auditDate: r.audit_date, score: r.score, coverage: r.coverage, findings, pitch, createdAt: r.created_at, status: r.review_status, note: r.review_note, reviewedAt: r.reviewed_at, reviewedBy: r.reviewer_name || "", reviewedById: r.reviewed_by_user_id || "", cleared: r.outreach_cleared === 1 });
    }
    return ok({ reviews, canDecide: isOwner(session) });
  }
  const reviewMatch = path.match(new RegExp(`^/api/admin/audit-reviews/(${ID})$`, "u"));
  if (reviewMatch && method === "POST") {
    if (!isOwner(session)) return fail(403, "Only the owner can approve or reject an audit");
    const body = await readJson(request);
    const decision = body?.decision, note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) : "";
    if (decision !== "approved" && decision !== "rejected") return fail(400, "Choose approve or reject");
    const auditId = reviewMatch[1];
    const a = await db.prepare(`SELECT a.contact_id,a.review_status,CASE WHEN ${LATEST_AUDIT} THEN 1 ELSE 0 END is_latest FROM crm_audits a WHERE a.tenant_id=? AND a.id=?`).bind(TENANT, auditId).first<{ contact_id: string; review_status: string; is_latest: number }>();
    if (!a) return fail(404, "Audit not found");
    if (a.review_status !== "pending") return fail(409, "This audit has already been reviewed");
    if (a.is_latest !== 1) return fail(409, "A newer audit exists for this lead. Review the newer one.");
    const now = new Date().toISOString();
    // Every statement re-checks that this audit is still pending and latest, so two decisions at once cannot both win.
    const results = await db.batch([
      db.prepare(`UPDATE crm_audits SET review_status=?,reviewed_by_user_id=?,reviewed_at=?,review_note=? WHERE tenant_id=? AND id=? AND review_status='pending' AND ${LATEST_AUDIT.replaceAll("a.", "crm_audits.")}`).bind(decision, session.user.id, now, note, TENANT, auditId),
      db.prepare("UPDATE crm_contacts SET outreach_cleared=?,updated_at=? WHERE tenant_id=? AND id=? AND EXISTS (SELECT 1 FROM crm_audits WHERE tenant_id=? AND id=? AND review_status=? AND reviewed_by_user_id=? AND reviewed_at=?)").bind(decision === "approved" ? 1 : 0, now, TENANT, a.contact_id, TENANT, auditId, decision, session.user.id, now),
      db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_audits WHERE tenant_id=? AND id=? AND review_status=? AND reviewed_by_user_id=? AND reviewed_at=?)").bind(TENANT, crypto.randomUUID(), session.user.id, `audit.${decision}`, "contact", a.contact_id, now, JSON.stringify({ audit_id: auditId, has_note: Boolean(note) }), TENANT, auditId, decision, session.user.id, now),
    ]);
    if (results[0]?.meta?.changes !== 1) return fail(409, "This audit was just reviewed or replaced by a newer one. Refresh the list.");
    return ok({ ok: true, decision });
  }
  const clearMatch = path.match(new RegExp(`^/api/admin/contacts/(${ID})/clearance$`, "u"));
  if (clearMatch && method === "POST") {
    if (!isOwner(session)) return fail(403, "Only the owner can change outreach clearance");
    const body = await readJson(request);
    if (typeof body?.cleared !== "boolean") return fail(400, "Send cleared true or false");
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) : "";
    const cur = await db.prepare(`SELECT c.outreach_cleared,(SELECT a.review_status FROM crm_audits a WHERE a.tenant_id=c.tenant_id AND a.contact_id=c.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) latest_status FROM crm_contacts c WHERE c.tenant_id=? AND c.id=?`).bind(TENANT, clearMatch[1]).first<{ outreach_cleared: number; latest_status: string | null }>();
    if (!cur) return fail(404, "Contact not found");
    if (body.cleared && cur.latest_status === "pending") return fail(409, "The latest audit is still waiting for review. Approve it instead.");
    const now = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE crm_contacts SET outreach_cleared=?,updated_at=? WHERE tenant_id=? AND id=?").bind(body.cleared ? 1 : 0, now, TENANT, clearMatch[1]),
      db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)").bind(TENANT, crypto.randomUUID(), session.user.id, body.cleared ? "outreach.manually_cleared" : "outreach.manually_locked", "contact", clearMatch[1], now, JSON.stringify({ previous: cur.outreach_cleared === 1, now: body.cleared, has_note: Boolean(note) })),
    ]);
    return ok({ ok: true, cleared: body.cleared });
  }

  // ---------- Client report link ----------
  const shareMatch = path.match(new RegExp(`^/api/contacts/(${ID})/audits/(${ID})/share$`, "u"));
  if (shareMatch && (method === "POST" || method === "DELETE")) {
    const [, contactId, auditId] = shareMatch;
    const seen = await db.prepare(`SELECT 1 x FROM crm_contacts c WHERE c.tenant_id=? AND c.id=?${visible}`).bind(TENANT, contactId, ...vb).first();
    if (!seen) return fail(404, "Contact not found");
    const audit = await db.prepare("SELECT id FROM crm_audits WHERE tenant_id=? AND id=? AND contact_id=?").bind(TENANT, auditId, contactId).first();
    if (!audit) return fail(404, "Audit not found");
    const now = new Date().toISOString();
    if (method === "DELETE") {
      await db.batch([
        db.prepare("UPDATE crm_audit_shares SET revoked_at=? WHERE tenant_id=? AND audit_id=? AND revoked_at=''").bind(now, TENANT, auditId),
        db.prepare("UPDATE crm_audits SET client_report_published_at='' WHERE tenant_id=? AND id=?").bind(TENANT, auditId),
      ]);
      return ok({ ok: true });
    }
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
    const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const results = await db.batch([
      db.prepare("INSERT INTO crm_audit_shares (tenant_id,token_hash,contact_id,audit_id,created_by_user_id,created_at,expires_at) VALUES(?,?,?,?,?,?,?)").bind(TENANT, await sha256Hex(token), contactId, auditId, session.user.id, now, expires),
      db.prepare("UPDATE crm_audits SET client_report_published_at=? WHERE tenant_id=? AND id=?").bind(now, TENANT, auditId),
      db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,'audit.shared','contact',?,?,?)`).bind(TENANT, crypto.randomUUID(), session.user.id, contactId, now, JSON.stringify({ auditId })),
    ]);
    if (results[0]?.meta?.changes !== 1) return fail(500, "The link could not be created");
    return ok({ ok: true, url: `${new URL(request.url).origin}/report/${token}`, expiresAt: expires }, 201);
  }

  // ---------- Monthly report ----------
  if (path === "/api/admin/monthly-report" && method === "GET") {
    if (!isAdmin(session)) return fail(403, "Owner or admin access required");
    const month = new URL(request.url).searchParams.get("month") || today.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month)) return fail(400, "Month must look like 2026-12");
    const from = `${month}-01`, [y, m] = month.split("-").map(Number);
    const to = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1)).toISOString().slice(0, 10);
    const n = async (sql: string, ...b: unknown[]) => (await db.prepare(sql).bind(TENANT, ...b).first<{ n: number }>())?.n || 0;
    const fromTs = `${from}T00:00:00.000Z`, toTs = `${to}T00:00:00.000Z`;
    const [newLeads, inbound, contacted, audits, quotes, accepted, cleared, commissions] = await Promise.all([
      n("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND created_at>=? AND created_at<?", fromTs, toTs),
      n("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND source='website_inbound' AND created_at>=? AND created_at<?", fromTs, toTs),
      n("SELECT COUNT(DISTINCT contact_id) n FROM crm_activities WHERE tenant_id=? AND direction='outbound' AND created_at>=? AND created_at<?", fromTs, toTs),
      n("SELECT COUNT(*) n FROM crm_audits WHERE tenant_id=? AND created_at>=? AND created_at<?", fromTs, toTs),
      n("SELECT COUNT(*) n FROM crm_quotes WHERE tenant_id=? AND created_at>=? AND created_at<?", fromTs, toTs),
      n("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND pipeline_stage IN ('accepted','live') AND updated_at>=? AND updated_at<?", fromTs, toTs),
      n("SELECT COALESCE(SUM(amount_cents),0) n FROM crm_payments WHERE tenant_id=? AND payment_status='cleared' AND paid_on>=? AND paid_on<?", from, to),
      n("SELECT COALESCE(SUM(commission_amount_cents),0) n FROM crm_commissions WHERE tenant_id=? AND status<>'void' AND earned_at>=? AND earned_at<?", fromTs, toTs),
    ]);
    return ok({ month, newLeads, websiteEnquiries: inbound, contacted, audits, quotes, accepted, clearedPaymentsCents: cleared, commissionCents: session.user.role === "owner" ? commissions : null });
  }
  return null;
}

// ---------- Extra contact fields (stored inside the encrypted contact record) ----------
const EXTRA_TEXT: Record<string, number> = { retainerName: 120, quoteType: 60, categories: 200, foundVia: 120, facebook: 200, instagram: 200, linkedin: 200, tiktok: 200, youtube: 200 };
export const EXTRA_KEYS = [...Object.keys(EXTRA_TEXT), "rating", "reviewCount", "detailsVerified", "outreachAllowed"];
/** Returns the cleaned extra fields, or an error message. Blank text removes a field. */
export function sanitizeExtra(input: unknown): { value: Record<string, string | number | boolean> } | { error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Extra details must be an object" };
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!EXTRA_KEYS.includes(k)) return { error: `Unknown detail: ${k}` };
    if (k in EXTRA_TEXT) {
      if (typeof v !== "string" || v.length > EXTRA_TEXT[k]) return { error: `${k} must be text within ${EXTRA_TEXT[k]} characters` };
      if (v.trim()) out[k] = v.trim();
    } else if (k === "rating") {
      if (v === null || v === "") continue;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 5) return { error: "Rating must be between 0 and 5" };
      out[k] = Math.round(v * 10) / 10;
    } else if (k === "reviewCount") {
      if (v === null || v === "") continue;
      if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > 1_000_000) return { error: "Review count must be a whole number" };
      out[k] = v as number;
    } else {
      if (typeof v !== "boolean") return { error: `${k} must be true or false` };
      out[k] = v;
    }
  }
  return { value: out };
}
