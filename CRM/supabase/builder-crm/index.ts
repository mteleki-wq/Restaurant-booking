// Site Builder users in Webescapade's CRM.
// POST from the builder (signed-in user's token): { action:"register", news, source }
//   -> records the sign-up once (builder_profiles) and emails Marc about new sign-ups.
// POST from the Venue CRM (header x-studio-secret = STUDIO_SECRET):
//   { action:"users" } -> every Site Builder user with plan, websites and activity
//   { action:"note", user_id, note } -> saves Marc's private note on a user
const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const MARC = "marc@webescapade.com";
const CRM_URL = "https://webescapade.com/CRM/venue-crm.html?prod=builder";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-studio-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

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
      if (action === "note") {
        if (!/^[0-9a-f-]{36}$/i.test(String(b.user_id || ""))) return json({ error: "Unknown user" }, 400);
        await db(`builder_profiles?user_id=eq.${b.user_id}`, { method: "PATCH", body: JSON.stringify({ crm_note: String(b.note || "").slice(0, 2000), updated_at: new Date().toISOString() }) });
        return json({ ok: true });
      }
      return json({ error: "Unknown action" }, 400);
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
