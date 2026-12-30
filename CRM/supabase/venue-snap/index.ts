// Webescapade — Snap a venue (Marc's private tool, CRM/venue-snap.html).
// Take a photo of a restaurant / business front; the AI reads the sign, searches the
// web for the business's own details, and Marc saves it as a New lead.
//
// POST (signed-in Supabase session; the user must be in platform_admins or rd_platform_admins):
//   { action:"lookup", files:[{type,data(base64)}], lat?, lng?, where?, note? }
//     -> { venue:{...}, place:{suburb,address}, existing:[...], opted_out:bool }
//   { action:"save", venue:{...}, product, priority, notes, lat?, lng? }
//     -> { ok, added_to_crm, already_in_crm, prospect_id, snap_id }
//   { action:"recent" } -> { snaps:[...] }
//   { action:"make_demo", name, files:[menu photos], snap_id? } -> { slug, name, items, skipped, tables:[{label,token}] }
//     Makes a demo restaurant (sample payments only) with their own menu, via rd_demo_create_from_menu.
// Never sends email. Only keeps an email the business itself publishes (with its source page).
// Secrets: ANTHROPIC_API_KEY. Optional: VENUE_SNAP_MODEL.

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AK = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = Deno.env.get("VENUE_SNAP_MODEL") || "claude-sonnet-5-5";
const PRODUCTS = ["restaurant", "function", "service", "trade", "painter", "removalist"];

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

async function isAdmin(uid: string) {
  const id = encodeURIComponent(uid);
  const [a, b] = await Promise.all([
    rest(`platform_admins?select=user_id&user_id=eq.${id}&limit=1`).catch(() => []),
    rest(`rd_platform_admins?select=user_id&user_id=eq.${id}&limit=1`).catch(() => []),
  ]);
  return (a || []).length > 0 || (b || []).length > 0;
}

/* ---------- where was the photo taken (OpenStreetMap, free) ---------- */
async function reverse(lat: number, lng: number) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`,
      { headers: { "User-Agent": "Webescapade-VenueSnap/1.0 (+https://webescapade.com)", "Accept-Language": "en-AU" } });
    if (!r.ok) return null;
    const d = await r.json();
    const a = d.address || {};
    const suburb = a.suburb || a.town || a.city_district || a.village || a.city || "";
    const street = [a.house_number, a.road].filter(Boolean).join(" ");
    return { suburb, address: [d.name && d.name !== a.road ? d.name : "", street, suburb, a.state, a.postcode].filter(Boolean).join(", ") };
  } catch (_) { return null; }
}

/* ---------- the AI ---------- */
const REPORT = {
  name: "report_venue",
  description: "Report what you found about the business in the photo. Always call this exactly once at the end.",
  input_schema: {
    type: "object",
    properties: {
      business: { type: "string", description: "Business name as on the sign / its own website." },
      venue_type: { type: "string", description: "Short type, e.g. 'Italian restaurant', 'Café', 'Wine bar', 'Function venue', 'Hair salon', 'Plumber'." },
      product: { type: "string", enum: PRODUCTS, description: "Best Webescapade fit: restaurant (restaurants, cafés, bars, takeaway), function (function/wedding/event venues), service (salons, spas, clinics, appointment businesses), trade (plumbers, electricians, builders), painter, removalist." },
      address: { type: "string", description: "Street address if found." },
      suburb: { type: "string" },
      phone: { type: "string", description: "Public business phone, Australian format." },
      website: { type: "string", description: "The business's own website URL (not a directory). Empty if none." },
      email: { type: "string", description: "An email address the business itself publishes (own website contact page, its official Destination/Visit NSW listing, OpenTable, its Facebook page). Must be seen on a page, never guessed or constructed (no 'info@domain' guesses). Empty if not found." },
      email_source: { type: "string", description: "URL of the page where that exact email is published. Required if email is given." },
      instagram: { type: "string", description: "Instagram handle or URL if found." },
      booking_now: { type: "string", description: "How they take orders/bookings today if seen (e.g. 'OpenTable', 'phone only', 'Uber Eats', 'QR ordering'). Empty if unknown." },
      confidence: { type: "string", enum: ["high", "medium", "low"], description: "How sure you are the details belong to THIS business at THIS location." },
      summary: { type: "string", description: "One or two plain sentences for Marc: what the place is and anything to watch (a chain, closed, several businesses share the name)." },
    },
    required: ["business", "product", "confidence", "summary"],
  },
};

const SYSTEM = `You help Marc, who sells websites and online ordering/booking systems to small Australian businesses, turn a photo of a shopfront into a sales lead.
Steps:
1. Read the photo(s): business name, any phone, web address, Instagram handle, opening hours, what kind of business it is.
2. Use web_search (and web_fetch if available) to find THIS business at THIS location: its own website, phone, address, and an email address the business itself publishes. Prefer the contact page of its own website; official listings (Destination/Visit NSW, OpenTable, its Facebook page) are fine.
3. Never guess or construct an email. Only report an email you actually saw on a page, and give that page's URL as email_source. If you can't find one, leave email empty: that is a fine answer.
4. If several businesses share the name, use the location given to pick the right one, and say so in summary. If it looks like a big chain or franchise, say so.
5. Finish by calling report_venue once. Keep it factual; no sales advice.`;

async function claude(body: Record<string, unknown>, beta: boolean) {
  const headers: Record<string, string> = { "x-api-key": AK, "anthropic-version": "2023-06-01", "Content-Type": "application/json" };
  if (beta) headers["anthropic-beta"] = "web-fetch-2025-09-10";
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, out };
}

async function lookupVenue(files: { type?: string; data?: string }[], context: string, city: string) {
  const content: unknown[] = [];
  files.forEach((f) => {
    const data = String(f.data || "").replace(/^data:[^,]+,/, "");
    if (data) content.push({ type: "image", source: { type: "base64", media_type: /png|webp/.test(String(f.type)) ? f.type : "image/jpeg", data } });
  });
  content.push({ type: "text", text: (context ? context + "\n" : "") + "Find this business's details, then call report_venue." });

  const search: Record<string, unknown> = {
    type: "web_search_20250305", name: "web_search", max_uses: 6,
    user_location: { type: "approximate", country: "AU", timezone: "Australia/Sydney", region: "New South Wales", ...(city ? { city } : {}) },
  };
  let useFetch = true;
  const messages: any[] = [{ role: "user", content }];

  for (let turn = 0; turn < 5; turn++) {
    const tools = useFetch ? [search, { type: "web_fetch_20250910", name: "web_fetch", max_uses: 4 }, REPORT] : [search, REPORT];
    let res = await claude({ model: MODEL, max_tokens: 4000, system: SYSTEM, tools, messages }, useFetch);
    if (!res.ok && useFetch) { // web_fetch not available on this account: carry on with search only
      useFetch = false;
      res = await claude({ model: MODEL, max_tokens: 4000, system: SYSTEM, tools: [search, REPORT], messages }, false);
    }
    if (!res.ok) throw new Error("AI error: " + (res.out?.error?.message || res.status));
    const blocks = res.out.content || [];
    const rep = blocks.find((b: any) => b.type === "tool_use" && b.name === "report_venue");
    if (rep) return rep.input;
    messages.push({ role: "assistant", content: blocks });
    if (res.out.stop_reason !== "pause_turn") {
      messages.push({ role: "user", content: [{ type: "text", text: "Now call report_venue with what you found (leave unknown fields empty)." }] });
    }
  }
  throw new Error("The AI couldn't finish. Try again, or add a clearer photo of the sign.");
}


/* ---------- menu -> demo restaurant ---------- */
const MENU_TOOL = {
  name: "save_menu",
  description: "Return the dishes and drinks readable on the menu, in printed order.",
  input_schema: {
    type: "object",
    properties: {
      categories: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string", description: "Section heading as printed (Entrées, Mains, Drinks…). 'Menu' if there are no headings." },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", description: "Dish name as printed, in normal Title/Sentence case (not ALL CAPS)." },
                  desc: { type: "string", description: "Description as printed, sentence case. Empty if none. No price in here." },
                  price: { type: "string", description: "Main price as printed, e.g. \"$24\" or \"$18.50\". If several (glass/bottle, small/large), the first one. Empty if none." },
                },
                required: ["name", "price"],
              },
            },
          },
          required: ["title", "items"],
        },
      },
    },
    required: ["categories"],
  },
};
const MENU_SYSTEM = `You transcribe photos of restaurant and café menus (including menus photographed through a window, chalk boards and takeaway flyers) into structured data.
Copy names, descriptions and prices exactly as printed; never invent dishes or prices. Keep printed order; several photos are pages of the same menu.
Prices keep the $ sign ("24" -> "$24"). Skip opening hours, addresses and decoration. If a word is unreadable, give your best reading.`;

async function readMenu(files: { type?: string; data?: string }[]) {
  const content: unknown[] = [];
  files.forEach((f, i) => {
    const data = String(f.data || "").replace(/^data:[^,]+,/, "");
    if (!data) return;
    content.push({ type: "text", text: `Page ${i + 1}:` });
    content.push({ type: "image", source: { type: "base64", media_type: /png|webp/.test(String(f.type)) ? f.type : "image/jpeg", data } });
  });
  content.push({ type: "text", text: "Transcribe this menu by calling save_menu." });
  const res = await claude({ model: MODEL, max_tokens: 12000, system: MENU_SYSTEM, tools: [MENU_TOOL], tool_choice: { type: "tool", name: "save_menu" }, messages: [{ role: "user", content }] }, false);
  if (!res.ok) throw new Error("AI error: " + (res.out?.error?.message || res.status));
  const tool = (res.out.content || []).find((c: any) => c.type === "tool_use");
  if (!tool?.input?.categories?.length) throw new Error("Couldn't read a menu in those photos. Try closer, straight-on photos.");
  return tool.input;
}

async function rpc(fn: string, args: Record<string, unknown>) {
  return await rest(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
}

/* ---------- checks against the CRM ---------- */
async function checks(v: { business?: string; email?: string }) {
  const email = str(v.email, 200).toLowerCase();
  const existing: any[] = [];
  const seen = new Set<string>();
  const add = (rows: any[]) => (rows || []).forEach((r) => { if (!seen.has(r.id)) { seen.add(r.id); existing.push(r); } });
  const cols = "select=id,restaurant,email,suburb,crm_status,product&limit=5";
  if (EMAIL_RE.test(email)) add(await rest(`crm_prospects?${cols}&email_normalized=eq.${encodeURIComponent(email)}`));
  const name = str(v.business, 80).replace(/[%*,()."']/g, " ").replace(/\s+/g, " ").trim();
  if (name.length >= 3) add(await rest(`crm_prospects?${cols}&restaurant=ilike.${encodeURIComponent("*" + name + "*")}`));
  let opted_out = false;
  if (EMAIL_RE.test(email)) opted_out = ((await rest(`email_optouts?select=id&email=ilike.${encodeURIComponent(email)}&limit=1`)) || []).length > 0;
  return { existing, opted_out };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
    const user = u.ok ? await u.json() : null;
    if (!user?.id) return json({ error: "Please sign in first." }, 401);
    if (!(await isAdmin(user.id))) return json({ error: "This tool is private." }, 403);
    const me = String(user.email || user.id).toLowerCase();

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    const lat = Number(body.lat), lng = Number(body.lng);
    const hasLoc = body.lat != null && body.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);

    if (action === "recent") {
      const snaps = await rest("crm_venue_snaps?select=id,created_at,business,venue_type,suburb,phone,website,email,product,status,prospect_id,demo_slug,site_slug&order=created_at.desc&limit=30");
      return json({ snaps });
    }

    if (action === "check") return json(await checks(body.venue || {}));

    if (action === "lookup") {
      if (!AK) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);
      const files = Array.isArray(body.files) ? body.files.slice(0, 3) : [];
      if (!files.length) return json({ error: "Take or add a photo first." }, 400);
      const place = hasLoc ? await reverse(lat, lng) : null;
      const where = str(body.where, 120);
      const note = str(body.note, 300);
      const ctx = [
        place ? `Photo taken at about: ${place.address} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)}).` : (hasLoc ? `Photo GPS: ${lat.toFixed(5)}, ${lng.toFixed(5)}.` : ""),
        where ? `Marc says the area is: ${where}.` : "",
        !place && !where ? "Location unknown: somewhere in Australia, most likely NSW." : "",
        note ? `Marc's note: ${note}` : "",
      ].filter(Boolean).join("\n");
      const v = await lookupVenue(files, ctx, where || place?.suburb || "");
      const venue: Record<string, string> = {};
      for (const k of ["business", "venue_type", "product", "address", "suburb", "phone", "website", "email", "email_source", "instagram", "booking_now", "confidence", "summary"]) {
        venue[k] = str(v?.[k], k === "summary" ? 600 : 300);
      }
      venue.email = venue.email.toLowerCase().replace(/^mailto:/, "");
      // an email without the page it was published on is dropped
      if (!EMAIL_RE.test(venue.email) || !/^https?:\/\//i.test(venue.email_source)) { venue.email = ""; venue.email_source = ""; }
      if (!PRODUCTS.includes(venue.product)) venue.product = "restaurant";
      if (!venue.suburb && place?.suburb) venue.suburb = place.suburb;
      if (!venue.address && place?.address) venue.address = place.address;
      const c = await checks(venue);
      return json({ venue, place, ...c });
    }

    if (action === "save") {
      const v = body.venue || {};
      const business = str(v.business, 160);
      if (!business) return json({ error: "Add the business name." }, 400);
      const email = str(v.email, 200).toLowerCase();
      const product = PRODUCTS.includes(body.product) ? body.product : "restaurant";
      const priority = body.priority === "A" ? "A" : "B";
      const notes = str(body.notes, 800);
      const today = new Date().toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
      const emailSource = str(v.email_source, 400);
      const hasEmail = EMAIL_RE.test(email);
      const c = await checks({ business, email });
      if (c.opted_out) return json({ error: "That email has unsubscribed before, so it can't be added." }, 409);
      const dupe = hasEmail ? c.existing.find((r) => String(r.email || "").toLowerCase() === email) : null;

      let prospect_id: string | null = dupe ? dupe.id : null;
      let added = false;
      if (hasEmail && !dupe) {
        const crmNotes = [
          `Snapped on ${today}${v.address ? " at " + str(v.address, 200) : ""}.`,
          emailSource ? `Email published at ${emailSource}` : "Email typed in by Marc.",
          v.booking_now ? `Takes orders/bookings now via: ${str(v.booking_now, 160)}.` : "",
          v.instagram ? `Instagram: ${str(v.instagram, 120)}` : "",
        ].filter(Boolean).join(" ");
        const row = await rest("crm_prospects", {
          method: "POST",
          body: JSON.stringify({
            name: "Team", restaurant: business, email, phone: str(v.phone, 60), website: str(v.website, 300) || null,
            suburb: str(v.suburb, 80) || null, venue_type: str(v.venue_type, 80) || null, priority,
            source: `Snap a venue · ${today}`, why_it_fits: notes || str(v.summary, 400) || null,
            source_url: emailSource || str(v.website, 300) || null, crm_status: "New", crm_notes: crmNotes,
            import_file_name: "Snap a venue", product, product_interests: [],
          }),
        });
        prospect_id = row?.[0]?.id || null;
        added = true;
      }
      const snap = await rest("crm_venue_snaps", {
        method: "POST",
        body: JSON.stringify({
          created_by: me, business, venue_type: str(v.venue_type, 80) || null, address: str(v.address, 200) || null,
          suburb: str(v.suburb, 80) || null, phone: str(v.phone, 60) || null, website: str(v.website, 300) || null,
          email: hasEmail ? email : null, email_source: emailSource || null, instagram: str(v.instagram, 120) || null,
          product, priority, notes: notes || null, lat: hasLoc ? lat : null, lng: hasLoc ? lng : null,
          ai_summary: str(v.summary, 600) || null, prospect_id,
          status: added ? "added_to_crm" : (dupe ? "already_in_crm" : "call_list"),
        }),
      });
      return json({ ok: true, added_to_crm: added, already_in_crm: !!dupe, prospect_id, snap_id: snap?.[0]?.id });
    }


    if (action === "make_demo") {
      if (!AK) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);
      const name = str(body.name, 80);
      if (!name) return json({ error: "Add the restaurant's name." }, 400);
      const files = Array.isArray(body.files) ? body.files.slice(0, 6) : [];
      if (!files.length) return json({ error: "Take a photo of their menu first." }, 400);
      const menu = await readMenu(files);
      const d = await rpc("rd_demo_create_from_menu", { p_name: name, p_menu: menu });
      const snapId = str(body.snap_id, 60);
      if (/^[0-9a-f-]{36}$/i.test(snapId)) {
        await rest(`crm_venue_snaps?id=eq.${snapId}`, { method: "PATCH", body: JSON.stringify({ demo_slug: d.slug }) }).catch(() => null);
      }
      return json({ ok: true, ...d });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
