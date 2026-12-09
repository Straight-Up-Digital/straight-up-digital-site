import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const file = (relativePath) => readFileSync(new URL(relativePath, root), "utf8");
const exists = (relativePath) => existsSync(new URL(relativePath, root));

test("live catalogue routes and source data are present", () => {
  for (const route of [
    "src/pages/bundles.astro",
    "src/pages/policies.astro",
    "src/pages/services/[slug].astro",
    "src/data/bundles.ts",
  ]) {
    assert.equal(exists(route), true, `${route} should exist`);
  }

  const services = file("src/data/services.ts");
  for (const slug of [
    "digital-presence-audits",
    "website-design-and-development",
    "managed-hosting-and-domains",
    "website-improvements-and-on-page-seo",
    "google-business-profile-support",
    "content-and-social-media-support",
    "online-reputation-and-review-checks",
  ]) {
    assert.match(services, new RegExp(slug));
  }
});

test("website packages and bundle calculation match the inspected live catalogue", () => {
  const pricing = file("src/data/pricing.ts");
  const bundles = file("src/data/bundles.ts");
  for (const [title, price] of [
    ["One-Page Starter", 1500],
    ["Five-Page Business", 3500],
    ["Restaurant & Café", 3950],
    ["Guest House & Stay", 4500],
    ["Bookings & Appointments", 5500],
    ["Small Online Shop", 7500],
  ]) {
    assert.match(pricing, new RegExp(`title: "${title.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}"`));
    assert.match(pricing, price === 1500 ? /buildOnceOffZar: 1500/ : new RegExp(`priceZar: ${price}(?:,|\\s)`));
  }
  assert.match(bundles, /bundleDiscountPercent = 5/);
  assert.match(bundles, /listedTotalZar = websiteOffer\.buildOnceOffZar \+ hostingPlan\.priceAnnualZar/);
  assert.match(bundles, /listedTotalZar = websitePackage\.priceZar \+ hostingPlan\.priceAnnualZar/);
  assert.match(bundles, /priceZar = discountedPrice\(listedTotalZar\)/);
});

test("catalogue keeps enquiry-only payment boundaries", () => {
  const pricing = file("src/data/pricing.ts");
  const enquiry = file("shared/enquiry-service-options.mts");
  assert.match(pricing, /Approved fixed-price products can be paid securely online/);
  assert.match(enquiry, /"website-one-page-starter"/);
  assert.match(enquiry, /\[`website-\$\{websitePackage\.slug\}`/);
  assert.match(enquiry, /\[`bundle-\$\{bundle\.slug\}`/);
  assert.match(enquiry, /\[`bundle-build-\$\{bundle\.slug\}`/);
});

test("live Paystack add-on plan codes are configured", () => {
  const paystack = file("cloudflare/paystack.ts");
  const pricing = file("src/data/pricing.ts");
  const page = file("src/pages/pricing.astro");
  assert.match(paystack, /addon-email-migration/);
  assert.match(paystack, /"addon-extra-storage-monthly":\s*"PLN_b7d1pqkggn0sp90"/);
  assert.match(paystack, /"addon-extra-domain-annual":\s*"PLN_gl5zas18zw4dl5o"/);
  assert.match(pricing, /productId: "addon-email-migration"/);
  assert.match(pricing, /productId: "addon-extra-storage-monthly"/);
  assert.match(pricing, /productId: "addon-extra-domain-annual"/);
  assert.match(page, /<PaystackCheckout productId=\{item\.productId\}/);
});

test("every add-on button on the pricing page matches the live catalogue", async () => {
  const { hostingAddOns } = await import("../src/data/pricing.ts");
  const { LIVE_CATALOGUE } = await import("../cloudflare/paystack.ts");
  for (const addOn of hostingAddOns) {
    const live = LIVE_CATALOGUE[addOn.productId];
    assert.equal(Boolean(live), addOn.checkoutReady, `${addOn.productId}: checkoutReady must match the catalogue`);
    if (live) {
      assert.equal(live.amountSubunit, addOn.amountZar * 100);
      if (addOn.recurring) assert.match(live.planCode, /^PLN_/);
    }
  }
});
