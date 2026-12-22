// Saves a full export of the live CRM database to backups/ with the date in the name.
// Usage: npm run crm:backup
// The file holds encrypted personal data and password hashes, so keep it private and never commit it.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
mkdirSync("backups", { recursive: true });
const out = path.join("backups", `crm-${stamp}.sql`);
const args = ["wrangler", "d1", "export", "straight-up-digital-crm-eu", "--remote", "--config", "crm-worker/wrangler.jsonc", "--env", "production", "--output", out];
const run = spawnSync("npx", args, { stdio: "inherit", shell: process.platform === "win32" });
if (run.status !== 0) { console.error("Backup failed. Nothing was saved."); process.exit(run.status ?? 1); }
console.log(`Saved ${out}`);
