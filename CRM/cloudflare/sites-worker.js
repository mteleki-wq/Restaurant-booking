// Webescapade Sites — Cloudflare Worker for customers' own web addresses.
// Every request for a customer's address (e.g. www.dailygrind.com.au) arrives here
// and is answered with the published-website page from webescapade.com.
// The page itself works out which website to show from the address.
const ORIGIN = "https://webescapade.com";
const KEEP = /^\/(sites|builder|site-builder)\//;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    let path = url.pathname;
    if (path === "/" || path === "/index.html") path = "/sites/";
    else if (!KEEP.test(path)) path = "/sites" + path;
    const upstream = await fetch(ORIGIN + path + url.search, {
      method: request.method,
      headers: { "Accept": request.headers.get("Accept") || "*/*", "User-Agent": request.headers.get("User-Agent") || "" },
      redirect: "manual",
      cf: { cacheTtl: 120, cacheEverything: true },
    });
    const headers = new Headers(upstream.headers);
    headers.delete("x-github-request-id");
    headers.set("x-served-by", "webescapade-sites");
    // keep redirects (e.g. /sites -> /sites/) on the customer's own address
    const loc = headers.get("location");
    if (loc && loc.startsWith(ORIGIN)) headers.set("location", loc.slice(ORIGIN.length).replace(/^\/sites/, "") || "/");
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
