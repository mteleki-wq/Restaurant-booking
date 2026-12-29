// Site Builder users in Webescapade's CRM.
// POST from the builder (signed-in user's token): { action:"register", news, source }
//   -> records the sign-up once (builder_profiles) and emails Marc about new sign-ups.
// POST from anyone (landing page, demo, builder): { action:"interest", feature, name, business, email, phone, note, page }
//   -> saves interest in a coming-soon feature (builder_interest) and emails Marc. Honeypot field "website" must be empty.
// POST from the Venue CRM (header x-studio-secret = STUDIO_SECRET):
//   { action:"users" } -> every Site Builder user with plan, websites and activity
//   { action:"note", user_id, note } -> saves Marc's private note on a user
//   { action:"interest_list" } -> everyone who registered interest
const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const MARC = "marc@webescapade.com";
const CRM_URL = "https://webescapade.com/CRM/venue-crm.html?prod=builder";
const FEATURES: Record<string, string> = { "phone-agent": "AI phone agent", "whatsapp-booking": "WhatsApp booking" };

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-studio-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

async function alertMarc(u: any, news: boolean, source: string) {
  if (!RESEND) return;
  const name = u.user_metadata?.name || u.user_metadata?.full_name || "";
  const when = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });
  const html = `<div style="font:15px/1.6 Arial,sans-serif;color:#1d1b2e;max-width:520px">
    <p style="font:bold 12px Arial;letter-spacing:2px;color:#6d5cf0;margin:0 0 6px">NEW SITE BUILDER SIGN-UP</p>
    <h2 style="margin:0 0 14px;font:bold 22px Arial">${esc(u.email)}</h2>
    <table style="font-size:14px;border-collapse:collapse">
      ${name ? `<tr><td style="padding:3px 14px 3px 0;color:#777">Name</td><td>${esc(name)}</td></tr>` : ""}
      <tr><td style="padding:3px 14px 3px 0;color:#777">When</td><td>${esc(when)}</td></tr>
      <tr><td style="padding:3px 14px 3px 0;color:#777">Plan</td><td>Free (Starter)</td></tr>
      <tr><td style="padding:3px 14px 3px 0;color:#777">Tips &amp; news</td><td>${news ? "Yes, ticked the box" : "Didn't tick the box"}</td></tr>
      <tr><td style="padding:3px 14px 3px 0;color:#777">How</td><td>${source === "signup" ? "Created an account" : "First sign-in to the builder"}</td></tr>
    </table>
    <p style="margin:20px 0"><a href="${CRM_URL}" style="background:#6d5cf0;color:#fff;padding:11px 20px;border-radius:999px;text-decoration:none;font-weight:bold">Open Site Builder users in the CRM</a></p>
    <p style="color:#888;font-size:12px">Sent automatically by the Webescapade Site Builder.</p></div>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `Webescapade Site Builder <${FROM}>`, to: MARC, subject: `New Site Builder sign-up: ${u.email}`, html }) });
  if (!r.ok) console.error("[builder-crm] alert", r.status, (await r.text()).slice(0, 200));
}

async function interestMail(v: any) {
  if (!RESEND) return;
  const label = FEATURES[v.feature] || v.feature;
  const when = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });
  const row = (k: string, x: string) => x ? `<tr><td style="padding:3px 14px 3px 0;color:#777;vertical-align:top">${k}</td><td>${esc(x)}</td></tr>` : "";
  const html = `<div style="font:15px/1.6 Arial,sans-serif;color:#1d1b2e;max-width:520px">
    <p style="font:bold 12px Arial;letter-spacing:2px;color:#6d5cf0;margin:0 0 6px">INTERESTED IN: ${esc(label.toUpperCase())}</p>
    <h2 style="margin:0 0 14px;font:bold 22px Arial">${esc(v.name || v.email)}</h2>
    <table style="font-size:14px;border-collapse:collapse">${row("Email", v.email)}${row("Phone", v.phone)}${row("Business", v.business)}${row("Note", v.note)}${row("From", v.page)}${row("When", when)}</table>
    <p style="margin:18px 0 0"><a href="mailto:${esc(v.email)}" style="background:#6d5cf0;color:#fff;padding:11px 20px;border-radius:999px;text-decoration:none;font-weight:bold">Reply to ${esc(v.name || "them")}</a></p>
    <p style="color:#888;font-size:12px">Sent automatically by the Webescapade Site Builder.</p></div>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `Webescapade Site Builder <${FROM}>`, to: MARC, reply_to: v.email, subject: `${label}: ${v.name || v.email}${v.business ? " (" + v.business + ")" : ""} is interested`, html }) });
  if (!r.ok) console.error("[builder-crm] interest mail", r.status, (await r.text()).slice(0, 200));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Body was not valid JSON" }, 400); }
  const action = String(b?.action || "");
  try {
    // ---------------- Marc's CRM ----------------
    const secret = req.headers.get("x-studio-secret");
    if (secret !== null) {
      const expected = Deno.env.get("STUDIO_SECRET");
      if (!expected || secret !== expected) return json({ error: "Wrong studio secret" }, 401);
      if (action === "users") return json({ ok: true, users: await db("rpc/builder_crm_users", { method: "POST", body: "{}" }) });
      if (action === "interest_list") return json({ ok: true, interest: await db("builder_interest?select=*&order=created_at.desc&limit=500") });
      if (action === "note") {
        if (!/^[0-9a-f-]{36}$/i.test(String(b.user_id || ""))) return json({ error: "Unknown user" }, 400);
        await db(`builder_profiles?user_id=eq.${b.user_id}`, { method: "PATCH", body: JSON.stringify({ crm_note: String(b.note || "").slice(0, 2000), updated_at: new Date().toISOString() }) });
        return json({ ok: true });
      }
      return json({ error: "Unknown action" }, 400);
    }

    // ---------------- interest in a coming-soon feature (anyone) ----------------
    if (action === "interest") {
      if (clip(b.website, 200)) return json({ ok: true }); // honeypot: pretend it worked
      const v = { feature: clip(b.feature, 40), name: clip(b.name, 80), business: clip(b.business, 120), email: clip(b.email, 160).toLowerCase(), phone: clip(b.phone, 30), note: String(b.note ?? "").trim().slice(0, 800), page: clip(b.page, 300) };
      if (!FEATURES[v.feature]) return json({ error: "Unknown feature" }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v.email)) return json({ error: "Please check your email address." }, 400);
      if (!v.name) return json({ error: "Please add your name." }, 400);
      const since = new Date(Date.now() - 864e5).toISOString();
      const prev = await db(`builder_interest?select=id&email=eq.${encodeURIComponent(v.email)}&feature=eq.${encodeURIComponent(v.feature)}&created_at=gte.${since}`);
      if (Array.isArray(prev) && prev.length >= 2) return json({ ok: true, repeat: true });
      await db("builder_interest", { method: "POST", body: JSON.stringify(v) });
      await interestMail(v).catch((e) => console.error("[builder-crm] interest mail failed", e));
      return json({ ok: true });
    }

    // ---------------- the builder (signed-in user) ----------------
    if (action !== "register") return json({ error: "Unknown action" }, 400);
    const ur = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
    const u = ur.ok ? await ur.json() : null;
    if (!u?.id) return json({ error: "Please sign in again." }, 401);
    const news = b.news === true;
    const source = b.source === "signup" ? "signup" : "sign-in";
    const now = new Date().toISOString();
    const ins = await db("builder_profiles", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ user_id: u.id, email: String(u.email || "").toLowerCase(), name: u.user_metadata?.name || null, signed_up_at: u.created_at || now,
        news_ok: news, news_at: news ? now : null, source, notified_at: now }) });
    if (Array.isArray(ins) && ins.length) {
      await alertMarc(u, news, source).catch((e) => console.error("[builder-crm] alert failed", e));
      return json({ ok: true, new: true });
    }
    if (news) await db(`builder_profiles?user_id=eq.${u.id}&news_ok=is.false`, { method: "PATCH", body: JSON.stringify({ news_ok: true, news_at: now, updated_at: now }) });
    return json({ ok: true, new: false });
  } catch (e) {
    console.error("[builder-crm]", e);
    return json({ error: "Sorry, something went wrong." }, 500);
  }
});

