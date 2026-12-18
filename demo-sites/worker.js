// Serves each demo from its own subdomain.
const demoRoots = {
  "solar.straightupdigital.co.za": "/demos/solar",
  "accounting.straightupdigital.co.za": "/demos/accounting",
  "stay.straightupdigital.co.za": "/demos/stay",
  "booking.straightupdigital.co.za": "/demos/booking",
  "shop.straightupdigital.co.za": "/demos/shop",
};

const isFile = (pathname) => /\.[a-z0-9]+$/i.test(pathname);

// Demos are examples, not real businesses, so keep them out of search results.
const hide = (response) => {
  const copy = new Response(response.body, response);
  copy.headers.set("X-Robots-Tag", "noindex, nofollow");
  return copy;
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const root = demoRoots[url.hostname];
    const { pathname } = url;

    if (!root || pathname.startsWith("/demos/") || pathname.startsWith("/_astro/") || isFile(pathname)) {
      return hide(await env.ASSETS.fetch(request));
    }
    // Pages use relative links, so always use the trailing slash address.
    if (!pathname.endsWith("/")) {
      url.pathname = `${pathname}/`;
      return Response.redirect(url.toString(), 308);
    }
    url.pathname = `${root}${pathname}`;
    return hide(await env.ASSETS.fetch(new Request(url, request)));
  },
};
