// crm-prep — "Call prep" for the Venue CRM.
// Looks at a lead's PUBLIC website (one page, the home page) and records what it shows:
// online bookings, online ordering, chat, quotes, phone-friendly layout, which builder, social links.
// Guarded by the same studio secret as rd-control. No AI, no personal data leaves Supabase.
//   actions: site_get            -> every saved check, plus Snap a venue preview activity per lead (previews);
//                                   previews not opened 3 days on get a follow-up date and a note (nudged)
//            site_check {id,url?} -> check one lead (url optional: overrides the saved website)
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-studio-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function db(path: string, init: RequestInit = {}) {
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key!, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await r.text(); if (!r.ok) throw new Error(`Database said ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

// Snap a venue website previews, per lead: how often the owner opened it, when, whether they tried the
// function estimate and whether they said yes. (Marc's own browser never counts.)
async function previewStats() {
  const snaps = await db("crm_venue_snaps?site_slug=not.is.null&prospect_id=not.is.null&select=prospect_id,site_slug,created_at&order=created_at.desc&limit=5000") || [];
  if (!snaps.length) return { previews: [], nudged: [] };
  const [ev, sites] = await Promise.all([
    db("preview_events?select=site_slug,kind,created_at,message&order=created_at.desc&limit=20000"),
    db(`builder_sites?select=slug,created_at&slug=in.(${[...new Set(snaps.map((s: any) => s.site_slug))].map((x) => `"${String(x).replace(/"/g, "")}"`).join(",")})`).catch(() => []),
  ]);
  const made: Record<string, string> = {};
  for (const s of sites || []) made[s.slug] = s.created_at;
  const by: Record<string, any[]> = {};
  for (const e of ev || []) (by[e.site_slug] ||= []).push(e);
  const out: Record<string, any> = {};
  for (const s of snaps) {
    if (out[s.prospect_id]) continue; // newest preview per lead
    const es = by[s.site_slug] || [], k = (t: string) => es.filter((e) => e.kind === t);
    const v = k("view"), y = k("interest"), q = k("estimate"), w = k("video");
    out[s.prospect_id] = { id: s.prospect_id, slug: s.site_slug, made: made[s.site_slug] || s.created_at, opens: v.length,
      first_open: v.length ? v[v.length - 1].created_at : null, last_open: v.length ? v[0].created_at : null,
      yes: y.length, last_yes: y.length ? y[0].created_at : null,
      estimates: q.length, last_estimate: q.length ? q[0].created_at : null, estimate_tries: q.slice(0, 3).map((e) => e.message || ""),
      videos: w.length, last_video: w.length ? w[0].created_at : null };
  }
  const previews = Object.values(out);
  const nudged = await nudgeUnopened(previews).catch((e) => { console.error("[crm-prep] nudge", e); return []; });
  return { previews, nudged };
}

// A preview nobody has opened 3 days after it was made: put the lead on "Follow-up due" with a note, once.
async function nudgeUnopened(previews: any[]) {
  const late = previews.filter((p) => !p.opens && !p.yes && !p.videos && Date.now() - Date.parse(p.made) > 3 * 864e5);
  if (!late.length) return [];
  const rows = await db(`crm_prospects?select=id,crm_status,follow_up_at,crm_notes&id=in.(${late.map((p) => p.id).join(",")})`) || [];
  const day = new Date().toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
  const done: any[] = [];
  for (const r of rows) {
    if (r.follow_up_at || ["Won", "Lost"].includes(String(r.crm_status)) || /Preview not opened yet/.test(r.crm_notes || "")) continue;
    const p = late.find((x) => x.id === r.id);
    const note = `📭 ${day}: Preview not opened yet, 3 days after it was made (webescapade.com/sites/?s=${p.slug}). Call to check they got it, or resend it.`;
    const crm_notes = [r.crm_notes, note].filter(Boolean).join("\n"), follow_up_at = new Date().toISOString();
    await db(`crm_prospects?id=eq.${r.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ crm_notes, follow_up_at, crm_updated_at: follow_up_at }) });
    done.push({ id: r.id, crm_notes, follow_up_at });
  }
  return done;
}

const FREE = /@(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|bigpond|icloud|me|mac|optusnet|tpg|iinet|internode|aol|proton|protonmail|westnet|dodo)\./i;

function candidate(p: any, override?: string) {
  let u = String(override || p.website || "").trim();
  let guessed = false;
  if (!u) {
    const m = String(p.email || "").trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
    if (m && !FREE.test(p.email)) { u = m[1]; guessed = true; }
  }
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return null;
    const h = x.hostname.toLowerCase();
    if (h === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || !h.includes(".") || /\.(local|internal)$/.test(h)) return null;
    return { url: x.toString(), guessed };
  } catch { return null; }
}

async function grab(url: string) {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10000),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; WebescapadeSiteCheck/1.0; +https://webescapade.com)", Accept: "text/html,*/*;q=0.5" } });
  const type = r.headers.get("content-type") || "";
  const reader = r.body?.getReader(); let html = ""; const dec = new TextDecoder();
  if (reader) { let n = 0; while (true) { const { done, value } = await reader.read(); if (done) break; n += value.length; html += dec.decode(value, { stream: true }); if (n > 1_500_000) { try { await reader.cancel(); } catch (_) { /* */ } break; } } }
  return { status: r.status, final: r.url || url, type, html };
}

function first(h: string, list: [string, RegExp][]) { const out: string[] = []; for (const [n, re] of list) if (re.test(h)) out.push(n); return out; }

const BOOK: [string, RegExp][] = [
  ["OpenTable", /opentable\./i], ["Quandoo", /quandoo\./i], ["ResDiary", /resdiary\./i], ["SevenRooms", /sevenrooms\./i], ["NowBookIt", /nowbookit\./i],
  ["Tablein", /tablein\./i], ["Obee", /obee\.com/i], ["TheFork", /thefork\./i], ["Resy", /resy\.com/i], ["Fresha", /fresha\.com/i], ["Timely", /gettimely\.com|bookings\.gettimely/i],
  ["Square Appointments", /squareup\.com\/appointments|square\.site\/book/i], ["Mindbody", /mindbody/i], ["Kitomba", /kitomba/i], ["Shortcuts", /shortcuts\.net|shortcutssoftware/i],
  ["Setmore", /setmore\./i], ["Calendly", /calendly\.com/i], ["Cliniko", /cliniko\./i], ["HotDoc", /hotdoc\.com/i], ["HealthEngine", /healthengine\./i], ["Nookal", /nookal\./i],
  ["Acuity", /acuityscheduling/i], ["SimplyBook", /simplybook\./i], ["Booksy", /booksy\./i], ["ServiceM8", /servicem8\./i], ["Tradify", /tradifyhq/i], ["Webescapade", /webescapade\.com/i],
];
const ORDER: [string, RegExp][] = [
  ["Uber Eats", /ubereats\.com/i], ["DoorDash", /doordash\.com/i], ["Menulog", /menulog\.com/i], ["Mr Yum", /mryum\.com|mr-yum/i], ["HungryHungry", /hungryhungry/i],
  ["Mobi2Go", /mobi2go/i], ["Bopple", /bopple/i], ["me&u", /meandu\./i], ["Square Online", /square\.site|squareup\.com\/online/i], ["Abacus", /abacus\.co/i], ["Deliveroo", /deliveroo/i],
];
const CHAT: [string, RegExp][] = [
  ["Tawk", /tawk\.to/i], ["Intercom", /intercom/i], ["Crisp", /crisp\.chat/i], ["Tidio", /tidio/i], ["LiveChat", /livechatinc|cdn\.livechat/i], ["Drift", /drift\.com/i],
  ["Zendesk", /zdassets|zopim/i], ["HubSpot chat", /hs-scripts|usemessages/i], ["Facebook Messenger", /customerchat|messenger\.com/i], ["Chatbot", /chatbot|chat-widget|chatwidget/i],
];
const BUILT: [string, RegExp][] = [
  ["Wix", /wix\.com|wixstatic|_wixCIDX/i], ["Squarespace", /squarespace/i], ["WordPress", /wp-content|wordpress/i], ["Shopify", /cdn\.shopify|shopify/i],
  ["GoDaddy", /godaddy|img1\.wsimg/i], ["Webflow", /webflow/i], ["Weebly", /weebly/i], ["Duda", /dudaone|multiscreensite/i], ["Webescapade", /webescapade\.com\/sites/i],
];

function analyse(html: string) {
  const low = html.toLowerCase();
  const text = low.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
  const title = (html.match(/<title[^>]*>([^<]{0,160})/i)?.[1] || "").replace(/\s+/g, " ").trim();
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{0,240})/i)?.[1] || "").trim();
  const years = [...text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(20\d{2})/g)].map((m) => +m[1]).filter((y) => y > 2000 && y <= new Date().getFullYear() + 1);
  const bookTools = first(low, BOOK);
  const bookWords = /book (a|your) (table|appointment|session|treatment|consult|visit|massage|now)|book online|online booking|make a (booking|reservation)|reservations?\b|request a booking|book now/.test(text);
  const orderTools = first(low, ORDER);
  return {
    title, desc,
    phone_friendly: /<meta[^>]+name=["']viewport["']/i.test(html),
    builder: first(low, BUILT)[0] || "",
    booking: bookTools.length ? "tool" : bookWords ? "words" : "none",
    booking_tools: bookTools,
    ordering: orderTools.length ? "tool" : /order online|order now|order ahead|click (and|&) collect|takeaway order/.test(text) ? "words" : "none",
    ordering_tools: orderTools,
    chat: first(low, CHAT),
    quote: /get a (free )?quote|free quote|request a quote|quote request|instant quote|estimate/.test(text),
    menu: /menu/.test(text), menu_pdf: /href=["'][^"']*menu[^"']*\.pdf/i.test(html),
    gift: /gift (card|voucher|certificate)s?/.test(text),
    newsletter: /newsletter|subscribe|mailing list|sign up for/.test(text),
    instagram: /instagram\.com\//i.test(low), facebook: /facebook\.com\//i.test(low), tiktok: /tiktok\.com\//i.test(low),
    phone_link: /href=["']tel:/i.test(html), email_link: /href=["']mailto:/i.test(html), map: /google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo/i.test(low),
    year: years.length ? Math.max(...years) : null,
    words: text.split(" ").length,
  };
}

async function check(id: string, override?: string) {
  const rows = await db(`crm_prospects?id=eq.${encodeURIComponent(id)}&select=id,website,email`);
  const p = rows?.[0]; if (!p) throw new Error("Lead not found");
  const c = candidate(p, override);
  let out: any = { at: new Date().toISOString() };
  if (!c) out = { ...out, found: false, reason: "no_site" };
  else {
    try {
      let g: Awaited<ReturnType<typeof grab>>;
      try { g = await grab(c.url); }
      catch (e) { if (/^https:\/\/www\./.test(c.url)) throw e; g = await grab(c.url.replace("https://", "https://www.")); }
      if (g.status >= 400 && c.url.startsWith("https://") && !/^https:\/\/www\./.test(c.url)) { // try www.
        const w = c.url.replace("https://", "https://www."); try { const g2 = await grab(w); if (g2.status < 400) g = g2; } catch (_) { /* keep first */ }
      }
      const ok = g.status < 400 && /html/i.test(g.type || "text/html") && g.html.length > 200;
      out = { ...out, found: ok, url: g.final, tried: c.url, guessed: c.guessed, status: g.status, https: g.final.startsWith("https://"), reason: ok ? "" : (g.status >= 400 ? "error_" + g.status : "not_html") };
      if (ok) {
        const a = analyse(g.html);
        const parked = /domain (is )?(for sale|parked)|buy this domain|this domain may be for sale|coming soon|under construction/i.test(a.title + " " + g.html.slice(0, 20000)) && a.words < 400;
        out = { ...out, ...a, parked };
        if (parked) { out.found = false; out.reason = "parked"; }
      }
    } catch (e) {
      out = { ...out, found: false, url: c.url, guessed: c.guessed, reason: /timed? ?out|abort/i.test(String(e)) ? "timeout" : "unreachable" };
    }
  }
  const patch: any = { site_check: out, site_checked_at: out.at };
  if (out.found && c?.guessed && !String(p.website || "").trim()) patch.website = out.url;
  await db(`crm_prospects?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
  return { id, site_check: out, site_checked_at: out.at, website: patch.website || p.website || null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const expected = Deno.env.get("STUDIO_SECRET");
  if (!expected) return json({ error: "STUDIO_SECRET is not set" }, 500);
  if (req.headers.get("x-studio-secret") !== expected) return json({ error: "Wrong studio secret" }, 401);
  let body: any = {}; try { body = await req.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  try {
    if (body.action === "site_get") {
      const [rows, previews] = await Promise.all([
        db("crm_prospects?site_checked_at=not.is.null&select=id,site_check,site_checked_at,website&limit=5000"),
        previewStats().catch((e) => { console.error("[crm-prep] previews", e); return { previews: [], nudged: [] }; }),
      ]);
      return json({ ok: true, checks: rows || [], previews: previews.previews, nudged: previews.nudged });
    }
    if (body.action === "site_check") {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.id || ""))) return json({ error: "Missing lead id" }, 400);
      const ov = body.url ? String(body.url).slice(0, 300) : undefined;
      return json({ ok: true, ...(await check(body.id, ov)) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("[crm-prep]", e);
    return json({ error: (e as Error).message }, 502);
  }
});
