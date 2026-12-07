import { serviceOptions, services } from "../src/data/services.ts";
import {
  hostingPlans,
  monthlyRetainers,
  onceOffEdits,
  websiteBuildPackages,
} from "../src/data/pricing.ts";
import {
  websiteBuildHostingBundles,
  websiteHostingBundles,
} from "../src/data/bundles.ts";

const formatZar = (amount: number): string => `R${amount.toLocaleString("en-US")}`;
const buildMilestoneText = (amount: number): string =>
  `50% to start (${formatZar(amount / 2)}) and 50% at launch after preview (${formatZar(amount / 2)})`;

const hostingLabel = (plan: (typeof hostingPlans)[number]): string =>
  `${plan.name} hosting: ${formatZar(plan.priceMonthlyZar)}/month or ${formatZar(plan.priceAnnualZar)}/year recurring annually`;
const retainerLabel = (plan: (typeof monthlyRetainers)[number]): string =>
  `Level ${plan.level}: ${plan.name}, ${formatZar(plan.priceZarPerMonth)}/month, including ${plan.includedHosting}`;
const editLabel = (edit: (typeof onceOffEdits)[number]): string =>
  `${edit.title}, ${formatZar(edit.priceZar)} once-off`;
const websiteBuildLabel = (websitePackage: (typeof websiteBuildPackages)[number]): string =>
  `${websitePackage.title}, ${formatZar(websitePackage.priceZar)} once-off; ${buildMilestoneText(websitePackage.priceZar)}`;
const hostingBundleLabel = (bundle: (typeof websiteHostingBundles)[number]): string =>
  `${bundle.name}, ${formatZar(bundle.annual.priceZar)} once-off, paid in full; includes the ${formatZar(bundle.buildPriceZar)} build and first hosting year; ${formatZar(bundle.annual.hostingAnnualZar)}/year recurring after year one; 5% discount`;
const websiteBuildBundleLabel = (bundle: (typeof websiteBuildHostingBundles)[number]): string =>
  `${bundle.name}, ${formatZar(bundle.annual.priceZar)} once-off, paid in full; includes the ${formatZar(bundle.websitePackage.priceZar)} build and first hosting year; ${formatZar(bundle.annual.hostingAnnualZar)}/year recurring after year one; 5% discount`;

const hostingOptionLabels = hostingPlans.map(hostingLabel);
const retainerOptionLabels = monthlyRetainers.map(retainerLabel);
const editOptionLabels = onceOffEdits.map(editLabel);
const websiteBuildOptionLabels = websiteBuildPackages.map(websiteBuildLabel);
const hostingBundleOptionLabels = websiteHostingBundles.map(hostingBundleLabel);
const websiteBuildBundleOptionLabels = websiteBuildHostingBundles.map(websiteBuildBundleLabel);

const genericWebsiteBuildRequest =
  "Website build enquiry: choose a listed package or describe your requirements; we will confirm scope and price in writing";

/**
 * Canonical exact values accepted by the website enquiry service dropdown.
 * Keep this list shared by the Astro form and server validation.
 */
export const enquiryServiceOptions: readonly string[] = [
  ...serviceOptions,
  "Free six-category digital presence audit",
  "Audit Fix Package: R40 per verified missing point",
  ...websiteBuildOptionLabels,
  ...hostingBundleOptionLabels,
  ...websiteBuildBundleOptionLabels,
  ...hostingOptionLabels,
  ...retainerOptionLabels,
  ...editOptionLabels,
  "Email migration: R450 once-off",
  "Extra 10 GB storage: R60/month",
  "Additional domain registration or renewal request",
  genericWebsiteBuildRequest,
  "Not sure yet",
  "Something else",
];

export const enquiryServiceOptionSet: ReadonlySet<string> = new Set(enquiryServiceOptions);

/**
 * Values used to preselect the dropdown from plan links. Every value is also
 * present in enquiryServiceOptions so a valid page CTA always passes validation.
 */
export const enquiryPlanRequests: Record<string, string> = {
  ...Object.fromEntries(hostingPlans.map((plan, index) => [plan.slug, hostingOptionLabels[index]])),
  ...Object.fromEntries(monthlyRetainers.map((plan, index) => [`retainer-level-${plan.level}`, retainerOptionLabels[index]])),
  ...Object.fromEntries(services.map((service) => [service.slug, service.title])),
  ...Object.fromEntries(onceOffEdits.map((edit, index) => [edit.slug, editOptionLabels[index]])),
  ...Object.fromEntries(websiteHostingBundles.map((bundle, index) => [`bundle-${bundle.slug}`, hostingBundleOptionLabels[index]])),
  ...Object.fromEntries(websiteBuildPackages.map((websitePackage, index) => [`website-${websitePackage.slug}`, websiteBuildOptionLabels[index]])),
  ...Object.fromEntries(websiteBuildHostingBundles.map((bundle, index) => [`bundle-build-${bundle.slug}`, websiteBuildBundleOptionLabels[index]])),
  "website-build": genericWebsiteBuildRequest,
  "website-one-page-starter": websiteBuildOptionLabels.find((label) => label.startsWith("One-Page Starter,")) ?? genericWebsiteBuildRequest,
  "audit-fix": "Audit Fix Package: R40 per verified missing point",
  "email-migration": "Email migration: R450 once-off",
  "extra-storage": "Extra 10 GB storage: R60/month",
  domain: "Additional domain registration or renewal request",
};
