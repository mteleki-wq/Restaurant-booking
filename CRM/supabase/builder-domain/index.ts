// Webescapade Site Builder — "Your own web address" (Platinum).
// POST { action: "status" | "inspect" | "connect" | "check" | "remove", site, domain? }
// Uses Cloudflare for SaaS custom hostnames. Secrets (set by Marc in Supabase):
//   CF_API_TOKEN   — Cloudflare API token with "SSL and Certificates: Edit" on the zone
//   CF_ZONE_ID     — the zone that holds the fallback origin
//   CF_CNAME_TARGET — the name customers point their CNAME at, e.g. sites.webescapade.com
const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CF = Deno.env.get("CF_API_TOKEN") || "";
const ZONE = Deno.env.get("CF_ZONE_ID") || "";
const TARGET = (Deno.env.get("CF_CNAME_TARGET") || "").toLowerCase();
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
async function cf(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}/custom_hostnames${path}`, { ...init, headers: { Authorization: `Bearer ${CF}`, "Content-Type": "application/json" } });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok && j?.success !== false, status: r.status, j };
}

// two-part endings where the registered name has three parts (dailygrind.com.au)
const SLD = ["com.au", "net.au", "org.au", "asn.au", "id.au", "edu.au", "co.nz", "net.nz", "org.nz", "co.uk", "org.uk", "me.uk", "co.za", "com.sg", "com.hk", "co.jp"];
function tidy(raw: string) {
  let d = String(raw || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].replace(/\.$/, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d) || d.length > 200) return null;
  const parts = d.split(".");
  const tail2 = parts.slice(-2).join(".");
  const apexLen = SLD.includes(tail2) ? 3 : 2;
  if (parts.length < apexLen) return null;
  const apex = parts.slice(-apexLen).join(".");
  if (d === apex) d = "www." + apex; // registrars can't point the bare name with a CNAME, so we use www
  return { domain: d, apex };
}

// ---- look at the customer's DNS so the panel can guide them (public DNS over HTTPS) ----
async function doh(name: string, type: string) {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    return { status: j.Status as number, ans: ((j.Answer || []) as any[]).map((a) => ({ type: a.type, data: String(a.data || "").replace(/\.$/, "").toLowerCase() })) };
  } catch (_) { return { status: -1, ans: [] as any[] }; }
}
const PROVIDERS: [RegExp, string][] = [
  [/\.ns\.cloudflare\.com$/, "cloudflare"], [/domaincontrol\.com$/, "godaddy"], [/(crazydomains\.com(\.au)?|dnspackage\.com)$/, "crazydomains"],
  [/(nameserver\.net\.au|ventraip\.(net|com)\.au|dns-service\.net\.au)$/, "ventraip"], [/hostingplatform\.net\.au$/, "cpanel"], [/registrar-servers\.com$/, "namecheap"], [/netregistry\.net$/, "netregistry"],
  [/wixdns\.net$/, "wix"], [/(googledomains\.com|squarespacedns\.com|squarespace\.com)$/, "squarespace"], [/awsdns/, "route53"],
  [/dns-parking\.com$|hostinger/, "hostinger"], [/ui-dns\./, "ionos"], [/(syrahost|digitalpacific|hostgator|bluehost|panthur|zuver|cpcloud)/, "cpanel"],
];
async function inspect(domain: string, apex: string) {
  const ns = await doh(apex, "NS");
  const nsNames = ns.ans.filter((a) => a.type === 2).map((a) => a.data);
  const provider = (PROVIDERS.find(([re]) => nsNames.some((n) => re.test(n))) || [null, "other"])[1];
  const registered = !(ns.status === 3);
  const cn = await doh(domain, "CNAME");
  const cname = cn.ans.filter((a) => a.type === 5).map((a) => a.data)[0] || null;
  const aRec = cname ? [] : (await doh(domain, "A")).ans.filter((a) => a.type === 1).map((a) => a.data);
  const mx = (await doh(apex, "MX")).ans.some((a) => a.type === 15);
  const www = !cname && !aRec.length ? "missing" : cname && TARGET && cname === TARGET ? "ok" : "other";
  let apexState = "unknown";
  if (domain !== apex) {
    try {
      const r = await fetch(`http://${apex}/`, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      const loc = (r.headers.get("location") || "").toLowerCase();
      apexState = r.status >= 300 && r.status < 400 && loc.includes(domain) ? "ok" : "no";
    } catch (_) { apexState = "no"; }
  }
  return { provider, nameservers: nsNames.slice(0, 4), registered, www, www_points_to: cname || aRec[0] || null, email: mx, apex_redirect: apexState };
}

const BLOCK = /(^|\.)(webescapade\.com|github\.io|supabase\.co|cloudflare\.com|google\.com|facebook\.com|instagram\.com)$/;

function view(row: any) {
  if (!row) return { domain: null };
  return { domain: row.domain, apex: row.apex, status: row.status, ssl_status: row.ssl_status, last_error: row.last_error, checked_at: row.checked_at, active_at: row.active_at };
}
function cfError(j: any) {
  const e = (j?.errors || [])[0];
  if (!e) return "Cloudflare didn’t answer. Please try again in a minute.";
  if (/duplicate|already exists/i.test(e.message || "")) return "That address is already connected somewhere else. If it’s yours, email marc@webescapade.com.";
  return String(e.message || "Cloudflare error").slice(0, 200);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
    const user = u.ok ? await u.json() : null;
    if (!user?.id) return json({ error: "Please sign in again." }, 401);
    const b = await req.json().catch(() => ({}));
    const site = String(b?.site || "");
    if (!/^[0-9a-f-]{36}$/i.test(site)) return json({ error: "Missing website." }, 400);
    const owned = await db(`builder_sites?id=eq.${site}&owner=eq.${user.id}&select=id,slug,published_at`);
    if (!owned?.length) return json({ error: "Not your website." }, 403);
    const acc = await db(`builder_accounts?user_id=eq.${user.id}&select=plan`);
    const platinum = acc?.[0]?.plan === "platinum";
    const ready = !!(CF && ZONE && TARGET);
    const rows = await db(`builder_domains?site_id=eq.${site}&select=*`);
    let row = rows?.[0] || null;
    const base = { platinum, ready, target: TARGET || null, published: !!owned[0].published_at, slug: owned[0].slug };
    const action = String(b?.action || "status");

    if (action === "status") return json({ ...base, ...view(row) });
    if (!platinum) return json({ ...base, error: "Your own web address is part of Platinum." }, 403);
    if (action === "inspect") {
      const t = tidy(b?.domain || row?.domain);
      if (!t) return json({ ...base, ...view(row), error: "That doesn’t look like a web address. Type it like dailygrind.com.au" }, 400);
      return json({ ...base, ...view(row), look: { domain: t.domain, apex: t.apex, ...(await inspect(t.domain, t.apex)) } });
    }
    if (!ready) return json({ ...base, error: "Your own web address is being switched on. Marc will let you know when it’s ready." }, 503);

    if (action === "remove") {
      if (row?.cf_id) await cf(`/${row.cf_id}`, { method: "DELETE" });
      if (row) await db(`builder_domains?site_id=eq.${site}`, { method: "DELETE" });
      return json({ ...base, domain: null });
    }

    if (action === "connect") {
      const t = tidy(b?.domain);
      if (!t) return json({ ...base, error: "That doesn’t look like a web address. Type it like dailygrind.com.au" }, 400);
      if (BLOCK.test(t.domain)) return json({ ...base, error: "Please use an address you own, like dailygrind.com.au" }, 400);
      const taken = await db(`builder_domains?domain=eq.${encodeURIComponent(t.domain)}&site_id=neq.${site}&select=site_id`);
      if (taken?.length) return json({ ...base, error: "That address is already connected to another website. If it’s yours, email marc@webescapade.com." }, 409);
      if (row?.cf_id && row.domain !== t.domain) { await cf(`/${row.cf_id}`, { method: "DELETE" }); row = null; }
      let cfId = row?.cf_id || null, ssl = null, status = "pending", err = null;
      if (!cfId) {
        const r = await cf("", { method: "POST", body: JSON.stringify({ hostname: t.domain, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } }) });
        if (!r.ok) return json({ ...base, error: cfError(r.j) }, 400);
        cfId = r.j.result?.id; ssl = r.j.result?.ssl?.status || null;
      }
      const rec = { site_id: site, domain: t.domain, apex: t.apex, cf_id: cfId, status, ssl_status: ssl, last_error: err, checked_at: new Date().toISOString() };
      const up = await db("builder_domains?on_conflict=site_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(rec) });
      return json({ ...base, ...view(up?.[0] || rec), look: { domain: t.domain, apex: t.apex, ...(await inspect(t.domain, t.apex)) } });
    }

    if (action === "check") {
      if (!row?.cf_id) return json({ ...base, ...view(row) });
      const r = await cf(`/${row.cf_id}`);
      if (!r.ok) return json({ ...base, ...view(row), error: cfError(r.j) });
      const h = r.j.result || {};
      const live = h.status === "active" && h.ssl?.status === "active";
      const errs = [...(h.verification_errors || []), ...((h.ssl?.validation_errors || []).map((e: any) => e.message))].filter(Boolean);
      const patch: any = { status: live ? "active" : "pending", ssl_status: h.ssl?.status || null, last_error: live ? null : (errs[0] ? String(errs[0]).slice(0, 300) : null), checked_at: new Date().toISOString() };
      if (live && row.status !== "active") patch.active_at = new Date().toISOString();
      const up = await db(`builder_domains?site_id=eq.${site}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(patch) });
      const look = live ? null : { domain: row.domain, apex: row.apex, ...(await inspect(row.domain, row.apex || row.domain)) };
      return json({ ...base, ...view(up?.[0] || { ...row, ...patch }), look });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("[builder-domain]", e instanceof Error ? e.message : e);
    return json({ error: "Sorry, something went wrong. Please try again." }, 500);
  }
});
