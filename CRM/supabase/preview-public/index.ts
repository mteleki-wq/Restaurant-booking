// Webescapade — what Snap a venue website previews send back (public, no sign-in).
//   { action:"view", slug }     -> counts one open of the preview (the page skips Marc's own browser)
//   { action:"interest", slug, name, phone?, email?, message?, source? ("online" | "in person"), website? (honeypot) }
//     -> saves the owner's "I'd like this website", marks the snapped lead Hot in the CRM (priority A,
//        status Replied, a note and a follow-up date). Never sends email.
// Only works for websites made as previews (settings.preview), so it can't be used on other sites.

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const str = (v: unknown, n = 300) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const EMAIL_RE = /^[^\s@,;()"<>]+@[^\s@,;()"<>]+\.[^\s@,;()"<>]{2,}$/;

async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers || {}) },
  });
  const t = await r.text();
  let d: unknown = null; try { d = t ? JSON.parse(t) : null; } catch (_) { d = t; }
  if (!r.ok) throw new Error((d as { message?: string })?.message || `Database error ${r.status}`);
  return d as any;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    const slug = str(body.slug, 80).toLowerCase().replace(/[^a-z0-9-]/g, "");
    if (!slug) return json({ error: "No website." }, 400);
    const rows = await rest(`builder_sites?select=published&slug=eq.${slug}&limit=1`);
    const prev = rows?.[0]?.published?.settings?.preview;
    if (!prev) return json({ error: "Not a preview website." }, 404);
    const since = new Date(Date.now() - 3600e3).toISOString();

    if (action === "view") {
      const recent = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.view&created_at=gt.${since}&limit=60`);
      if ((recent || []).length >= 60) return json({ ok: true }); // a flood: stop counting for the hour
      await rest("preview_events", { method: "POST", body: JSON.stringify({ site_slug: slug, kind: "view", source: "online" }), headers: { Prefer: "return=minimal" } });
      return json({ ok: true });
    }

    if (action === "interest") {
      if (str(body.website, 100)) return json({ ok: true }); // honeypot filled: a bot
      const name = str(body.name, 100), phone = str(body.phone, 40), email = str(body.email, 160).toLowerCase(), message = str(body.message, 600);
      const source = body.source === "in person" ? "in person" : "online";
      if (!name) return json({ error: "Please add your name." }, 400);
      if (source === "online" && !phone && !EMAIL_RE.test(email)) return json({ error: "Please add a phone number or an email so we can reach you." }, 400);
      if (email && !EMAIL_RE.test(email)) return json({ error: "That email doesn't look right." }, 400);
      const recent = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.interest&created_at=gt.${since}&limit=6`);
      if ((recent || []).length >= 5) return json({ error: "Thanks, we already have your details. We'll be in touch." }, 429);
      await rest("preview_events", { method: "POST", body: JSON.stringify({ site_slug: slug, kind: "interest", source, name, phone: phone || null, email: email || null, message: message || null }), headers: { Prefer: "return=minimal" } });

      // the snapped lead becomes Hot in the CRM
      const snaps = await rest(`crm_venue_snaps?select=id,prospect_id&site_slug=eq.${slug}&limit=1`).catch(() => []);
      const pid = snaps?.[0]?.prospect_id;
      if (pid) {
        const p = (await rest(`crm_prospects?select=crm_status,crm_notes&id=eq.${pid}&limit=1`).catch(() => []))?.[0];
        if (p) {
          const today = new Date().toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
          const note = `🔥 ${today}: said "I'd like this website" (${source === "in person" ? "in person" : "on the preview"}). ${[name, phone, email].filter(Boolean).join(" · ")}${message ? ` · "${message}"` : ""}`;
          const upd: Record<string, unknown> = { priority: "A", follow_up_at: new Date().toISOString(), crm_notes: [p.crm_notes, note].filter(Boolean).join("\n") };
          if (["New", "Contacted"].includes(String(p.crm_status))) upd.crm_status = "Replied";
          await rest(`crm_prospects?id=eq.${pid}`, { method: "PATCH", body: JSON.stringify(upd), headers: { Prefer: "return=minimal" } }).catch(() => null);
        }
      }
      return json({ ok: true, for: str(prev.for, 80) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
