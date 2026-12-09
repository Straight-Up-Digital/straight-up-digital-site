/**
 * Single source of truth for site-wide copy and owner-supplied details.
 *
 * Confirmed public identity and contact information live here so site-wide
 * components stay consistent. Optional profile links and media remain empty
 * until supplied; never replace them with invented values.
 */

export const site = {
  name: "Straight Up Digital",
  shortName: "Straight Up",
  tagline: "Websites, email and practical digital help.",
  description:
    "Straight Up Digital builds fixed-price websites, provides business email and hosting, offers ongoing digital support, and runs free website and Google Business Profile audits for small businesses across South Africa. We work online only.",
  /** Used as the short line under the logo in the footer. */
  positioning:
    "Websites, email and straightforward digital help for small businesses.",
} as const;

/** Owner-supplied public contact details. */
export const contact = {
  email: "Hello@straightupdigital.co.za",
  phone: "062 065 3503",
  phoneInternational: "+27 62 065 3503",
  whatsappDigits: "27620653503",
  /** Business hours, free text. */
  hours: "",
} as const;

export function buildWhatsAppUrl(businessName = "my business"): string {
  const cleanName = businessName.trim() || "my business";
  const text = `Hi St. John, I'd like a free digital audit for ${cleanName}`;
  return `https://wa.me/${contact.whatsappDigits}?text=${encodeURIComponent(text)}`;
}

/** Social profiles are hidden until the owner supplies real links. */
export const socialProfiles = {
  linkedin: "",
  facebook: "",
  instagram: "",
  x: "",
} as const;

/** Details that only the owner can provide. */
export const ownerSupplied = {
  legalEntity: "St. John Ritchie trading as Straight Up Digital",
  informationOfficer: "St. John Ritchie",
  founderName: "St. John Ritchie",
  founderBio: [
    "St. John has around 20 years of experience in B2B sales, international business development, sales management and leading teams.",
    "Over the years he has helped businesses spot opportunities, build customer relationships and sell better. He has also trained sales teams and built practical prospecting processes.",
    "He started Straight Up Digital to make professional digital help easier for small South African businesses to get and afford.",
    "His approach is simple: see what customers see online, show where you may be losing business, and put effort into the fixes that count.",
  ] as const,
  founderPhoto: "",
  /** Approved service areas. */
  serviceAreas: ["Port Alfred", "Sunshine Coast", "Eastern Cape", "South Africa"] as string[],
} as const;

/**
 * Set to true only after the owner approves a privacy-friendly analytics tool
 * and the cookie notice. The tag is never loaded while this is false.
 */
export const analytics = {
  enabled: false,
  provider: "",
  scriptSrc: "",
} as const;

/** Placeholder keys used only for optional details not yet supplied. */
export const placeholderKeys = {
  email: "business-email",
  phone: "business-phone",
  address: "public-address",
  founder: "founder-profile",
  serviceAreas: "service-areas",
  social: "social-profiles",
  pricing: "pricing-packages",
  analytics: "analytics-choice",
  domain: "domain-name",
} as const;

export const has = (value: string): boolean => value.trim().length > 0;
