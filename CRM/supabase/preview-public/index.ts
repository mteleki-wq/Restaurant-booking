// Webescapade — what Snap a venue website previews send back (public, no sign-in).
//   { action:"view", slug }     -> counts one open of the preview (the page skips Marc's own browser)
//   { action:"interest", slug, name, phone?, email?, message?, source? ("online" | "in person"), website? (honeypot) }
//     -> saves the owner's "I'd like this website", marks the snapped lead Hot in the CRM (priority A,
//        status Replied, a note and a follow-up date). If the venue isn't a lead yet and they gave an email, a new
//        lead is made from their details; with a phone only, they go on the Snap a venue call list.
//        When it comes from the preview online (not "in person" with Marc), Marc gets an email alert. Nothing goes to the owner.
//   { action:"estimate", slug, summary } -> the owner tried the function estimate (what they picked and the price range);
//     the first try each day is noted on the lead, with a follow-up date the next day (if none is set)
//   { action:"video", slug } -> the owner opened the "how your preview works" video; the first watch is noted on the lead
//     (follow-up the next day if none is set)
//   The first open of a preview is noted on the venue's lead too, with a follow-up date 2 days later (if none is set).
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
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const MARC = "marc@webescapade.com";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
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
async function addNote(pid: string, note: string, followDays = 0) {
  const p = (await rest(`crm_prospects?select=crm_notes,crm_status,follow_up_at&id=eq.${pid}&limit=1`))?.[0];
  if (!p) return;
  const upd: Record<string, unknown> = { crm_updated_at: new Date().toISOString() };
  // a follow-up date so the lead comes up under "Follow-up due" — only if none is set and it isn't closed
  if (followDays && !p.follow_up_at && !["Won", "Lost"].includes(String(p.crm_status))) {
    upd.follow_up_at = new Date(Date.now() + followDays * 864e5).toISOString();
    const d = new Date(upd.follow_up_at as string).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short" });
    note += ` Follow-up set for ${d}.`;
  }
  upd.crm_notes = [p.crm_notes, note].filter(Boolean).join("\n");
  await rest(`crm_prospects?id=eq.${pid}`, { method: "PATCH", body: JSON.stringify(upd), headers: { Prefer: "return=minimal" } });
}
// Marc's alert when an owner says "I'd like this website" on the preview
async function alertMarc(v: { venue: string; fn: boolean; slug: string; name: string; phone: string; email: string; message: string; lead: boolean }) {
  if (!RESEND) return;
  const when = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });
  const row = (k: string, x: string, href = "") => x ? `<tr><td style="padding:3px 14px 3px 0;color:#777;vertical-align:top">${k}</td><td>${href ? `<a href="${esc(href)}">${esc(x)}</a>` : esc(x)}</td></tr>` : "";
  const crm = `https://webescapade.com/CRM/venue-crm.html?prod=${v.fn ? "function" : "restaurant"}`;
  const html = `<div style="font:15px/1.6 Arial,sans-serif;color:#1d1b2e;max-width:520px">
    <p style="font:bold 12px Arial;letter-spacing:2px;color:#d9480f;margin:0 0 6px">🔥 SAID YES TO THEIR WEBSITE PREVIEW</p>
    <h2 style="margin:0 0 14px;font:bold 22px Arial">${esc(v.venue)}</h2>
    <table style="font-size:14px;border-collapse:collapse">${row("Name", v.name)}${row("Phone", v.phone, v.phone ? "tel:" + v.phone.replace(/[^\d+]/g, "") : "")}${row("Email", v.email, v.email ? "mailto:" + v.email : "")}${row("Message", v.message)}${row("Preview", "webescapade.com/sites/?s=" + v.slug, "https://webescapade.com/sites/?s=" + v.slug)}${row("When", when)}</table>
    <p style="margin:14px 0 0;font-size:14px">${v.lead ? "Their lead is now hot in the CRM (priority A, status Replied, follow-up today)." : "They weren't in the CRM yet, so check the Snap a venue call list."}</p>
    <p style="margin:18px 0 0">${v.phone ? `<a href="tel:${esc(v.phone.replace(/[^\d+]/g, ""))}" style="background:#d9480f;color:#fff;padding:11px 20px;border-radius:999px;text-decoration:none;font-weight:bold">Call ${esc(v.name || "them")}</a> &nbsp;` : ""}<a href="${crm}" style="color:#6d5cf0;font-weight:bold">Open the CRM</a></p>
    <p style="color:#888;font-size:12px">Sent automatically by Snap a venue. Nothing was sent to the owner.</p></div>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `Webescapade Snap a venue <${FROM}>`, to: MARC, ...(v.email ? { reply_to: v.email } : {}), subject: `🔥 ${v.venue} said yes to their website preview`, html }) });
  if (!r.ok) console.error("[preview-public] alert", r.status, (await r.text()).slice(0, 200));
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
        if (pid) await addNote(pid, `👀 ${today()}: opened the website preview for the first time (webescapade.com/sites/?s=${slug}).`, 2).catch(() => null);
      }
      return json({ ok: true });
    }

    if (action === "video") { // the owner opened the "how your preview works" video (webescapade.com/v/)
      const recent = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.video&created_at=gt.${since}&limit=21`);
      if ((recent || []).length >= 20) return json({ ok: true });
      const before = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.video&limit=1`);
      await rest("preview_events", { method: "POST", body: JSON.stringify({ site_slug: slug, kind: "video", source: "online" }), headers: { Prefer: "return=minimal" } });
      if (!(before || []).length) { // the first watch: note it on the lead, with a follow-up tomorrow if none is set
        const pid = await leadFor(slug);
        if (pid) await addNote(pid, `▶ ${today()}: watched the “how your preview works” video (webescapade.com/sites/?s=${slug}).`, 1).catch(() => null);
      }
      return json({ ok: true });
    }

    if (action === "estimate") { // the owner tried the function estimate on their preview
      const summary = str(body.summary, 400);
      if (!summary) return json({ ok: true });
      const recent = await rest(`preview_events?select=id&site_slug=eq.${slug}&kind=eq.estimate&created_at=gt.${since}&limit=21`);
      if ((recent || []).length >= 20) return json({ ok: true });
      const syd = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });
      const prevTry = (await rest(`preview_events?select=created_at&site_slug=eq.${slug}&kind=eq.estimate&order=created_at.desc&limit=1`).catch(() => []))?.[0];
      const todays = prevTry && syd(new Date(prevTry.created_at)) === syd(new Date()) ? [prevTry] : [];
      await rest("preview_events", { method: "POST", body: JSON.stringify({ site_slug: slug, kind: "estimate", source: "online", message: summary }), headers: { Prefer: "return=minimal" } });
      if (!(todays || []).length) { // first try today: note it on the lead, with a follow-up tomorrow if none is set
        const pid = await leadFor(slug);
        if (pid) await addNote(pid, `🧮 ${today()}: tried the instant estimate on their website preview: ${summary}.`, 1).catch(() => null);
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
      if (source === "online") await alertMarc({ venue, fn: prod === "function", slug, name, phone, email, message, lead: !!pid }).catch((e) => console.error("[preview-public] alert", e));
      return json({ ok: true, for: str(prev.for, 80) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
