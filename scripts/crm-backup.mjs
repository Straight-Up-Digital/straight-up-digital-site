// Saves a full export of the live CRM database to backups/ with an integrity manifest.
// Usage: npm run crm:backup
// The export contains encrypted personal data and password hashes. Keep it private and never commit it.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const database = "straight-up-digital-crm-eu";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
mkdirSync("backups", { recursive: true, mode: 0o700 });
const out = path.join("backups", `crm-${stamp}.sql`);
const args = ["wrangler", "d1", "export", database, "--remote", "--config", "crm-worker/wrangler.jsonc", "--env", "production", "--output", out];
const run = spawnSync("npx", args, { stdio: "inherit", shell: process.platform === "win32" });
if (run.error || run.status !== 0) {
  console.error(`Backup export failed${run.error ? `: ${run.error.message}` : "."}`);
  process.exit(run.status ?? 1);
}
if (!existsSync(out) || statSync(out).size === 0) {
  console.error("Backup export did not create a non empty SQL file. Treat this backup as failed.");
  process.exit(1);
}

const hash = createHash("sha256");
for await (const chunk of createReadStream(out)) hash.update(chunk);
const manifest = {
  createdAt: new Date().toISOString(),
  database,
  file: path.basename(out),
  sizeBytes: statSync(out).size,
  sha256: hash.digest("hex"),
};
const manifestPath = `${out}.manifest.json`;
try {
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
} catch (error) {
  console.error(`Backup SQL was created, but its integrity manifest could not be written: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
}
console.log(`Saved ${out}`);
console.log(`Integrity manifest: ${manifestPath}`);
console.log(`SHA 256: ${manifest.sha256}`);
