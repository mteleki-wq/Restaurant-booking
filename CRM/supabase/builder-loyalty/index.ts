// Site Builder — loyalty stamp card (Platinum).
// POST { action:"join", slug, name, email, optin }   (public, from the website's Loyalty block)
//   new card  -> { ok, token, card } and a welcome email with the card link
//   existing  -> { ok, sent:true } and the card link emailed again (at most once every 10 minutes)
// Stamps and rewards are added by the website owner through builder_l_stamp / builder_l_redeem (signed in).
const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const CARD = "https://webescapade.com/sites/loyalty.html?c=";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const okEmail = (e: unknown) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(e || ""));

async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); let d: any = null; try { d = t ? JSON.parse(t) : null; } catch { /* keep text */ }
  if (!r.ok) throw new Error(d?.message || t.slice(0, 200) || `rpc ${fn} ${r.status}`);
  return d;
}

function cardMail(first: string, biz: string, card: any, url: string, again: boolean) {
  const goal = Number(card.goal) || 10, have = Math.min(goal, Number(card.stamps) || 0);
  const dots = Array.from({ length: goal }, (_, i) => `<td style="padding:3px"><div style="width:26px;height:26px;border-radius:50%;${i < have ? "background:#5b4bd6" : "border:2px solid #cfc9e6"}"></div></td>`).join("");
  const reward = String(card.reward || "").slice(0, 120);
  return `<!doctype html><html><body style="margin:0;background:#f3f2f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f7"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#fff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1d1b2e">
<tr><td style="padding:18px 28px;border-bottom:1px solid #ebe8f2;font:bold 18px Georgia,Times,serif">${esc(biz)}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 10px;font:bold 24px/1.25 Georgia,Times,serif">${again ? "Here’s your loyalty card" : "Your loyalty card is ready"}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3d3a4f">Hi ${esc(first)}, ${again ? "here’s the link to your card again." : `welcome to the ${esc(biz)} loyalty card.`} Show it at the counter and we’ll add a stamp each visit.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#f6f4fb;border-radius:12px"><tr><td style="padding:16px 18px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>${dots}</tr></table>
<p style="margin:10px 0 0;font-size:14px;line-height:1.5"><b>${have} of ${goal} stamps</b>${reward ? `<br><span style="color:#7a7690">Your reward: ${esc(reward)}</span>` : ""}</p>
<p style="margin:10px 0 0;font-size:13px;color:#7a7690">Card code: <b style="color:#1d1b2e;letter-spacing:2px">${esc(card.code)}</b></p>
</td></tr></table>
<p style="margin:22px 0 4px"><a href="${esc(url)}" style="display:inline-block;background:#5b4bd6;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:bold;font-size:15px">Open my card</a></p>
<p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#3d3a4f">Tip: open the card on your phone and choose “Add to Home Screen”, so it’s always one tap away.</p>
<p style="margin:22px 0 0;font-size:12px;line-height:1.6;color:#8a869c">You’re getting this because you asked for a loyalty card on the ${esc(biz)} website. Keep this link private: anyone with it can see your card. Questions? Just reply to this email.</p>
</td></tr></table></td></tr></table></body></html>`;
}

async function send(to: string, subject: string, html: string, replyTo: string, fromName: string) {
  if (!RESEND || !okEmail(to)) return false;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `${fromName.replace(/[<>"]/g, "").slice(0, 60)} <${FROM}>`, to, subject, html, ...(okEmail(replyTo) ? { reply_to: replyTo } : {}) }) });
  if (!r.ok) console.error("[builder-loyalty] resend", r.status, (await r.text()).slice(0, 200));
  return r.ok;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    if (b?.action !== "join") return json({ ok: false, error: "Unknown request." }, 400);
    const slug = String(b.slug || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 60);
    const name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
    const email = String(b.email || "").trim().slice(0, 160);
    if (!slug) return json({ ok: false, error: "This website could not be found." }, 400);
    if (!name) return json({ ok: false, error: "Please enter your first name." }, 400);
    if (!okEmail(email)) return json({ ok: false, error: "Please check your email address." }, 400);
    let r: any;
    try { r = await rpc("builder_l_join", { p_slug: slug, p_name: name, p_email: email, p_marketing: !!b.optin }); }
    catch (e) { return json({ ok: false, error: e instanceof Error ? e.message : "That didn’t work. Please try again." }, 400); }
    const url = CARD + r.token, first = String(r.name || name).split(/\s+/)[0];
    const mayEmail = await rpc("builder_l_mark_sent", { p_token: r.token }).catch(() => false);
    if (r.exists) {
      if (mayEmail) await send(r.email, `Your ${r.biz} loyalty card`, cardMail(first, r.biz, r.card, url, true), r.owner_email || "", r.biz);
      return json({ ok: true, sent: true });
    }
    if (mayEmail) await send(r.email, `Your ${r.biz} loyalty card`, cardMail(first, r.biz, r.card, url, false), r.owner_email || "", r.biz);
    return json({ ok: true, token: r.token, card: r.card });
  } catch (e) {
    console.error("[builder-loyalty]", e instanceof Error ? e.message : e);
    return json({ ok: false, error: "Sorry, something went wrong. Please try again." }, 500);
  }
});
