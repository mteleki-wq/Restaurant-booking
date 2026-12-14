// Webescapade — Menu Snap (Marc's private tool, builder/menu-snap.html).
// POST { files:[{ type:"image/jpeg"|"image/png"|"image/webp"|"application/pdf", data:<base64> }], kind:"menu"|"prices", hint?:string }
// Returns { business, categories:[{ title, items:[{ name, desc, price, price_note }] }], notes }
// Only the e-mails in MENU_SNAP_EMAILS (default Marc's) may use it.
// Secrets: ANTHROPIC_API_KEY. Optional: MENU_SNAP_MODEL, MENU_SNAP_EMAILS.

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AK = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = Deno.env.get("MENU_SNAP_MODEL") || "claude-sonnet-5-5";
const ALLOWED = (Deno.env.get("MENU_SNAP_EMAILS") || "mteleki@gmail.com,marc@webescapade.com")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const ITEM = {
  type: "object",
  properties: {
    name: { type: "string", description: "Dish / product name exactly as printed, in normal Title or Sentence case (not ALL CAPS)." },
    desc: { type: "string", description: "Description / ingredients as printed, sentence case. Empty if none. Never put a price in here." },
    price: { type: "string", description: "The main price as printed, e.g. \"$24\", \"$18.50\", \"MP\" (market price), \"POA\". If several prices (glass/bottle, small/large), put the LAST/largest here. Empty if none printed." },
    price_note: { type: "string", description: "Only when there are several prices: short note like \"Glass $14 · Bottle $60\" or \"Small $12 · Large $18\". Otherwise empty." },
  },
  required: ["name", "price"],
};
const TOOL = {
  name: "save_menu",
  description: "Return everything readable on the menu / price list, in printed order.",
  input_schema: {
    type: "object",
    properties: {
      business: { type: "string", description: "Business name if printed, else empty." },
      categories: {
        type: "array",
        items: {
          type: "object",
          properties: { title: { type: "string", description: "Section heading as printed (e.g. Entrées, Mains, Desserts, Coffee). If the menu has no headings, use \"Menu\"." }, items: { type: "array", items: ITEM } },
          required: ["title", "items"],
        },
      },
      notes: { type: "string", description: "Anything you could not read clearly, or footer text (surcharges, allergy notes). Plain English, short." },
    },
    required: ["categories"],
  },
};

const SYSTEM = `You transcribe photos of restaurant menus, café boards and product price lists into structured data.
Rules:
- Copy names, descriptions and prices exactly as printed. Do not invent, translate or "improve" anything.
- Fix only obvious photo glitches (a letter cut off at the edge, a smudge) when you are sure.
- Keep printed order. Several photos are pages of the same menu, in order; merge a section that continues across photos.
- Prices: keep the $ sign; if the menu prints plain numbers like "24" or "24.5", write "$24" or "$24.50". Add-ons ("add chicken +$6") go in the description.
- Dietary codes (V, VG, GF, DF) stay at the end of the description, e.g. "… (V, GF)".
- Skip page titles, opening hours, addresses and decoration. Put surcharge / allergy footers in notes, not as items.
- If something is unreadable, write your best reading and mention it in notes.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
    const user = u.ok ? await u.json() : null;
    if (!user?.email) return json({ error: "Please sign in first." }, 401);
    if (!ALLOWED.includes(String(user.email).toLowerCase())) return json({ error: "This tool is private." }, 403);
    if (!AK) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);

    const body = await req.json().catch(() => ({}));
    const files = Array.isArray(body.files) ? body.files.slice(0, 10) : [];
    if (!files.length) return json({ error: "Add at least one photo." }, 400);
    const kind = body.kind === "prices" ? "product price list" : "restaurant / café menu";
    const hint = String(body.hint || "").slice(0, 300);

    const content: unknown[] = [];
    files.forEach((f: { type?: string; data?: string }, i: number) => {
      const type = String(f.type || "");
      const data = String(f.data || "").replace(/^data:[^,]+,/, "");
      if (!data) return;
      content.push({ type: "text", text: `Page ${i + 1}:` });
      if (type === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
      else content.push({ type: "image", source: { type: "base64", media_type: /png|webp|gif/.test(type) ? type : "image/jpeg", data } });
    });
    content.push({ type: "text", text: `This is a ${kind}.${hint ? " Note from Marc: " + hint : ""} Transcribe it by calling the save_menu tool (always call it, never answer in plain text).` });

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": AK, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 16000, system: SYSTEM, tools: [TOOL], tool_choice: { type: "auto" }, messages: [{ role: "user", content }] }),
    });
    const out = await r.json();
    if (!r.ok) return json({ error: "AI error: " + (out?.error?.message || r.status) }, 502);
    const tool = (out.content || []).find((c: { type: string }) => c.type === "tool_use");
    if (tool?.input?.categories) return json(tool.input);
    // fallback: the model answered in text — pull the JSON out of it
    const text = (out.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("\n");
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { const j = JSON.parse(m[0]); if (j.categories) return json(j); } catch (_) { /* ignore */ } }
    return json({ error: "The AI didn't return a menu. Try a clearer photo." }, 502);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
