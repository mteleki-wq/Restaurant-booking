// Site Builder — contact form messages.
// POST { slug, el, name, email, phone, subject, date, custom:[{label,value}], message, optin, company }   (public, from a website)
//   -> saves the message (builder_msg_submit). On Platinum, emails the owner (reply goes to the visitor)
//      and sends the visitor a thank-you (reply goes to the owner). On Starter the message is only saved.
// POST { action:"test", site_id, notify }   (the website owner, signed in) -> sends a sample message email.
const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const DASH = "https://webescapade.com/builder/";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const okEmail = (e: unknown) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(e || ""));
const cut = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

async function rpc(fn: string, args: unknown, auth?: string) {
  const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: auth ? (ANON || SR) : SR, Authorization: auth || `Bearer ${SR}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); let d: any = null; try { d = t ? JSON.parse(t) : null; } catch { /* keep text */ }
  if (!r.ok) throw new Error(d?.message || t.slice(0, 200) || `rpc ${fn} ${r.status}`);
  return d;
}

function niceDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return new Date(s + "T12:00:00Z").toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function mail(title: string, lead: string, rows: [string, string][], btn: { t: string; u: string } | null, foot: string, biz: string) {
  return `<!doctype html><html><body style="margin:0;background:#f3f2f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f7"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#fff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1d1b2e">
<tr><td style="padding:18px 28px;border-bottom:1px solid #ebe8f2;font:bold 18px Georgia,Times,serif">${esc(biz)}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 10px;font:bold 24px/1.25 Georgia,Times,serif">${esc(title)}</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#3d3a4f">${lead}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#f6f4fb;border-radius:12px"><tr><td style="padding:16px 18px">
${rows.filter((r) => r[1]).map((r) => `<p style="margin:0 0 8px;font-size:14px;line-height:1.5"><span style="color:#7a7690">${esc(r[0])}</span><br><b>${esc(r[1]).replace(/\n/g, "<br>")}</b></p>`).join("")}
</td></tr></table>
${btn ? `<p style="margin:22px 0 4px"><a href="${esc(btn.u)}" style="display:inline-block;background:#5b4bd6;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold;font-size:14px">${esc(btn.t)}</a></p>` : ""}
<p style="margin:18px 0 0;font-size:12.5px;line-height:1.6;color:#8a869c">${foot}</p>
</td></tr></table></td></tr></table></body></html>`;
}

async function send(to: string, subject: string, html: string, replyTo: string, fromName: string) {
  if (!RESEND || !okEmail(to)) return false;
  try {
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `${fromName.replace(/[<>"]/g, "").slice(0, 60)} <${FROM}>`, to, subject: subject.slice(0, 180), html, ...(okEmail(replyTo) ? { reply_to: replyTo } : {}) }) });
  if (!r.ok) console.error("[builder-message] resend", r.status, (await r.text()).slice(0, 200));
  return r.ok;
  } catch (e) { console.error("[builder-message] resend", e); return false; }
}

const customRows = (m: any): [string, string][] => (m.custom || []).map((x: any) => [x.label, /^\d{4}-\d{2}-\d{2}$/.test(x.value) ? niceDate(x.value) : x.value]);
const ownerRows = (m: any): [string, string][] => [["Name", m.name], ["Email", m.email], ["Phone", m.phone], ["Subject", m.subject], ["Preferred date", m.date ? niceDate(m.date) : ""], ...customRows(m), ["Message", m.message]];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Use POST" }, 405);
  let b: any; try { b = await req.json(); } catch { return json({ ok: false, error: "Bad request" }, 400); }
  try {
    if (b?.action === "test") {
      const auth = req.headers.get("authorization") || "";
      const site = cut(b.site_id, 40);
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: ANON || SR, Authorization: auth } });
      if (!u.ok) return json({ ok: false, error: "Please sign in again." }, 401);
      const user = await u.json();
      if (!(await rpc("builder_owns_site", { p_site: site }, auth))) return json({ ok: false, error: "That website isn't yours." }, 403);
      if ((await rpc("builder_my_plan", {}, auth)) !== "platinum") return json({ ok: false, error: "Message emails come with Platinum." });
      const to = okEmail(b.notify) ? cut(b.notify, 200) : user.email;
      const biz = cut(b.site_name, 80) || "Your website";
      const ok = await send(to, `Test: new message from your website`,
        mail("This is a test message", "This is how each message from your website's contact form will arrive. Press <b>Reply</b> on a real one to answer the visitor directly.",
          ownerRows({ name: "Sample Visitor", email: "visitor@example.com", phone: "0400 000 000", subject: "Sample enquiry", message: "Hi! This is a sample message to show you how website enquiries look in your inbox." }),
          { t: "Open my messages", u: DASH }, "Sent by your Webescapade website.", biz), "", "Webescapade messages");
      return json({ ok, to, error: ok ? undefined : "The email could not be sent. Please try again later." });
    }

    if (b.company) return json({ ok: true, spam: true }); // honeypot
    const slug = cut(b.slug, 80).toLowerCase().replace(/[^a-z0-9-]/g, ""), el = cut(b.el, 40);
    const m = { name: cut(b.name, 200), email: cut(b.email, 200), phone: cut(b.phone, 60), subject: cut(b.subject, 200), date: cut(b.date, 20), message: cut(b.message, 3000), optin: b.optin === true || b.optin === "1",
      custom: (Array.isArray(b.custom) ? b.custom : []).slice(0, 20).map((x: any) => ({ label: cut(x?.label, 80), value: cut(x?.value, 1000) })).filter((x: any) => x.label && x.value) };
    if (m.email && !okEmail(m.email)) return json({ ok: false, error: "Please check your email address." });
    const r = await rpc("builder_msg_submit", { p_slug: slug, p_el: el, p: m });
    if (!r?.ok) return json({ ok: false, error: r?.error || "Sorry, that did not send. Please try again." });
    if (r.plan !== "platinum") return json({ ok: true });
    const biz = r.site_name || "Your website";
    const who = m.name || m.email || m.phone || "a visitor";
    const o = await send(r.notify, `New message from ${who}${m.subject ? ` — ${m.subject}` : ""}`,
      mail("New message from your website", `${esc(who)} sent a message through the contact form on ${esc(biz)}.${okEmail(m.email) ? " Press <b>Reply</b> to answer them directly." : ""}`,
        ownerRows(m), { t: "Open my messages", u: DASH }, "Also saved in My websites → Messages. Sent by your Webescapade website.", biz),
      m.email, `${biz} website`);
    let v = false;
    if (r.thanks && okEmail(m.email)) {
      v = await send(m.email, `Thanks for your message — ${biz}`,
        mail("Thanks — we got your message", `Hi ${esc(m.name || "there")}, thank you for getting in touch with ${esc(biz)}. We'll get back to you as soon as we can. Here's a copy of what you sent.`,
          [["Subject", m.subject], ["Preferred date", m.date ? niceDate(m.date) : ""], ...customRows(m), ["Your message", m.message]], null,
          `Want to add something? Simply reply to this email. Sent from ${esc(biz)}'s website.`, biz),
        r.notify, biz);
    }
    if (o || v) { try { await rpc("builder_msg_flag", { p_id: r.id, p_owner: o, p_visitor: v }); } catch (e) { console.error("[builder-message] flag", e); } }
    return json({ ok: true });
  } catch (e) {
    console.error("[builder-message]", e);
    return json({ ok: false, error: "Sorry, that did not send. Please try again." }, 500);
  }
});
