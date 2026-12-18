# Demo subdomains

solar, accounting, stay, booking and shop .straightupdigital.co.za.

The demos are real Astro pages in this repo (`src/pages/demos/<name>/`), using the photos in `public/demo-photos/`.
`demo-sites/public/` is generated and not committed. Do not edit it by hand.

Deploy from the repository root:

    npm run deploy:demos

That builds the site, copies the five demos into `demo-sites/public`, and deploys the `soft-flower-5873` Worker.
