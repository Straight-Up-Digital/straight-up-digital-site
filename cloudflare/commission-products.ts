import { websiteBuildHostingBundles, websiteHostingBundles } from "../src/data/bundles.ts";
import { hostingAddOns, hostingPlans, monthlyRetainers, onceOffEdits, websiteBuildPackages } from "../src/data/pricing.ts";

export type CommissionProduct = { id: string; label: string; group: string; priceCents: number };

/** Every sellable product the CRM can set a commission choice on (percent, rand amount or none). Ids match the checkout catalogue. */
export function commissionProducts(): CommissionProduct[] {
  const list: CommissionProduct[] = [];
  for (const p of websiteBuildPackages) list.push({ id: `website-${p.slug}-deposit`, label: `${p.title} (50% start deposit)`, group: "Websites", priceCents: p.priceZar * 50 });
  for (const b of websiteHostingBundles) list.push({ id: `bundle-${b.slug}-annual`, label: `${b.name} annual bundle`, group: "Bundles", priceCents: b.annual.priceZar * 100 });
  for (const b of websiteBuildHostingBundles) list.push({ id: `bundle-build-${b.slug}-annual`, label: `${b.name} annual bundle`, group: "Bundles", priceCents: b.annual.priceZar * 100 });
  for (const h of hostingPlans) {
    list.push({ id: `hosting-${h.slug}-monthly`, label: `${h.name} monthly hosting`, group: "Hosting", priceCents: h.priceMonthlyZar * 100 });
    list.push({ id: `hosting-${h.slug}-annual`, label: `${h.name} annual hosting`, group: "Hosting", priceCents: h.priceAnnualZar * 100 });
  }
  for (const r of monthlyRetainers) list.push({ id: `retainer-${r.name.toLowerCase().replaceAll(" ", "-")}-monthly`, label: `${r.name} monthly support`, group: "Support", priceCents: r.priceZarPerMonth * 100 });
  for (const e of onceOffEdits) list.push({ id: `edit-${e.slug}`, label: e.title, group: "Edits", priceCents: e.priceZar * 100 });
  list.push({ id: "addon-email-migration", label: "Email migration", group: "Add-ons", priceCents: 45000 });
  list.push({ id: "addon-extra-storage-monthly", label: "Extra 10 GB storage", group: "Add-ons", priceCents: 6000 });
  list.push({ id: "addon-extra-domain-annual", label: "Additional domain extension", group: "Add-ons", priceCents: 14900 });
  const seen = new Set<string>();
  return list.filter((p) => !seen.has(p.id) && seen.add(p.id));
}
