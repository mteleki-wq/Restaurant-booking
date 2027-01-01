// Webescapade — what Snap a venue website previews send back (public, no sign-in).
//   { action:"view", slug }     -> counts one open of the preview (the page skips Marc's own browser)
//   { action:"interest", slug, name, phone?, email?, message?, source? ("online" | "in person"), website? (honeypot) }
//     -> saves the owner's "I'd like this website", marks the snapped lead Hot in the CRM (priority A,
//        status Replied, a note and a follow-up date). If the venue isn't a lead yet and they gave an email, a new
//        lead is made from their details; with a phone only, they go on the Snap a venue call list. Never sends email.
//   The first open of a preview is noted on the venue's lead too.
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

const today = () => new Date().toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
// the venue's lead in the CRM: from its snap, then by the email someone gave on this preview (or now)
async function leadFor(slug: string, email = ""): Promise<string | null> {
  const snap = (await rest(`crm_venue_snaps?select=prospect_id&site_slug=eq.${slug}&prospect_id=not.is.null&limit=1`).catch(() => []))?.[0];
  if (snap?.prospect_id) return snap.prospect_id;
  const emails = new Set<string>();
  if (EMAIL_RE.test(email)) emails.add(email.toLowerCase());
  for (const e of (await rest(`preview_events?select=email&site_slug=eq.${slug}&kind=eq.interest&email=not.is.null&order=created_at.desc&limit=5`).catch(() => [])) || []) if (EMAIL_RE.test(e.email)) emails.add(String(e.email).toLowerCase());
  for (const e of emails) {
    const p = (await rest(`crm_prospects?select=id&email=ilike.${encodeURIComponent(e)}&limit=1`).catch(() => []))?.[0];
    if (p?.id) return p.id;
  }
  return null;
}
async function addNote(pid: string, note: string) {
  const p = (await rest(`crm_prospects?select=crm_notes&id=eq.${pid}&limit=1`))?.[0];
  if (!p) return;
  await rest(`crm_prospects?id=eq.${pid}`, { method: "PATCH", body: JSON.stringify({ crm_notes: [p.crm_notes, note].filter(Boolean).join("\n"), crm_updated_at: new Date().toISOString() }), headers: { Prefer: "return=minimal" } });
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
    const biz = rows?.[0]?.published?.settings?.biz || {};
    if (!prev) return json({ error: "Not a preview website." }, 404);
    const since = new Date(Date.now() - 3600e3).toISOString();

    if (action === "view") {
      const recent = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.view&created_at=gt.${since}&limit=60`);
      if ((recent || []).length >= 60) return json({ ok: true }); // a flood: stop counting for the hour
      const before = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.view&limit=1`);
      await rest("preview_events", { method: "POST", body: JSON.stringify({ site_slug: slug, kind: "view", source: "online" }), headers: { Prefer: "return=minimal" } });
      if (!(before || []).length) { // the very first open: note it on the venue's lead
        const pid = await leadFor(slug);
        if (pid) await addNote(pid, `👀 ${today()}: opened the website preview for the first time (webescapade.com/sites/?s=${slug}).`).catch(() => null);
      }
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

      // into the CRM: the venue's lead becomes Hot, or a new lead is made from their details
      const venue = str(prev.for, 120) || slug;
      const prod = prev.kind === "function" ? "function" : "restaurant";
      const note = `🔥 ${today()}: said "I'd like this website" (${source === "in person" ? "in person" : "on the preview"}, webescapade.com/sites/?s=${slug}). ${[name, phone, email].filter(Boolean).join(" · ")}${message ? ` · "${message}"` : ""}`;
      const snap = (await rest(`crm_venue_snaps?select=id,prospect_id,notes&site_slug=eq.${slug}&limit=1`).catch(() => []))?.[0];
      let pid: string | null = await leadFor(slug, email);
      if (pid) {
        const p = (await rest(`crm_prospects?select=crm_status,crm_notes,phone&id=eq.${pid}&limit=1`).catch(() => []))?.[0];
        if (p) {
          const upd: Record<string, unknown> = { priority: "A", follow_up_at: new Date().toISOString(), crm_updated_at: new Date().toISOString(), crm_notes: [p.crm_notes, note].filter(Boolean).join("\n") };
          if (["New", "Contacted"].includes(String(p.crm_status))) upd.crm_status = "Replied";
          if (!p.phone && phone) upd.phone = phone;
          await rest(`crm_prospects?id=eq.${pid}`, { method: "PATCH", body: JSON.stringify(upd), headers: { Prefer: "return=minimal" } }).catch(() => null);
        }
      } else if (EMAIL_RE.test(email)) {
        // they gave their details and asked to hear from Webescapade: a new lead
        const row = await rest("crm_prospects", { method: "POST", body: JSON.stringify({
          name, restaurant: venue, email, phone: phone || "", suburb: str(biz.suburb, 80) || null, priority: "A",
          source: `Website preview: I'd like this website · ${today()}`, crm_status: "Replied", crm_notes: note,
          follow_up_at: new Date().toISOString(), import_file_name: "Snap a venue", product: prod,
          source_url: `https://webescapade.com/sites/?s=${slug}`, why_it_fits: message || null,
        }) }).catch(() => null);
        pid = row?.[0]?.id || null;
      } else if (!snap) {
        // phone only and never snapped: put them on the Snap a venue call list
        await rest("crm_venue_snaps", { method: "POST", body: JSON.stringify({
          created_by: "website preview", business: venue, suburb: str(biz.suburb, 80) || null, phone: phone || null,
          product: prod, priority: "A", notes: note, status: "call_list", site_slug: slug,
        }), headers: { Prefer: "return=minimal" } }).catch(() => null);
      }
      if (snap) {
        const upd: Record<string, unknown> = { notes: [snap.notes, note].filter(Boolean).join("\n") };
        if (pid && !snap.prospect_id) upd.prospect_id = pid;
        await rest(`crm_venue_snaps?id=eq.${snap.id}`, { method: "PATCH", body: JSON.stringify(upd), headers: { Prefer: "return=minimal" } }).catch(() => null);
      }
      return json({ ok: true, for: str(prev.for, 80) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
