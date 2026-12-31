// Webescapade — did the college look at my résumé?
//
// The Résumé Outreach Studio mints a short random token for each email it sends and
// writes it into the two links in that email. When someone opens the portfolio page
// or the résumé PDF, the token is reported here. Marc's own device is the only place
// that knows which college a token belongs to, so nothing personal is stored.
//
// GET  /resume-view?v=<token>&to=portfolio|pdf   -> 204, records the view (the beacon)
// POST { key, tokens:[...] }                     -> { seen: { token: {views,first_seen,last_seen,target} } }
//        key must match COLLEGE_SNAP_KEY, the same one the Studio already uses.
//
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, COLLEGE_SNAP_KEY.

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KEY = Deno.env.get("COLLEGE_SNAP_KEY") || "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-college-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const TOKEN_RE = /^[A-Za-z0-9_-]{6,48}$/;

async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const t = await r.text();
  let d: unknown = null;
  try { d = t ? JSON.parse(t) : null; } catch (_) { d = t; }
  if (!r.ok) throw new Error((d as { message?: string })?.message || `Database error ${r.status}`);
  return d as any;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    // ---- the beacon: someone opened a tracked link ----
    if (req.method === "GET") {
      const u = new URL(req.url);
      const token = String(u.searchParams.get("v") || "").trim();
      const to = String(u.searchParams.get("to") || "").trim().slice(0, 20);
      if (TOKEN_RE.test(token)) {
        await rest("rpc/record_resume_view", {
          method: "POST",
          body: JSON.stringify({ p_token: token, p_target: to }),
        }).catch(() => null); // a logging failure must never be visible to the visitor
      }
      // no content, never cached, nothing identifying returned
      return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": "no-store" } });
    }

    if (req.method !== "POST") return json({ error: "GET or POST only" }, 405);

    // ---- the Studio asking which of its tokens have been used ----
    const body = await req.json().catch(() => ({}));

    // sendBeacon posts rather than gets; treat a body with a token as a view
    const beaconToken = String(body.v || "").trim();
    if (beaconToken) {
      if (TOKEN_RE.test(beaconToken)) {
        await rest("rpc/record_resume_view", {
          method: "POST",
          body: JSON.stringify({ p_token: beaconToken, p_target: String(body.to || "").slice(0, 20) }),
        }).catch(() => null);
      }
      return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": "no-store" } });
    }

    if (!KEY || (req.headers.get("x-college-key") || String(body.key || "")) !== KEY) {
      return json({ error: "Wrong key, or no key set." }, 401);
    }

    const tokens = (Array.isArray(body.tokens) ? body.tokens : [])
      .map((t: unknown) => String(t || "").trim())
      .filter((t: string) => TOKEN_RE.test(t))
      .slice(0, 400);
    if (!tokens.length) return json({ seen: {} });

    const inList = tokens.map((t: string) => `"${t}"`).join(",");
    const rows = await rest(
      `resume_link_views?select=token,target,views,first_seen,last_seen&token=in.(${encodeURIComponent(inList)})`,
    );
    const seen: Record<string, unknown> = {};
    for (const r of rows || []) {
      seen[r.token] = { views: r.views, first_seen: r.first_seen, last_seen: r.last_seen, target: r.target };
    }
    return json({ seen, checked: tokens.length });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
