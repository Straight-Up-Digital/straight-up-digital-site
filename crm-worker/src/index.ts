import { financeApi } from "./finance.ts";
import { enquiryApi } from "./enquiries.ts";
import { decryptPii } from "./pii.ts";
import type { PiiCryptoEnv } from "./pii.ts";
const TENANT = "straight-up-digital";
const SESSION_SECONDS = 8 * 60 * 60;
const PASSWORD_ITERATIONS = 310_000; // Legacy PBKDF2 column value; new credentials use the explicit scheme below.
const COOKIE = "__Host-sud-crm";
const PASSWORD_SCHEME = "scrypt_v1";
const MAX_RUNTIME_PBKDF2_ITERATIONS = 100_000;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };

type Role = "owner" | "admin" | "consultant";
type User = { id: string; email: string; full_name: string; role: Role; active: number; commission_agreement_id: string };
type Env = { CRM_DB: D1Database; ASSETS: Fetcher; APP_ENV: string; CRM_OWNER_SETUP_SECRET?: string; CRM_PII_RELEASE_READY?: string } & PiiCryptoEnv;
type Session = { user: User; csrf: string; tokenHash: string };

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function withCookies(response: Response, ...cookies: string[]): Response { for (const value of cookies) response.headers.append("set-cookie", value); return response; }
function err(status: number, message: string): Response { return reply({ error: message }, status); }
function b64(bytes: Uint8Array): string { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, ""); }
function unhex(s: string): Uint8Array { const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16); return out; }
function hex(bytes: Uint8Array): string { return [...bytes].map(x => x.toString(16).padStart(2, "0")).join(""); }
async function digest(value: string): Promise<string> { return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))); }
async function derive(password: string, saltHex: string, iterations = PASSWORD_ITERATIONS): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(unhex(saltHex)).buffer as ArrayBuffer;
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256)));
}
async function deriveScrypt(password: string, saltHex: string): Promise<string> {
  if (!/^[0-9a-f]{32}$/u.test(saltHex)) throw new Error("Invalid password salt");
  const { scrypt } = await import("node:crypto");
  const derived = await new Promise<Uint8Array>((resolve, reject) => {
    scrypt(password, unhex(saltHex), 32, { N: 16_384, r: 8, p: 5, maxmem: 32 * 1024 * 1024 }, (error, key) => {
      if (error) { reject(error); return; }
      resolve(new Uint8Array(key));
    });
  });
  return hex(derived);
}
function constantTime(a: string, b: string): boolean { let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; }
async function matchesStoredPassword(password: string, row: any): Promise<boolean> {
  const fallbackSalt = "5e2f74f22d0582203a2a483fa9a27417";
  const salt = typeof row?.password_salt === "string" && /^[0-9a-f]{32}$/u.test(row.password_salt) ? row.password_salt : fallbackSalt;
  if (row?.password_scheme === PASSWORD_SCHEME && typeof row.password_hash === "string" && /^[0-9a-f]{64}$/u.test(row.password_hash)) {
    return constantTime(await deriveScrypt(password, salt), row.password_hash);
  }
  if (row?.password_scheme === "pbkdf2_sha256" && Number.isInteger(row.password_iterations)
    && row.password_iterations >= 100_000 && row.password_iterations <= MAX_RUNTIME_PBKDF2_ITERATIONS
    && typeof row.password_hash === "string" && /^[0-9a-f]{64}$/u.test(row.password_hash)) {
    return constantTime(await derive(password, salt, row.password_iterations), row.password_hash);
  }
  // Use a real-cost dummy derivation for unknown users and unsupported legacy hashes.
  await deriveScrypt(password, salt);
  return false;
}
function cookie(value: string, maxAge: number): string { return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`; }
function sameOrigin(request: Request): boolean { const origin = request.headers.get("Origin"); if (!origin) return false; try { const a = new URL(origin), b = new URL(request.url); return a.origin === b.origin && (b.protocol === "https:" || b.hostname === "localhost" || b.hostname === "127.0.0.1"); } catch { return false; } }
function validPassword(p: unknown): p is string { return typeof p === "string" && p.length >= 14 && p.length <= 256 && /[A-Za-z]/u.test(p) && /\d/u.test(p); }
function validEmail(value: unknown): value is string { return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value); }
async function setupStatus(env: Env): Promise<Response> {
  const existing = await env.CRM_DB.prepare("SELECT id FROM crm_users WHERE tenant_id=? LIMIT 1").bind(TENANT).first<{ id: string }>();
  return reply({ complete: Boolean(existing), configured: (env.CRM_OWNER_SETUP_SECRET?.length || 0) >= 32 });
}
async function completeOwnerSetup(request: Request, env: Env): Promise<Response> {
  if (!sameOrigin(request)) return err(403, "Invalid request origin");
  const expected = env.CRM_OWNER_SETUP_SECRET || "";
  const supplied = request.headers.get("X-CRM-Setup-Secret") || "";
  if (expected.length < 32 || supplied.length > 512 || !constantTime(expected, supplied)) return err(403, "Owner setup is not authorised");
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const fullName = typeof body.fullName === "string" ? body.fullName.trim().slice(0, 120) : "";
  if (!validEmail(email) || !fullName || !validPassword(body.password)) return err(400, "Enter a valid work email, name, and password of at least 14 characters including a letter and a number");
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await deriveScrypt(body.password, salt);
  const userId = crypto.randomUUID(), now = new Date().toISOString();
  let inserted: D1Result[];
  try {
    inserted = await env.CRM_DB.batch([
      env.CRM_DB.prepare(`INSERT INTO crm_users
        (tenant_id,id,email,full_name,role,password_salt,password_hash,password_iterations,password_scheme,active,must_change_password,created_at,updated_at,email_normalized,commission_agreement_id,created_by_user_id)
        SELECT ?,?,?,?,'owner',?,?,?, ?,1,0,?,?,?,'',''
        WHERE NOT EXISTS (SELECT 1 FROM crm_users WHERE tenant_id=?)`)
        .bind(TENANT, userId, email, fullName, salt, passwordHash, PASSWORD_ITERATIONS, PASSWORD_SCHEME, now, now, email, TENANT),
      env.CRM_DB.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
        SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM crm_users WHERE tenant_id=? AND id=?)`)
        .bind(TENANT, crypto.randomUUID(), userId, "owner.bootstrap", "user", userId, now, JSON.stringify({ method: "setup-secret" }), TENANT, userId),
    ]);
  } catch (e) {
    if (e instanceof Error && /UNIQUE constraint failed/iu.test(e.message)) return err(409, "Owner setup is already complete");
    throw e;
  }
  if (inserted[0]?.meta?.changes !== 1) return err(409, "Owner setup is already complete");
  if (inserted[1]?.meta?.changes !== 1) return err(500, "Owner setup could not be recorded");
  return reply({ ok: true }, 201);
}
async function inviteConsultant(request: Request, session: Session, env: Env): Promise<Response> {
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const fullName = typeof body.fullName === "string" ? body.fullName.trim().slice(0, 120) : "";
  if (!validEmail(email) || !fullName) return err(400, "Enter a valid work email and name");
  const userId = crypto.randomUUID(), now = new Date().toISOString();
  const token = b64(crypto.getRandomValues(new Uint8Array(32))), tokenHash = await digest(token);
  const expiresAt = Math.floor(Date.now() / 1000) + 48 * 60 * 60;
  const salt = hex(crypto.getRandomValues(new Uint8Array(16))), placeholderHash = hex(crypto.getRandomValues(new Uint8Array(32)));
  const statements = [
    env.CRM_DB.prepare(`INSERT INTO crm_users (tenant_id,id,email,full_name,role,password_salt,password_hash,password_iterations,password_scheme,active,must_change_password,created_at,updated_at,email_normalized,commission_agreement_id,created_by_user_id)
      VALUES(?,?,?,?,'consultant',?,?,?, 'scrypt_v1',0,1,?,?,?,'',?)`).bind(TENANT, userId, email, fullName, salt, placeholderHash, PASSWORD_ITERATIONS, now, now, email, session.user.id),
    env.CRM_DB.prepare("INSERT INTO crm_password_setup_tokens (tenant_id,token_hash,user_id,purpose,created_by_user_id,created_at,expires_at) VALUES(?,?,?,'invite',?,?,?)")
      .bind(TENANT, tokenHash, userId, session.user.id, now, expiresAt),
    env.CRM_DB.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,'user.invite.created','user',?,?,?)")
      .bind(TENANT, crypto.randomUUID(), session.user.id, userId, now, JSON.stringify({ role: "consultant" })),
  ];
  let results: D1Result[];
  try { results = await env.CRM_DB.batch(statements); }
  catch (e) {
    if (e instanceof Error && /UNIQUE constraint failed/iu.test(e.message)) return err(409, "An account already exists for this email");
    throw e;
  }
  if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) return err(409, "The invitation could not be created");
  const setupUrl = new URL("/password-setup.html", request.url);
  setupUrl.hash = `token=${encodeURIComponent(token)}`;
  return reply({ ok: true, userId, setupUrl: setupUrl.toString(), expiresAt }, 201);
}
async function resetConsultantPassword(request: Request, session: Session, env: Env): Promise<Response> {
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const userId = typeof parsed.data.userId === "string" ? parsed.data.userId : "";
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(userId)) return err(400, "A valid representative ID is required");
  const target = await env.CRM_DB.prepare("SELECT id FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant'").bind(TENANT, userId).first<{ id: string }>();
  if (!target) return err(404, "Representative not found");
  const token = b64(crypto.getRandomValues(new Uint8Array(32))), tokenHash = await digest(token);
  const now = new Date().toISOString(), expiresAt = Math.floor(Date.now() / 1000) + 48 * 60 * 60;
  const results = await env.CRM_DB.batch([
    env.CRM_DB.prepare("UPDATE crm_users SET active=0,must_change_password=1,updated_at=? WHERE tenant_id=? AND id=? AND role='consultant'").bind(now, TENANT, userId),
    env.CRM_DB.prepare("DELETE FROM crm_sessions WHERE tenant_id=? AND user_id=?").bind(TENANT, userId),
    env.CRM_DB.prepare("DELETE FROM crm_password_setup_tokens WHERE tenant_id=? AND user_id=? AND used_at=''").bind(TENANT, userId),
    env.CRM_DB.prepare(`INSERT INTO crm_password_setup_tokens (tenant_id,token_hash,user_id,purpose,created_by_user_id,created_at,expires_at)
      SELECT ?,?,?,'reset',?,?,? WHERE EXISTS (SELECT 1 FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=0)`)
      .bind(TENANT, tokenHash, userId, session.user.id, now, expiresAt, TENANT, userId),
    env.CRM_DB.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,?,'user',?,?,? WHERE EXISTS (SELECT 1 FROM crm_users WHERE tenant_id=? AND id=? AND role='consultant' AND active=0)`)
      .bind(TENANT, crypto.randomUUID(), session.user.id, "user.password_reset.created", userId, now, JSON.stringify({ method: "owner-reset-link" }), TENANT, userId),
  ]);
  if (results[0]?.meta?.changes !== 1 || results[3]?.meta?.changes !== 1 || results[4]?.meta?.changes !== 1) return err(409, "The password reset could not be issued");
  const setupUrl = new URL("/password-setup.html", request.url);
  setupUrl.hash = `token=${encodeURIComponent(token)}`;
  return reply({ ok: true, userId, setupUrl: setupUrl.toString(), expiresAt }, 201);
}
async function completeInvitedPassword(request: Request, env: Env): Promise<Response> {
  if (!sameOrigin(request)) return err(403, "Invalid request origin");
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const token = typeof body.token === "string" ? body.token : "";
  if (token.length < 32 || token.length > 128 || !validPassword(body.password)) return err(400, "Invalid setup token or password");
  const tokenHash = await digest(token), now = new Date().toISOString(), nowSeconds = Math.floor(Date.now() / 1000);
  const pending = await env.CRM_DB.prepare(`SELECT t.user_id,t.purpose,t.expires_at,t.used_at,u.active,u.role
    FROM crm_password_setup_tokens t JOIN crm_users u ON u.tenant_id=t.tenant_id AND u.id=t.user_id
    WHERE t.tenant_id=? AND t.token_hash=? AND t.purpose IN ('invite','reset')`).bind(TENANT, tokenHash).first<any>();
  if (!pending || pending.used_at || pending.expires_at <= nowSeconds || pending.active !== 0 || pending.role !== "consultant"
    || (pending.purpose !== "invite" && pending.purpose !== "reset")) return err(400, "This setup link is invalid or expired");
  const userId = pending.user_id, salt = hex(crypto.getRandomValues(new Uint8Array(16))), passwordHash = await deriveScrypt(body.password, salt);
  const acceptedAction = pending.purpose === "invite" ? "user.invite.accepted" : "user.password_reset.completed";
  const batch = await env.CRM_DB.batch([
    env.CRM_DB.prepare("UPDATE crm_password_setup_tokens SET used_at=? WHERE tenant_id=? AND token_hash=? AND purpose=? AND used_at='' AND expires_at>?").bind(now, TENANT, tokenHash, pending.purpose, nowSeconds),
    env.CRM_DB.prepare(`UPDATE crm_users SET password_salt=?,password_hash=?,password_iterations=?,password_scheme='scrypt_v1',must_change_password=0,active=1,updated_at=?
      WHERE tenant_id=? AND id=? AND role='consultant' AND active=0 AND EXISTS (SELECT 1 FROM crm_password_setup_tokens WHERE tenant_id=? AND token_hash=? AND purpose=? AND used_at=?)`)
      .bind(salt, passwordHash, PASSWORD_ITERATIONS, now, TENANT, userId, TENANT, tokenHash, pending.purpose, now),
    env.CRM_DB.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,?,'user',?,?,? WHERE EXISTS (SELECT 1 FROM crm_password_setup_tokens WHERE tenant_id=? AND token_hash=? AND user_id=? AND purpose=? AND used_at=?)`)
      .bind(TENANT, crypto.randomUUID(), userId, acceptedAction, userId, now, JSON.stringify({ method: pending.purpose }), TENANT, tokenHash, userId, pending.purpose, now),
  ]);
  if (batch[0]?.meta?.changes !== 1 || batch[1]?.meta?.changes !== 1 || batch[2]?.meta?.changes !== 1) return err(400, "This setup link is invalid or has already been used");
  return reply({ ok: true }, 200);
}
async function audit(db: D1Database, actor: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}): Promise<void> {
  await db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?)")
    .bind(TENANT, crypto.randomUUID(), actor, action, entityType, entityId, new Date().toISOString(), JSON.stringify(metadata)).run();
}
async function loadSession(request: Request, db: D1Database): Promise<Session | null> {
  const raw = request.headers.get("Cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!raw || raw.length > 160) return null;
  const tokenHash = await digest(raw);
  const row = await db.prepare(`SELECT s.token_hash,s.csrf_hash,s.user_id,u.email,u.full_name,u.role,u.active,u.commission_agreement_id
    FROM crm_sessions s JOIN crm_users u ON u.tenant_id=s.tenant_id AND u.id=s.user_id
    WHERE s.tenant_id=? AND s.token_hash=? AND s.expires_at>? AND u.active=1`).bind(TENANT, tokenHash, Math.floor(Date.now() / 1000)).first<any>();
  if (!row) return null;
  return { user: { id: row.user_id, email: row.email, full_name: row.full_name, role: row.role, active: row.active, commission_agreement_id: row.commission_agreement_id }, csrf: row.csrf_hash, tokenHash };
}
function owner(session: Session): boolean { return session.user.role === "owner"; }
function admin(session: Session): boolean { return session.user.role === "owner" || session.user.role === "admin"; }
async function csrfOkay(request: Request, session: Session): Promise<boolean> {
  if (!sameOrigin(request)) return false;
  const header = request.headers.get("X-CSRF-Token") || "";
  const cookieValue = request.headers.get("Cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith("sud-csrf="))?.slice(9) || "";
  return header.length >= 32 && constantTime(header, cookieValue) && constantTime(session.csrf, await digest(header));
}
async function login(request: Request, env: Env): Promise<Response> {
  if (!sameOrigin(request)) return err(403, "Invalid request origin");
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await digest(`sud-crm-ip-v1:${ip}`);
  const now = Math.floor(Date.now() / 1000), windowStart = Math.floor(now / 900) * 900;
  const attempts = await env.CRM_DB.prepare("SELECT attempts FROM crm_login_attempts WHERE ip_hash=? AND window_start=?").bind(ipHash, windowStart).first<{ attempts: number }>();
  if ((attempts?.attempts || 0) >= 12) return err(429, "Too many attempts. Try again in 15 minutes.");
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof body.password === "string" ? body.password.slice(0, 256) : "";
  const row = await env.CRM_DB.prepare("SELECT tenant_id,id,email,full_name,role,password_salt,password_hash,password_iterations,password_scheme,active,must_change_password,commission_agreement_id FROM crm_users WHERE tenant_id=? AND email_normalized=? LIMIT 1").bind(TENANT, email).first<any>();
  const valid = row && row.active === 1 && await matchesStoredPassword(password, row);
  if (!valid) {
    await env.CRM_DB.prepare(`INSERT INTO crm_login_attempts(ip_hash,window_start,attempts) VALUES(?,?,1)
      ON CONFLICT(ip_hash,window_start) DO UPDATE SET attempts=MIN(attempts+1,1000)`).bind(ipHash, windowStart).run();
    return err(401, "Email or password was not accepted");
  }
  await env.CRM_DB.prepare("DELETE FROM crm_login_attempts WHERE ip_hash=?").bind(ipHash).run();
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32)), rawToken = b64(tokenBytes), csrf = b64(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest(rawToken), expires = now + SESSION_SECONDS;
  await env.CRM_DB.prepare("INSERT INTO crm_sessions(token_hash,expires_at,created_at,user_id,last_seen_at,tenant_id,csrf_hash) VALUES(?,?,?,?,?,?,?)")
    .bind(tokenHash, expires, now, row.id, now, TENANT, await digest(csrf)).run();
  await audit(env.CRM_DB, row.id, "login.success", "user", row.id);
  return withCookies(reply({ user: { id: row.id, email: row.email, name: row.full_name, role: row.role, mustChangePassword: Boolean(row.must_change_password) }, csrf }),
    cookie(rawToken, SESSION_SECONDS), `sud-csrf=${csrf}; Path=/; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`);
}
async function listContacts(session: Session, db: D1Database): Promise<Response> {
  const base = `SELECT id,business_name,first_name,surname,email,phone,location,town,website_url,sector,lead_status,pipeline_stage,source,assigned_user_id,lead_source_tier,audit_score,audit_date,next_follow_up_date,quote_amount_cents,monthly_fee_cents,hosting_enabled,created_at,updated_at FROM crm_contacts WHERE tenant_id=?`;
  const rows = session.user.role === "consultant"
    ? await db.prepare(`${base} AND assigned_user_id=? ORDER BY updated_at DESC LIMIT 500`).bind(TENANT, session.user.id).all()
    : await db.prepare(`${base} ORDER BY updated_at DESC LIMIT 1000`).bind(TENANT).all();
  return reply({ contacts: rows.results || [] });
}
function validEnquiryPayload(value: unknown): value is { businessName: string; contactName: string; email: string; phone: string; message: string; serviceInterest: string; websiteUrl: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return ["businessName", "contactName", "email", "phone", "message", "serviceInterest", "websiteUrl"].every((key) => typeof item[key] === "string");
}
async function listEnquiries(session: Session, env: Env): Promise<Response> {
  const db = env.CRM_DB;
  const sql = `SELECT e.id,e.external_id,e.form_type,e.source,e.received_at,e.consent_given,e.status,e.assigned_user_id,e.linked_contact_id,COALESCE(c.lead_source_tier,'unknown') lead_source_tier,v.ciphertext FROM crm_website_enquiries e JOIN crm_pii_vault v ON v.tenant_id=e.tenant_id AND v.entity_type='website_enquiry' AND v.entity_id=e.id LEFT JOIN crm_contacts c ON c.tenant_id=e.tenant_id AND c.id=e.linked_contact_id WHERE e.tenant_id=?`;
  const rows = session.user.role === "consultant"
    ? await db.prepare(`${sql} AND e.assigned_user_id=? ORDER BY e.received_at DESC LIMIT 500`).bind(TENANT, session.user.id).all()
    : await db.prepare(`${sql} ORDER BY e.received_at DESC LIMIT 1000`).bind(TENANT).all();
  const enquiries = [];
  for (const row of rows.results || []) {
    if (typeof row.id !== "string" || typeof row.ciphertext !== "string") throw new Error("Enquiry PII vault record is missing");
    const plaintext = await decryptPii(env, { tenantId: TENANT, entityType: "website_enquiry", entityId: row.id }, row.ciphertext);
    let pii: unknown;
    try { pii = JSON.parse(plaintext); } catch { throw new Error("Enquiry PII payload is invalid"); }
    if (!validEnquiryPayload(pii)) throw new Error("Enquiry PII payload is incomplete");
    enquiries.push({
      id: row.id, external_id: row.external_id, business_name: pii.businessName, contact_name: pii.contactName,
      email: pii.email, phone: pii.phone, message: pii.message, service_interest: pii.serviceInterest, website_url: pii.websiteUrl,
      form_type: row.form_type, source: row.source, received_at: row.received_at, consent_given: row.consent_given,
      status: row.status, assigned_user_id: row.assigned_user_id, linked_contact_id: row.linked_contact_id,
      lead_source_tier: row.lead_source_tier,
    });
  }
  return reply({ enquiries });
}
async function commissionRows(session: Session, db: D1Database): Promise<Response> {
  const fields = `c.id,c.contact_id,c.source_type,c.source_id,c.item_type,c.source_tier,c.rate_bps,c.source_multiplier_bps,c.net_collected_cents,c.vat_excluded_cents,c.pass_through_excluded_cents,c.audit_bonus_cents,c.commission_amount_cents,c.currency,c.status,c.agreement_reference,c.agreement_version,c.payment_reference,c.payout_due_on,c.clawback_until,c.earned_at,c.paid_at,c.notes`;
  const verifiedAgreement = `EXISTS (SELECT 1 FROM crm_commission_agreements a WHERE a.tenant_id=c.tenant_id AND a.id=c.agreement_id AND a.user_id=c.user_id AND a.agreement_version=c.agreement_version AND a.verified_at<>'' AND a.verified_by_user_id<>'' AND a.effective_from<=substr(c.earned_at,1,10) AND (a.effective_to='' OR a.effective_to>=substr(c.earned_at,1,10)))`;
  const rows = session.user.role === "consultant"
    ? await db.prepare(`SELECT ${fields} FROM crm_commissions c WHERE c.tenant_id=? AND c.user_id=? AND ${verifiedAgreement} ORDER BY c.earned_at DESC LIMIT 500`).bind(TENANT, session.user.id).all()
    : await db.prepare(`SELECT ${fields} FROM crm_commissions c WHERE c.tenant_id=? ORDER BY c.earned_at DESC LIMIT 1000`).bind(TENANT).all();
  return reply({ commissions: rows.results || [] });
}
async function readJsonObject(request: Request): Promise<{ data: Record<string, unknown> } | { response: Response }> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return { response: err(415, "JSON request required") };
  if (Number(request.headers.get("content-length") || 0) > 8192) return { response: err(413, "Request is too large") };
  const raw = await request.text();
  if (raw.length > 8192) return { response: err(413, "Request is too large") };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { response: err(400, "Invalid request") }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { response: err(400, "A JSON object is required") };
  return { data: value as Record<string, unknown> };
}
async function contactIsVisible(session: Session, db: D1Database, contactId: string): Promise<boolean> {
  const row = session.user.role === "consultant"
    ? await db.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=? AND assigned_user_id=?").bind(TENANT, contactId, session.user.id).first<{ id: string }>()
    : await db.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, contactId).first<{ id: string }>();
  return Boolean(row);
}
function validIsoDateOrEmpty(value: unknown): value is string {
  if (value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
async function updateContact(request: Request, session: Session, db: D1Database, contactId: string): Promise<Response> {
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const columns: Record<string, string> = { pipeline_stage: "pipeline_stage", lead_status: "lead_status", next_follow_up_date: "next_follow_up_date", notes: "notes" };
  const keys = Object.keys(body);
  if (!keys.length || keys.some(key => !(key in columns))) return err(400, "Only pipeline stage, lead status, follow-up date, and notes may be updated");
  const values: Array<string> = [];
  const sets: string[] = [];
  for (const key of keys) {
    const value = body[key];
    if (key === "pipeline_stage") {
      if (typeof value !== "string" || !["new", "contacted", "quoted", "accepted", "live", "lost"].includes(value)) return err(400, "Invalid pipeline stage");
    } else if (key === "lead_status") {
      if (typeof value !== "string" || !["new", "contacted", "qualified", "proposal_sent", "active_client", "not_interested", "do_not_contact"].includes(value)) return err(400, "Invalid lead status");
    } else if (key === "next_follow_up_date") {
      if (!validIsoDateOrEmpty(value)) return err(400, "Follow-up date must be a valid YYYY-MM-DD date or blank");
    } else if (key === "notes" && (typeof value !== "string" || value.length > 5000)) return err(400, "Notes must be text of at most 5,000 characters");
    sets.push(`${columns[key]}=?`);
    values.push(value as string);
  }
  if (!await contactIsVisible(session, db, contactId)) return err(404, "Contact not found");
  const now = new Date().toISOString();
  const updateSql = `UPDATE crm_contacts SET ${sets.join(",")},updated_at=? WHERE tenant_id=? AND id=?${session.user.role === "consultant" ? " AND assigned_user_id=?" : ""}`;
  const updateValues = [...values, now, TENANT, contactId, ...(session.user.role === "consultant" ? [session.user.id] : [])];
  const auditId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(updateSql).bind(...updateValues),
    db.prepare(`INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json)
      SELECT ?,?,?,'contact.updated','contact',?,?,? WHERE EXISTS (SELECT 1 FROM crm_contacts WHERE tenant_id=? AND id=? AND updated_at=?)`)
      .bind(TENANT, auditId, session.user.id, contactId, now, JSON.stringify({ fields: keys }), TENANT, contactId, now),
  ]);
  if (results[0]?.meta?.changes !== 1) return err(404, "Contact not found");
  if (results[1]?.meta?.changes !== 1) return err(500, "The change could not be audited");
  return reply({ ok: true });
}
async function createActivity(request: Request, session: Session, db: D1Database, contactId: string): Promise<Response> {
  const parsed = await readJsonObject(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const eventType = body.eventType, channel = body.channel, direction = body.direction || "outbound", summary = body.summary, outcome = body.outcome || "";
  if (Object.keys(body).some(key => !["eventType", "channel", "direction", "summary", "outcome"].includes(key))) return err(400, "Unexpected activity fields");
  if (typeof eventType !== "string" || !["call", "message", "email", "meeting", "note"].includes(eventType)) return err(400, "Invalid activity type");
  if (typeof channel !== "string" || !["phone", "whatsapp", "email", "in_person", "other"].includes(channel)) return err(400, "Invalid activity channel");
  if (typeof direction !== "string" || !["inbound", "outbound", "internal"].includes(direction)) return err(400, "Invalid activity direction");
  if (typeof summary !== "string" || !summary.trim() || summary.length > 2000 || typeof outcome !== "string" || outcome.length > 1000) return err(400, "Add a short summary and an outcome of at most 1,000 characters");
  if (!await contactIsVisible(session, db, contactId)) return err(404, "Contact not found");
  const id = crypto.randomUUID(), now = new Date().toISOString();
  const results = await db.batch([
    db.prepare("INSERT INTO crm_activities (tenant_id,id,contact_id,event_type,channel,direction,summary,outcome,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(TENANT, id, contactId, eventType, channel, direction, summary.trim(), outcome, now),
    db.prepare("INSERT INTO crm_audit_events (tenant_id,id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json) VALUES(?,?,?,'activity.created','activity',?,?,?)")
      .bind(TENANT, crypto.randomUUID(), session.user.id, id, now, JSON.stringify({ contact_id: contactId, event_type: eventType })),
  ]);
  if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) return err(500, "The activity could not be saved");
  return reply({ ok: true, activityId: id }, 201);
}
async function route(request: Request, env: Env): Promise<Response> {
  const u = new URL(request.url), path = u.pathname, method = request.method;
  if (path === "/api/health" && method === "GET") return reply({ ok: true, env: env.APP_ENV || "unknown" });
  if (path === "/api/setup/status" && method === "GET") return setupStatus(env);
  if (env.APP_ENV === "production" && env.CRM_PII_RELEASE_READY !== "true") {
    return err(503, "CRM personal-data workflows are temporarily disabled pending verified data-protection controls");
  }
  if (path === "/api/setup/complete" && method === "POST") return completeOwnerSetup(request, env);
  if (path === "/api/setup/password" && method === "POST") return completeInvitedPassword(request, env);
  if (path === "/api/login" && method === "POST") return login(request, env);
  if (path === "/api/logout" && method === "POST") {
    const s = await loadSession(request, env.CRM_DB);
    if (!s) return withCookies(reply({ ok: true }), cookie("", 0), "sud-csrf=; Path=/; Secure; SameSite=Strict; Max-Age=0");
    if (!await csrfOkay(request, s)) return err(403, "Invalid request origin or CSRF token");
    await audit(env.CRM_DB, s.user.id, "logout", "user", s.user.id);
    await env.CRM_DB.prepare("DELETE FROM crm_sessions WHERE token_hash=? AND tenant_id=?").bind(s.tokenHash, TENANT).run();
    return withCookies(reply({ ok: true }), cookie("", 0), "sud-csrf=; Path=/; Secure; SameSite=Strict; Max-Age=0");
  }
  const session = await loadSession(request, env.CRM_DB);
  if (!session) return err(401, "Sign in required");
  if (method !== "GET" && !await csrfOkay(request, session)) return err(403, "Invalid request origin or CSRF token");
  const enquiryResponse = await enquiryApi(request, path, method, session, env.CRM_DB);
  if (enquiryResponse) return enquiryResponse;
  const financeResponse = await financeApi(request, path, method, session, env.CRM_DB);
  if (financeResponse) return financeResponse;
  if (path === "/api/admin/users/reset" && method === "POST") {
    if (!owner(session)) return err(403, "Owner access required");
    return resetConsultantPassword(request, session, env);
  }
  if (path === "/api/admin/users/invite" && method === "POST") {
    if (!owner(session)) return err(403, "Owner access required");
    return inviteConsultant(request, session, env);
  }
  if (path === "/api/me" && method === "GET") return reply({ user: { id: session.user.id, email: session.user.email, name: session.user.full_name, role: session.user.role } });
  const activityMatch = path.match(/^\/api\/contacts\/([A-Za-z0-9_-]{1,128})\/activities$/u);
  if (activityMatch && method === "POST") return createActivity(request, session, env.CRM_DB, activityMatch[1]);
  const contactMatch = path.match(/^\/api\/contacts\/([A-Za-z0-9_-]{1,128})$/u);
  if (contactMatch && method === "PATCH") return updateContact(request, session, env.CRM_DB, contactMatch[1]);
  if (path === "/api/contacts" && method === "GET") return listContacts(session, env.CRM_DB);
  if (path === "/api/enquiries" && method === "GET") return listEnquiries(session, env);
  if (path === "/api/commissions" && method === "GET") return commissionRows(session, env.CRM_DB);
  if (path === "/api/activities" && method === "GET") {
    const contactId = u.searchParams.get("contactId") || "";
    if (!contactId || contactId.length > 128) return err(400, "Contact ID required");
    const allowed = session.user.role === "consultant"
      ? await env.CRM_DB.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=? AND assigned_user_id=?").bind(TENANT, contactId, session.user.id).first()
      : await env.CRM_DB.prepare("SELECT id FROM crm_contacts WHERE tenant_id=? AND id=?").bind(TENANT, contactId).first();
    if (!allowed) return err(404, "Contact not found");
    const rows = await env.CRM_DB.prepare("SELECT id,event_type,channel,direction,summary,outcome,created_at FROM crm_activities WHERE tenant_id=? AND contact_id=? ORDER BY created_at DESC LIMIT 300").bind(TENANT, contactId).all();
    return reply({ activities: rows.results || [] });
  }
  if (path === "/api/users" && method === "GET") {
    if (!admin(session)) return err(403, "Administrator access required");
    const rows = await env.CRM_DB.prepare("SELECT id,email,full_name,role,active,commission_agreement_id FROM crm_users WHERE tenant_id=? ORDER BY full_name").bind(TENANT).all();
    return reply({ users: rows.results || [] });
  }
  if (path === "/api/dashboard" && method === "GET") {
    const [contacts, open, owed, activities] = await Promise.all([
      session.user.role === "consultant" ? env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND assigned_user_id=?").bind(TENANT, session.user.id).first<any>() : env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=?").bind(TENANT).first<any>(),
      session.user.role === "consultant" ? env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND assigned_user_id=? AND pipeline_stage IN ('new','contacted','quoted')").bind(TENANT, session.user.id).first<any>() : env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_contacts WHERE tenant_id=? AND pipeline_stage IN ('new','contacted','quoted')").bind(TENANT).first<any>(),
      session.user.role === "consultant" ? env.CRM_DB.prepare(`SELECT COALESCE(SUM(c.commission_amount_cents),0) n FROM crm_commissions c WHERE c.tenant_id=? AND c.user_id=? AND c.status='owed' AND EXISTS (SELECT 1 FROM crm_commission_agreements a WHERE a.tenant_id=c.tenant_id AND a.id=c.agreement_id AND a.user_id=c.user_id AND a.agreement_version=c.agreement_version AND a.verified_at<>'' AND a.verified_by_user_id<>'' AND a.effective_from<=substr(c.earned_at,1,10) AND (a.effective_to='' OR a.effective_to>=substr(c.earned_at,1,10)))`).bind(TENANT, session.user.id).first<any>() : Promise.resolve({ n: null }),
      session.user.role === "consultant" ? env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_activities a JOIN crm_contacts c ON c.tenant_id=a.tenant_id AND c.id=a.contact_id WHERE a.tenant_id=? AND c.assigned_user_id=?").bind(TENANT, session.user.id).first<any>() : env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_activities WHERE tenant_id=?").bind(TENANT).first<any>()
    ]);
    return reply({ contactCount: contacts?.n || 0, openLeadCount: open?.n || 0, owedCommissionCents: owed?.n ?? null, activityCount: activities?.n || 0 });
  }
  if (path === "/api/admin/audit" && method === "GET") {
    if (!admin(session)) return err(403, "Administrator access required");
    const rows = await env.CRM_DB.prepare("SELECT id,actor_user_id,action,entity_type,entity_id,created_at,metadata_json FROM crm_audit_events WHERE tenant_id=? ORDER BY created_at DESC LIMIT 500").bind(TENANT).all();
    return reply({ events: rows.results || [] });
  }
  if (method === "POST" && path.startsWith("/api/admin/")) {
    if (!owner(session)) return err(403, "Owner access required");
    // Mutating owner routes are added only after their business rules and data migrations are verified.
    return err(501, "This owner operation is not enabled yet");
  }
  return err(404, "Not found");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      if (new URL(request.url).pathname.startsWith("/api/")) return await route(request, env);
      if (request.method === "GET" && env.ASSETS) {
        const response = await env.ASSETS.fetch(request);
        const headers = new Headers(response.headers);
        headers.set("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
        headers.set("x-frame-options", "DENY");
        headers.set("referrer-policy", "strict-origin-when-cross-origin");
        headers.set("x-content-type-options", "nosniff");
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }
      return err(404, "Not found");
    } catch (e) {
      console.error("CRM request failed", e instanceof Error ? e.name : "UnknownError");
      return err(500, "CRM request could not be completed");
    }
  }
};
