// Copies the built demo sites from dist/ into demo-sites/public so the
// demo subdomain Worker can serve them. Run after `astro build`.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const out = resolve(root, "demo-sites/public");
const demos = ["solar", "accounting", "stay", "booking", "shop"];

if (!existsSync(resolve(dist, "demos"))) {
  console.error("dist/demos not found. Run `npm run build` first.");
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(resolve(out, "demos"), { recursive: true });

for (const name of demos) {
  cpSync(resolve(dist, "demos", name), resolve(out, "demos", name), { recursive: true });
}
for (const dir of ["_astro", "demo-photos", "demo-fonts"]) {
  cpSync(resolve(dist, dir), resolve(out, dir), { recursive: true });
}
for (const file of ["favicon.ico", "favicon.svg"]) {
  if (existsSync(resolve(dist, file))) cpSync(resolve(dist, file), resolve(out, file));
}
cpSync(resolve(root, "public/_headers"), resolve(out, "_headers"));
console.log(`Prepared ${demos.length} demo sites in demo-sites/public`);
