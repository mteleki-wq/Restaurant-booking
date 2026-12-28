// Site Builder landing page (webescapade.com/site-builder/) chat assistant.
// Public endpoint (no login), same pattern as svc-chat. The facts, links and prompt live in facts.ts — edit them there when the product changes.
import { FACTS, LINKS, SYSTEM, STORY_NOTE } from "./facts.ts";
const ALLOWED = [/^https:\/\/(www\.)?webescapade\.com$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const MODEL = "claude-haiku-5-5";

function cors(origin: string | null) {
  const ok = !origin || ALLOWED.some((r) => r.test(origin));
  return {
    "Access-Control-Allow-Origin": ok && origin ? origin : "https://webescapade.com",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
async function sha(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function systemFor(page: string, biz: string) {
  if (page !== "story") return SYSTEM;
  return SYSTEM.replace("You are the friendly assistant on the Webescapade Site Builder landing page (webescapade.com/site-builder).", "You are the friendly Webescapade assistant on the short story page (webescapade.com/site-builder/story/).")
    + "\n" + STORY_NOTE + (biz ? `\nSelected business tab: ${biz}` : "");
}

const TOOLS = [{
  name: "save_lead",
  description: "Send the visitor's contact details and question to Marc so he can follow up. Use only after the visitor has given name, business name and email and agreed to be contacted.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" }, business: { type: "string" }, email: { type: "string" },
      phone: { type: "string" }, business_type: { type: "string", description: "e.g. café, day spa, plumber" },
      suburb: { type: "string" }, message: { type: "string", description: "What they want, in one or two sentences" },
    },
    required: ["name", "business", "email", "message"],
  },
}];

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const H = { ...cors(origin), "Content-Type": "application/json" };
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: H });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (origin && !ALLOWED.some((r) => r.test(origin))) return json({ ok: false, error: "forbidden" }, 403);

  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const ai = Deno.env.get("ANTHROPIC_API_KEY");
  if (!ai) return json({ ok: false, error: "not_configured" });
  const db = (path: string, init: RequestInit = {}) => fetch(`${url}/rest/v1/${path}`, {
    ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
  // walk-through request form (draft homepage): saved like a chat lead
  if (body.form === "walkthrough") {
    const ipF = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
    const ipHashF = await sha(ipF + "|sb-chat");
    try {
      const since = new Date(Date.now() - 3600_000).toISOString();
      const cnt = await db(`sb_chat_log?select=id&ip_hash=eq.${ipHashF}&session_id=eq.walkthrough-form&created_at=gte.${since}`, { method: "HEAD", headers: { Prefer: "count=exact" } });
      if (Number((cnt.headers.get("content-range") || "*/0").split("/")[1] || 0) >= 5) return json({ ok: false, message: "Thanks, we already have your request. Please call 0413 872 994 if it's urgent." });
    } catch (_) { /* continue */ }
    const email = clean(body.email, 200), name = clean(body.name, 120);
    if (!name || !/^\S+@\S+\.\S{2,}$/.test(email)) return json({ ok: false, message: "Please check your name and email." }, 400);
    const r = await db("rpc/sb_lead_submit", { method: "POST", body: JSON.stringify({
      p_name: name, p_business: clean(body.business, 160), p_email: email, p_phone: clean(body.phone, 40),
      p_type: clean(body.type, 80), p_suburb: clean(body.suburb, 80), p_message: ("Walk-through request (new homepage). " + clean(body.message, 800)).trim(),
    }) });
    const j = await r.json().catch(() => ({}));
    const ok = r.ok && j?.ok !== false;
    await db("sb_chat_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([
      { session_id: "walkthrough-form", ip_hash: ipHashF, role: "user", content: "[walk-through form] " + name + " · " + clean(body.type, 80), lead_saved: ok },
    ]) }).catch(() => {});
    return json(ok ? { ok: true } : { ok: false, message: "That didn't send. Please email sales@webescapade.com or call 0413 872 994." });
  }
  const session = clean(body.session, 64);
  if (!/^[a-z0-9-]{8,64}$/i.test(session)) return json({ ok: false, error: "invalid_session" }, 400);
  const raw = Array.isArray(body.messages) ? body.messages.slice(-16) : [];
  const messages = raw.map((m: Record<string, unknown>) => ({
    role: m?.role === "assistant" ? "assistant" : "user",
    content: String(m?.content ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, m?.role === "assistant" ? 2000 : 800),
  })).filter((m) => m.content).reduce((a: Array<{ role: string; content: string }>, m) => {
    if (a.length && a[a.length - 1].role === m.role) a[a.length - 1].content += "\n" + m.content; else a.push(m);
    return a;
  }, []);
  while (messages.length && messages[0].role !== "user") messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== "user") return json({ ok: false, error: "invalid_messages" }, 400);
  const question = messages[messages.length - 1].content;

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ipHash = await sha(ip + "|sb-chat");
  try {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const cnt = await db(`sb_chat_log?select=id&role=eq.user&ip_hash=eq.${ipHash}&created_at=gte.${since}`, { method: "HEAD", headers: { Prefer: "count=exact" } });
    const n = Number((cnt.headers.get("content-range") || "*/0").split("/")[1] || 0);
    if (n >= 40) return json({ ok: true, reply: "You've asked a lot of questions in a short time — thank you! To keep going, please email [sales@webescapade.com](mailto:sales@webescapade.com) or call [0413 872 994](tel:0413872994) and Marc will help directly." });
  } catch (_) { /* continue */ }

  const SYS = systemFor(clean(body.page, 20), clean(body.biz, 40).replace(/[^\p{L} &]/gu, "").trim());
  const call = (msgs: unknown[]) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": ai, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 700, system: SYS, tools: TOOLS, messages: msgs }),
  });

  try {
    let res = await call(messages);
    if (!res.ok) { console.error("[sb-chat] provider", res.status, await res.text()); return json({ ok: false, error: "ai_unavailable" }); }
    let data = await res.json();
    let leadSaved = false;
    if (data.stop_reason === "tool_use") {
      const use = (data.content || []).find((c: { type: string }) => c.type === "tool_use");
      let result = "not saved";
      if (use?.name === "save_lead") {
        const i = use.input || {};
        const email = clean(i.email, 200);
        if (!/^\S+@\S+\.\S{2,}$/.test(email)) result = "The email address looks invalid — ask the visitor to check it.";
        else {
          const r = await db("rpc/sb_lead_submit", { method: "POST", body: JSON.stringify({
            p_name: clean(i.name, 120), p_business: clean(i.business, 160), p_email: email, p_phone: clean(i.phone, 40),
            p_type: clean(i.business_type, 80), p_suburb: clean(i.suburb, 80), p_message: clean(i.message, 900),
          }) });
          const j = await r.json().catch(() => ({}));
          leadSaved = r.ok && j?.ok !== false;
          result = leadSaved ? "Saved. Marc has the details." : "Could not save — give Marc's email and phone instead.";
        }
      }
      res = await call([...messages, { role: "assistant", content: data.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: use?.id, content: result }] }]);
      if (!res.ok) { console.error("[sb-chat] provider2", res.status); return json({ ok: false, error: "ai_unavailable" }); }
      data = await res.json();
    }
    const reply = (data.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("\n").trim()
      || "Sorry, I didn't catch that — could you ask another way?";
    await db("sb_chat_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([
      { session_id: session, ip_hash: ipHash, role: "user", content: question },
      { session_id: session, ip_hash: ipHash, role: "assistant", content: reply.slice(0, 4000), lead_saved: leadSaved },
    ]) }).catch(() => {});
    return json({ ok: true, reply, lead_saved: leadSaved });
  } catch (e) {
    console.error("[sb-chat] failed", e instanceof Error ? e.message : e);
    return json({ ok: false, error: "failed" });
  }
});

