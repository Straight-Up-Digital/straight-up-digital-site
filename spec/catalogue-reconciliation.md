# Straight Up Digital catalogue reconciliation

**Audit status:** Complete live-site and local-source review. Proposed payment scope only. No Paystack plans or production checkout changes have been made.

## Key conclusion

The live website is materially ahead of the local repository route inventory. The live site contains `/bundles`, `/policies`, six individual service-detail routes, a homepage product index, six fixed-price website packages, and eight annual website-plus-hosting bundle offers. The live site repeatedly states that commercial buttons open no-charge enquiries, online checkout is not active, and written scope/payment terms are confirmed before payment.

The local repository remains useful for the original hosting, retainer, edit, add-on and audit pricing, but it must not be treated as the complete payment catalogue until it is synchronised with the live site.

## Complete live-site menu and routes inspected

The live mobile menu contains Home, Services, Website packages, Website and hosting bundles, Hosting plans, Free business audit, How it works, Examples, Pricing, About and Contact. The footer contains Services, How it works, Digital audit, Bundles, Pricing, About, Contact, Privacy, Terms and Delivery & refunds.

The following live routes and destinations were inspected: `/`, `/services`, `/services/digital-presence-audits`, `/services/website-design-and-development`, `/services/managed-hosting-and-domains`, `/services/website-improvements-and-on-page-seo`, `/services/google-business-profile-support`, `/services/content-and-social-media-support`, `/services/online-reputation-and-review-checks`, `/bundles`, `/pricing`, `/digital-audit`, `/how-it-works`, `/about`, `/contact`, `/privacy`, `/terms`, `/policies`, and `/404`. Every unique commercial button destination was followed or inspected as a link destination. No forms were submitted and no payment was made.

The homepage product index has four commercial entry points: website builds from R1,500 to R7,500 once-off; build-plus-email bundles from R2,650 once-off; business email and domain from R129/month; and ongoing digital care from R249/month to R1,549/month. It explicitly says that Buy now opens a no-charge order enquiry, online checkout is not active, and no payment is taken there.

## Live service index

The live Services index has six entries: Digital presence audits (**Available**), Website design and development (**On request**), Hosting and domain registration (**On request**), Website improvements and on-page SEO (**On request**), Google Business Profile support (**On request**), Content and social media support (**On request**), and Online reputation and review checks (**Planned**). The service-detail pages preserve those statuses and use enquiry CTAs. The audit page is free and human-reviewed. Planned reputation/review checks must not be sold.

## Complete live website-build catalogue

| Product key | Public name | Price | Payment wording | Eligibility now |
|---|---|---:|---|---|
| `website-one-page-starter` | One-Page Starter | R1,500 once-off | 50% to start; 50% at launch after preview | Enquiry only |
| `website-five-page-business` | Five-Page Business | R3,500 once-off | 50% to start; 50% at launch after preview | Enquiry only |
| `website-restaurant-cafe` | Restaurant & Café | R3,950 once-off | 50% to start; 50% at launch after preview | Enquiry only |
| `website-guesthouse` | Guest House & Stay | R4,500 once-off | 50% to start; 50% at launch after preview | Enquiry only |
| `website-booking-site` | Bookings & Appointments | R5,500 once-off | 50% to start; 50% at launch after preview | Enquiry only |
| `website-online-shop` | Small Online Shop | R7,500 once-off | 50% to start; 50% at launch after preview | Enquiry only; live Paystack checkout explicitly inactive |

The packages include the listed pages/features and exclusions. Suggested hosting is Starter Brand for One-Page Starter, Five-Page Business and Restaurant & Café; Business Pro for Guest House & Stay and Bookings & Appointments; and Team Unlimited for Small Online Shop. The shop takes orders by WhatsApp or email, not live Paystack checkout.

Specialist build categories are discovery-led rather than separate fixed products: online shops, bookings and appointments, guest houses and tourism, property listings and directories, clinics and wellness practices, restaurants and food businesses, and membership and learning sites. Payment gateways, booking platforms, memberships, licences, third-party fees, imports and maintenance are included only when the written quote says so.

## Complete live bundles catalogue

The `/bundles` page contains three one-page starter bundles and five specialist/multi-page bundles. Each is paid in full once-off and includes the website build plus the first hosting year. The first annual term receives a 5% discount, totals are rounded to the nearest R10, annual hosting renews after the included year, and online checkout is not active.

| Bundle | Included package and hosting | First-term total | Renewal after included year |
|---|---|---:|---:|
| Starter Brand Launch Bundle | One-Page Starter + Starter Brand | R2,650 | R1,290/year |
| Business Pro Launch Bundle | One-Page Starter + Business Pro | R3,790 | R2,490/year |
| Team Unlimited Launch Bundle | One-Page Starter + Team Unlimited | R5,690 | R4,490/year |
| Five-Page Business bundle | Five-Page Business + Starter Brand | R4,550 | R1,290/year |
| Restaurant & Café bundle | Restaurant & Café + Starter Brand | R4,980 | R1,290/year |
| Guest House & Stay bundle | Guest House & Stay + Business Pro | R6,640 | R2,490/year |
| Bookings & Appointments bundle | Bookings & Appointments + Business Pro | R7,590 | R2,490/year |
| Small Online Shop bundle | Small Online Shop + Team Unlimited | R11,390 | R4,490/year |

The current live enquiry keys include `bundle-starter-brand`, `bundle-business-pro`, `bundle-team-unlimited`, `bundle-build-five-page-business`, `bundle-build-restaurant-cafe`, `bundle-build-guesthouse`, `bundle-build-booking-site` and `bundle-build-online-shop`. These are enquiry selectors, not Paystack product identifiers.

## Local-source catalogue still present in the repository

The local `src/data/pricing.ts` contains the following additional commercial entries that must be reconciled with the live source before implementation:

- Starter Brand — R129/month, R1,290 annual.
- Business Pro — R249/month, R2,490 annual.
- Team Unlimited — R449/month, R4,490 annual.
- Basic Care — R249/month.
- Local Visibility — R449/month.
- Active Growth — R699/month.
- Lead Builder — R1,049/month.
- Full Digital Desk — R1,549/month.
- Audit Fix Package — R40 per verified missing point, final amount depending on findings and agreed scope.
- Fixed edits — R150, R200, R350 and R450.
- Add-ons — email migration R450 once-off, extra 10 GB storage R60/month, additional domains from R149/year.
- Hourly specialist work — R650/hour with a two-hour minimum estimate.

The live pricing page confirms these hosting, retainer, edit, add-on and hourly values, but its current website-build and bundle sections are broader than the local source.

## Payment and button findings

All live commercial CTAs inspected resolve to enquiry forms or anchors. Website package keys include `website-one-page-starter`, `website-five-page-business`, `website-restaurant-cafe`, `website-guesthouse`, `website-booking-site` and `website-online-shop`. Hosting buttons use the three hosting plan keys with monthly billing. Bundle buttons use the bundle keys above and annual billing. Retainers, edits and add-ons remain enquiry links.

The live site repeatedly says that a request does not charge the customer, a written quote confirms scope and payment timing, and online checkout is not active. The website-package cards state 50% to start and 50% at launch after preview. Therefore the next step is catalogue synchronisation and checkout design, not replacing every button with Paystack checkout.

## Reconciliation blockers

The repository is missing the live `/bundles` route, the six service-detail routes, `/policies`, the homepage product index, the six-package website-build model, the bundle model, current live enquiry keys, and the current live payment wording. Synchronise the repository with the live site—or confirm that the live deployment is obsolete—before creating any Paystack product or plan mapping.

Website packages and bundles must remain enquiry-only until the owner approves a payment design for the 50/50 standalone flow and full-payment annual-bundle flow. The Small Online Shop must remain enquiry-only until Paystack checkout has passed end-to-end testing and the owner confirms activation.
