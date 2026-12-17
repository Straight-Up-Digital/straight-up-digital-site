import { websiteBuildHostingBundles, websiteHostingBundles } from "../src/data/bundles.ts";

export type CommissionItemType = "once_off" | "annual_hosting" | "monthly_hosting_first" | "monthly_hosting_trail" | "retainer_trail";

export type ProductCommission = {
  item: CommissionItemType;
  /** Bundles split one payment into a build part and a first-year hosting part, in cents of list price. */
  bundleBuildListCents: number;
  bundleAnnualHostingListCents: number;
};

const plain = (item: CommissionItemType): ProductCommission => ({ item, bundleBuildListCents: 0, bundleAnnualHostingListCents: 0 });

/**
 * Which commission line every sellable product pays on. This is the single rule
 * the website uses when a paid customer lands in the CRM, so a rep never has to
 * pick it by hand. Returns null for anything unknown (no commission is created).
 */
export function commissionForProduct(productId: string): ProductCommission | null {
  if (productId.startsWith("website-") && productId.endsWith("-deposit")) return plain("once_off");
  if (productId.startsWith("edit-")) return plain("once_off");
  if (productId === "addon-email-migration") return plain("once_off");
  if (productId.startsWith("hosting-") && productId.endsWith("-annual")) return plain("annual_hosting");
  // Monthly hosting pays one flat rate from the first payment, for as long as payments keep coming in.
  if (productId.startsWith("hosting-") && productId.endsWith("-monthly")) return plain("monthly_hosting_trail");
  if (productId === "addon-extra-domain-annual") return plain("annual_hosting");
  if (productId === "addon-extra-storage-monthly") return plain("monthly_hosting_trail");
  if (productId.startsWith("retainer-")) return plain("retainer_trail");
  const buildBundle = websiteBuildHostingBundles.find((bundle) => `bundle-build-${bundle.slug}-annual` === productId);
  if (buildBundle) return { item: "once_off", bundleBuildListCents: buildBundle.monthly.buildPriceZar * 100, bundleAnnualHostingListCents: buildBundle.annual.hostingAnnualZar * 100 };
  const launchBundle = websiteHostingBundles.find((bundle) => `bundle-${bundle.slug}-annual` === productId);
  if (launchBundle) return { item: "once_off", bundleBuildListCents: launchBundle.buildPriceZar * 100, bundleAnnualHostingListCents: launchBundle.annual.hostingAnnualZar * 100 };
  return null;
}
