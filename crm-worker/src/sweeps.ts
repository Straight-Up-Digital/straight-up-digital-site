// Google Maps sweeps through SerpApi. One search = one credit. A daily cap and a 30 day cache protect the credits.
// Found businesses are held encrypted in the vault until the owner adds them as leads (through the normal add-a-lead path).
import { decryptVaultPayload, encryptVaultPayload, vaultContext, vaultUpsertStatement } from "./vault.ts";
import type { PiiCryptoEnv } from "./pii.ts";

type SweepSession = { user: { id: string; role: string } };
type SweepEnv = PiiCryptoEnv & { CRM_DB: D1Database; SERPAPI_KEY?: string; SWEEP_DAILY_CAP?: string };
const TENANT = "straight-up-digital";
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers });
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const CACHE_DAYS = 30;

export interface Candidate { placeId: string; name: string; phone: string; website: string; address: string; rating: number | null; reviews: number | null; category: string }

export function dailyCap(env: { SWEEP_DAILY_CAP?: string }): number {
  const n = Number(env.SWEEP_DAILY_CAP);
  return Number.isInteger(n) && n >= 0 && n <= 500 ? n : 25;
}

export function parseSerpResults(data: unknown): Candidate[] {
  const list = (data as { local_results?: unknown })?.local_results;
  if (!Array.isArray(list)) return [];
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const raw of list.slice(0, 60)) {
    const r = raw as Record<string, unknown>;
    const name = str(r.title, 120), placeId = str(r.place_id, 200);
    if (name.length < 2 || !placeId || seen.has(placeId)) continue;
    seen.add(placeId);
    out.push({ placeId, name, phone: str(r.phone, 40), website: str(r.website, 300), address: str(r.address, 200), rating: num(r.rating), reviews: num(r.reviews), category: str(r.type, 80) });
  }
  return out;
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/gu, " ").slice(0, max) : "");

export async function sweepsApi(request: Request, path: string, method: string, session: SweepSession, env: SweepEnv, fetcher: typeof fetch = fetch): Promise<Response | null> {
  if (path !== "/api/admin/sweeps" && path !== "/api/admin/sweeps/status") return null;
  if (session.user.role !== "owner" && session.user.role !== "admin") return fail(403, "Owner or admin access required");
  const db = env.CRM_DB, cap = dailyCap(env);
  const today = new Date().toISOString().slice(0, 10);
  const used = async () => (await db.prepare("SELECT COUNT(*) n FROM crm_sweep_jobs WHERE tenant_id=? AND created_at>=? AND status<>'failed' AND payload_json NOT LIKE '%\"cached\":true%'").bind(TENANT, `${today}T00:00:00.000Z`).first<{ n: number }>())?.n || 0;
  if (path === "/api/admin/sweeps/status" && method === "GET") {
    const recent = await db.prepare("SELECT job_id,town,trade,status,created_at FROM crm_sweep_jobs WHERE tenant_id=? ORDER BY created_at DESC LIMIT 15").bind(TENANT).all();
    return ok({ configured: Boolean(env.SERPAPI_KEY), cap, usedToday: await used(), recent: recent.results || [] });
  }
  if (method !== "POST") return fail(405, "Method not allowed");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "JSON request required");
  let body: Record<string, unknown>;
  try { body = JSON.parse(await request.text()); } catch { return fail(400, "Invalid request"); }
  const town = clean(body?.town, 80), niche = clean(body?.niche, 80), refresh = body?.refresh === true;
  if (town.length < 2 || niche.length < 2 || !/^[\p{L}\p{N} .,'&-]+$/u.test(town + niche)) return fail(400, "Enter a town and a business type, for example Port Alfred and plumber.");
  const key = `${niche.toLowerCase()}|${town.toLowerCase()}`;
  const since = new Date(Date.now() - CACHE_DAYS * 86_400_000).toISOString();
  if (!refresh) {
    const hit = await db.prepare(`SELECT s.id,s.created_at,v.ciphertext FROM crm_sweep_jobs s JOIN crm_pii_vault v ON v.tenant_id=s.tenant_id AND v.entity_type='legacy_record' AND v.entity_id=s.id
      WHERE s.tenant_id=? AND lower(s.trade)||'|'||lower(s.town)=? AND s.status='completed' AND s.created_at>=? ORDER BY s.created_at DESC LIMIT 1`).bind(TENANT, key, since).first<{ id: string; created_at: string; ciphertext: string }>();
    if (hit) {
      const saved = await decryptVaultPayload<{ candidates: Candidate[] }>(env, vaultContext(TENANT, "legacy_record", hit.id), hit.ciphertext);
      return ok({ ok: true, cached: true, searchedAt: hit.created_at, creditsUsed: 0, usedToday: await used(), cap, candidates: saved.candidates || [] });
    }
  }
  if (!env.SERPAPI_KEY) return fail(503, "Sweeps are not switched on yet. The SerpApi key has not been added to the CRM.");
  if (cap === 0 || await used() >= cap) return fail(429, `Daily sweep limit of ${cap} reached. Cached searches still work.`);
  const id = crypto.randomUUID(), now = new Date().toISOString();
  await db.prepare("INSERT INTO crm_sweep_jobs (tenant_id,id,job_id,town,trade,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,'processing','{}',?,?)").bind(TENANT, id, id, town, niche, now, now).run();
  let candidates: Candidate[] = [];
  try {
    const url = new URL("https://serpapi.com/search.json");
    url.search = new URLSearchParams({ engine: "google_maps", q: `${niche} in ${town}`, type: "search", hl: "en", gl: "za", api_key: env.SERPAPI_KEY }).toString();
    const res = await fetcher(url.toString(), { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`SerpApi returned ${res.status}`);
    candidates = parseSerpResults(await res.json());
  } catch (e) {
    await db.prepare("UPDATE crm_sweep_jobs SET status='failed',error_log=?,updated_at=? WHERE tenant_id=? AND id=?").bind(String(e instanceof Error ? e.message : "failed").slice(0, 200), new Date().toISOString(), TENANT, id).run();
    return fail(502, "The search could not be completed. Try again shortly.");
  }
  const done = new Date().toISOString();
  const context = vaultContext(TENANT, "legacy_record", id);
  const encrypted = await encryptVaultPayload(env, context, { candidates });
  await db.batch([
    db.prepare("UPDATE crm_sweep_jobs SET status='completed',payload_json=?,updated_at=? WHERE tenant_id=? AND id=?").bind(JSON.stringify({ count: candidates.length }), done, TENANT, id),
    vaultUpsertStatement(db, context, encrypted, done, { sql: "EXISTS (SELECT 1 FROM crm_sweep_jobs WHERE tenant_id=? AND id=?)", bindings: [TENANT, id] }),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,'sweep.run','sweep',?,?,?)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, id, done, JSON.stringify({ count: candidates.length })),
  ]);
  return ok({ ok: true, cached: false, searchedAt: done, creditsUsed: 1, usedToday: await used(), cap, candidates }, 201);
}
