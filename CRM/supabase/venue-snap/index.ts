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
// Lets the Résumé Outreach Studio call college_lookup without a Supabase sign-in.
// Read-only: it spends AI tokens and writes nothing. Every other action still needs the admin session.
const COLLEGE_KEY = Deno.env.get("COLLEGE_SNAP_KEY") || "";
const PRODUCTS = ["restaurant", "function", "service", "trade", "painter", "removalist"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-college-key",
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
  const [a, b, c] = await Promise.all([
    rest(`platform_admins?select=user_id&user_id=eq.${id}&limit=1`).catch(() => []),
    rest(`rd_platform_admins?select=user_id&user_id=eq.${id}&limit=1`).catch(() => []),
    rest(`crm_tool_users?select=user_id&user_id=eq.${id}&limit=1`).catch(() => []),
  ]);
  return (a || []).length > 0 || (b || []).length > 0 || (c || []).length > 0;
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
      about: { type: "string", description: "For their website: 2 to 4 plain, factual sentences about the business, from what it says about itself (own website, Instagram/Facebook bio, official listings): what they serve or do, their style, anything they highlight (e.g. locally roasted coffee, family-run since 1998). Only facts you saw; no reviews, ratings or opinions. Empty if nothing found." },
      highlights: { type: "array", items: { type: "string" }, description: "Up to 5 very short facts they publish, e.g. 'Dog friendly', 'Vegan options', 'Outdoor seating', 'Breakfast till 3pm'. Empty if none." },
      hours_text: { type: "string", description: "Opening hours as published (own website, Google listing, door sign in the photo), one line, e.g. 'Mon–Fri 6:30am–3pm, Sat–Sun 7am–2pm'. Empty if not found." },
      about_source: { type: "string", description: "URL of the main page the 'about' facts came from. Empty if none." },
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
5. Also note what the business says about itself (own website "About" page, Instagram/Facebook bio, official listings) and its published opening hours: these go into a sample website for them, so only facts you actually saw, never invented history, awards or reviews.
6. Finish by calling report_venue once. Keep it factual; no sales advice.`;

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


/* ---------- colleges: Marc looking for trainer / assessor work ---------- */
const COLLEGE_REPORT = {
  name: "report_college",
  description: "Report what you found about the college. Always call this exactly once at the end.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "The college's trading name as it presents itself." },
      legal_name: { type: "string", description: "Legal name on training.gov.au if it differs from the trading name. Empty otherwise." },
      rto: { type: "string", description: "RTO / national provider code, digits only. Empty if not found." },
      cricos: { type: "string", description: "CRICOS provider code if they take international students. Empty if none." },
      registration: { type: "string", description: "Registration status from training.gov.au, e.g. 'Current', 'Expired'. Empty if not checked." },
      address: { type: "string", description: "Street address of the campus Marc is asking about." },
      suburb: { type: "string" },
      state: { type: "string", description: "NSW, VIC, QLD, WA, SA, TAS, ACT or NT." },
      phone: { type: "string", description: "Public reception phone, Australian format." },
      email: { type: "string", description: "An email address the college itself publishes (its own contact or careers page). Seen on a page, never guessed or constructed. Empty if not found." },
      email_source: { type: "string", description: "URL of the page where that exact email is published. Required if email is given." },
      website: { type: "string", description: "The college's own website." },
      careers_url: { type: "string", description: "Their jobs / careers / work-with-us page if one exists. Empty otherwise." },
      contact_name: { type: "string", description: "A named person who would handle trainers: Training Manager, Academic Manager, Head of Hospitality or Business, RTO Manager, HR. Only if actually named on a page. Empty otherwise." },
      contact_role: { type: "string", description: "That person's title as published." },
      contact_source: { type: "string", description: "URL of the page naming that person. Required if contact_name is given." },
      delivers_hospitality: { type: "boolean", description: "True only if they are registered for, or advertise, SIT (hospitality or commercial cookery) qualifications." },
      delivers_business: { type: "boolean", description: "True only if they are registered for, or advertise, BSB (business) qualifications." },
      quals: {
        type: "array",
        description: "Hospitality and business qualifications on their scope or advertised, most relevant first, at most 12.",
        items: {
          type: "object",
          properties: {
            code: { type: "string", description: "Qualification code, e.g. SIT40521, BSB50120." },
            title: { type: "string", description: "Qualification title." },
          },
          required: ["code"],
        },
      },
      confidence: { type: "string", enum: ["high", "medium", "low"], description: "How sure you are these details belong to THIS college at THIS location." },
      summary: { type: "string", description: "Two or three plain sentences for Marc: what they deliver, whether they look worth approaching for trainer work, and anything to watch (a chain, several campuses, registration lapsing, no hospitality or business at all)." },
    },
    required: ["name", "confidence", "summary"],
  },
};

const COLLEGE_SYSTEM = `You help Marc Teleki, a Sydney VET trainer and assessor, work out whether a college is worth approaching for teaching work, and who to write to.
Marc delivers and assesses hospitality (SIT: commercial cookery, hospitality, Certificate IV to Advanced Diploma) and business (BSB: Certificate IV, Diploma, Advanced Diploma).
Steps:
1. Read the photo(s) if any: the college name, campus, any phone, web address, RTO or CRICOS code on the signage.
2. Use web_search (and web_fetch if available) to find THIS college: its own website, the campus address, reception phone, and a published email.
3. Look it up on training.gov.au (the national register) for the legal name, the RTO code, the registration status, and above all its scope of registration. Report whether SIT (hospitality) and BSB (business) qualifications are on that scope, and list the relevant ones in quals.
4. Look for a named person who would handle trainers: Training Manager, Academic Manager, Head of Hospitality or Business, RTO Manager, or HR, usually on an About, Our Team, Staff or Careers page. Only report a person actually named on a page, with that page's URL in contact_source.
5. Never guess or construct an email. Only report an email you actually saw on a page, and give that page's URL as email_source. If you can't find one, leave it empty: that is a fine answer.
6. If several colleges share a name, or it has several campuses, use the location given to pick the right one and say so in summary.
7. Finish by calling report_college once. Be factual and blunt: if they deliver nothing in hospitality or business, say so plainly so Marc does not waste a trip.`;

async function lookupCollege(files: { type?: string; data?: string }[], context: string, city: string) {
  const content: unknown[] = [];
  files.forEach((f) => {
    const data = String(f.data || "").replace(/^data:[^,]+,/, "");
    if (data) content.push({ type: "image", source: { type: "base64", media_type: /png|webp/.test(String(f.type)) ? f.type : "image/jpeg", data } });
  });
  content.push({ type: "text", text: (context ? context + "\n" : "") + "Find this college's details and its scope of registration, then call report_college." });

  const search: Record<string, unknown> = {
    type: "web_search_20250305", name: "web_search", max_uses: 8,
    user_location: { type: "approximate", country: "AU", timezone: "Australia/Sydney", region: "New South Wales", ...(city ? { city } : {}) },
  };
  let useFetch = true;
  const messages: any[] = [{ role: "user", content }];

  for (let turn = 0; turn < 5; turn++) {
    const tools = useFetch ? [search, { type: "web_fetch_20250910", name: "web_fetch", max_uses: 5 }, COLLEGE_REPORT] : [search, COLLEGE_REPORT];
    let res = await claude({ model: MODEL, max_tokens: 4000, system: COLLEGE_SYSTEM, tools, messages }, useFetch);
    if (!res.ok && useFetch) {
      useFetch = false;
      res = await claude({ model: MODEL, max_tokens: 4000, system: COLLEGE_SYSTEM, tools: [search, COLLEGE_REPORT], messages }, false);
    }
    if (!res.ok) throw new Error("AI error: " + (res.out?.error?.message || res.status));
    const blocks = res.out.content || [];
    const rep = blocks.find((b: any) => b.type === "tool_use" && b.name === "report_college");
    if (rep) return rep.input;
    messages.push({ role: "assistant", content: blocks });
    if (res.out.stop_reason !== "pause_turn") {
      messages.push({ role: "user", content: [{ type: "text", text: "Now call report_college with what you found (leave unknown fields empty)." }] });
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
  // the model refuses a forced tool_choice: ask normally, nudge at most twice
  const messages: any[] = [{ role: "user", content }];
  for (let i = 0; i < 3; i++) {
    const res = await claude({ model: MODEL, max_tokens: 12000, system: MENU_SYSTEM, tools: [MENU_TOOL], tool_choice: { type: "auto" }, messages }, false);
    if (!res.ok) throw new Error("AI error: " + (res.out?.error?.message || res.status));
    const tool = (res.out.content || []).find((c: any) => c.type === "tool_use" && c.name === "save_menu");
    if (tool?.input?.categories?.length) return tool.input;
    if (tool) break;
    messages.push({ role: "assistant", content: (res.out.content || []).length ? res.out.content : [{ type: "text", text: "(no answer)" }] });
    messages.push({ role: "user", content: [{ type: "text", text: "Please answer now by calling save_menu." }] });
  }
  throw new Error("Couldn't read a menu in those photos. Try closer, straight-on photos.");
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
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    // college_lookup may come from the Résumé Outreach Studio, which has no Supabase session.
    // It reads only: it spends AI tokens and never touches the database.
    const keyed = action === "college_lookup" && COLLEGE_KEY &&
      (req.headers.get("x-college-key") || String(body.key || "")) === COLLEGE_KEY;

    let me = "";
    if (!keyed) {
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
      const user = u.ok ? await u.json() : null;
      if (!user?.id) return json({ error: action === "college_lookup" ? "Wrong key, or no key set." : "Please sign in first." }, 401);
      if (!(await isAdmin(user.id))) return json({ error: `This tool is private. You're signed in as ${user.email || "another account"}: sign out and use your Webescapade admin login.` }, 403);
      me = String(user.email || user.id).toLowerCase();
    }
    const lat = Number(body.lat), lng = Number(body.lng);
    const hasLoc = body.lat != null && body.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);

    if (action === "college_lookup") {
      if (!AK) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);
      const files = Array.isArray(body.files) ? body.files.slice(0, 3) : [];
      const query = str(body.query, 160);
      if (!files.length && !query) return json({ error: "Add a photo, or type the college name or RTO code." }, 400);
      const place = hasLoc ? await reverse(lat, lng) : null;
      const where = str(body.where, 120);
      const ctx = [
        query ? `Marc is asking about: ${query}` : "",
        place ? `Photo taken at about: ${place.address} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)}).` : (hasLoc ? `Photo GPS: ${lat.toFixed(5)}, ${lng.toFixed(5)}.` : ""),
        where ? `Marc says the area is: ${where}.` : "",
        !place && !where && !query ? "Location unknown: somewhere in Australia, most likely Sydney NSW." : "",
      ].filter(Boolean).join("\n");
      const c = await lookupCollege(files, ctx, where || place?.suburb || "");
      const out: Record<string, unknown> = {};
      for (const k of ["name", "legal_name", "rto", "cricos", "registration", "address", "suburb", "state",
                       "phone", "email", "email_source", "website", "careers_url",
                       "contact_name", "contact_role", "contact_source", "confidence", "summary"]) {
        out[k] = str((c as any)?.[k], k === "summary" ? 700 : 300);
      }
      out.rto = String(out.rto || "").replace(/\D/g, "");
      out.cricos = String(out.cricos || "").toUpperCase();
      out.state = ["NSW","VIC","QLD","WA","SA","TAS","ACT","NT"].includes(String(out.state).toUpperCase()) ? String(out.state).toUpperCase() : "";
      out.email = String(out.email || "").toLowerCase().replace(/^mailto:/, "");
      // an email without the page it was published on is dropped, same rule as venues
      if (!EMAIL_RE.test(String(out.email)) || !/^https?:\/\//i.test(String(out.email_source))) { out.email = ""; out.email_source = ""; }
      if (!/^https?:\/\//i.test(String(out.contact_source))) { out.contact_name = ""; out.contact_role = ""; out.contact_source = ""; }
      out.delivers_hospitality = !!(c as any)?.delivers_hospitality;
      out.delivers_business = !!(c as any)?.delivers_business;
      const quals = Array.isArray((c as any)?.quals) ? (c as any).quals : [];
      out.quals = quals.slice(0, 12).map((q: any) => ({ code: str(q?.code, 20).toUpperCase(), title: str(q?.title, 140) })).filter((q: any) => q.code);
      if (!out.suburb && place?.suburb) out.suburb = place.suburb;
      if (!out.address && place?.address) out.address = place.address;
      out.ok = true;
      return json(out);
    }

    if (action === "recent") {
      const snaps = await rest("crm_venue_snaps?select=id,created_at,business,venue_type,suburb,phone,website,email,product,status,prospect_id,demo_slug,site_slug&order=created_at.desc&limit=30");
      return json({ snaps });
    }

    if (action === "check") return json(await checks(body.venue || {}));

    if (action === "lookup") {
      if (!AK) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);
      const files = Array.isArray(body.files) ? body.files.slice(0, 3) : [];
      const named = str(body.business, 120);
      if (!files.length && !named) return json({ error: "Take or add a photo first." }, 400);
      const place = hasLoc ? await reverse(lat, lng) : null;
      const where = str(body.where, 120);
      const note = str(body.note, 300);
      const ctx = [
        place ? `Photo taken at about: ${place.address} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)}).` : (hasLoc ? `Photo GPS: ${lat.toFixed(5)}, ${lng.toFixed(5)}.` : ""),
        where ? `Marc says the area is: ${where}.` : "",
        !place && !where ? "Location unknown: somewhere in Australia, most likely NSW." : "",
        note ? `Marc's note: ${note}` : "",
        named ? `The business is: ${named}${where ? " in " + where : ""}. Find its details and what it says about itself.` : "",
      ].filter(Boolean).join("\n");
      const v = await lookupVenue(files, ctx, where || place?.suburb || "");
      const venue: Record<string, string> = {};
      for (const k of ["business", "venue_type", "product", "address", "suburb", "phone", "website", "email", "email_source", "instagram", "booking_now", "confidence", "summary", "about", "hours_text", "about_source"]) {
        venue[k] = str(v?.[k], k === "summary" ? 600 : k === "about" ? 900 : 300);
      }
      venue.highlights = (Array.isArray(v?.highlights) ? v.highlights : []).map((x: unknown) => str(x, 40)).filter(Boolean).slice(0, 5).join(" · ");
      if (!/^https?:\/\//i.test(venue.about_source)) venue.about_source = "";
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

