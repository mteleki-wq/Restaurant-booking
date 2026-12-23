// Site Builder — built-in booking forms (Platinum).
// POST { action:"book", slug, el, date, time|win, party, job, staff, name, email, phone, address, details, optin }   (public, from a website)
//   -> books through builder_bk_create, emails the customer and the business owner.
// POST { action:"view", token } / { action:"cancel", token }   (public, from the customer's email link)
// POST { action:"decide", id, decision:"accept"|"decline"|"cancel" }   (the website owner, signed in)
// POST { action:"review_test", site, url, msg }   (the website owner, signed in: sample review email to themselves)
// POST { action:"reviews_run" }   (database scheduler, x-svc-hook: sends due "How was your visit?" emails and automatic emails)
// POST { action:"auto_test", what:"thank"|"miss"|"bday", site, offer, kind }   (the website owner, signed in: sample automatic email to themselves)
const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("FROM_EMAIL") || "onboarding@resend.dev";
const MANAGE = "https://webescapade.com/sites/booking.html?t=";
const DASH = "https://webescapade.com/builder/";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const okEmail = (e: unknown) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(e || ""));

async function rpc(fn: string, args: unknown, auth?: string) {
  const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: auth ? (ANON || SR) : SR, Authorization: auth || `Bearer ${SR}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); let d: any = null; try { d = t ? JSON.parse(t) : null; } catch { /* keep text */ }
  if (!r.ok) throw new Error(d?.message || t.slice(0, 200) || `rpc ${fn} ${r.status}`);
  return d;
}

function when(b: any, cfg: any) {
  const d = new Date(b.bdate + "T12:00:00");
  const day = d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  if (b.kind === "restaurant" || b.kind === "salon") {
    const [h, m] = String(b.btime || "0:0").split(":").map(Number);
    const t = `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
    return `${day} at ${t}`;
  }
  const w = (cfg && cfg[b.bwin]) || {};
  const lab = b.bwin === "am" ? "Morning" : "Afternoon";
  return `${day}, ${lab}${w.from && w.to ? ` (${w.from}–${w.to})` : ""}`;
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
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `${fromName.replace(/[<>"]/g, "").slice(0, 60)} <${FROM}>`, to, subject, html, ...(okEmail(replyTo) ? { reply_to: replyTo } : {}) }) });
  if (!r.ok) console.error("[builder-booking] resend", r.status, (await r.text()).slice(0, 200));
  return r.ok;
}

// "How was your visit?" — the same email for every guest, with an unsubscribe link
function reviewMail(name: string, biz: string, bdate: string, url: string, msg: string, token: string) {
  const day = new Date(String(bdate).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const note = String(msg || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  return `<!doctype html><html><body style="margin:0;background:#f3f2f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f7"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#fff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1d1b2e">
<tr><td style="padding:18px 28px;border-bottom:1px solid #ebe8f2;font:bold 18px Georgia,Times,serif">${esc(biz)}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 10px;font:bold 24px/1.25 Georgia,Times,serif">How was your visit?</h1>
<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3d3a4f">Hi ${esc(first)}, thank you for choosing ${esc(biz)} on ${esc(day)}.</p>
${note ? `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3d3a4f">${esc(note)}</p>` : ""}
<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#3d3a4f">If you have a minute, we'd love to hear how it went. Your honest review helps other people find us, and helps us get better.</p>
<p style="margin:0 0 6px"><a href="${esc(url)}" style="display:inline-block;background:#5b4bd6;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:bold;font-size:15px">&#9733; Leave a review</a></p>
<p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#3d3a4f">Something not right? Just reply to this email and it comes straight to us.</p>
<p style="margin:22px 0 0;font-size:12px;line-height:1.6;color:#8a869c">You're getting this one-off email because you booked with ${esc(biz)} through their website. <a href="https://webescapade.com/sites/review-optout.html?t=${encodeURIComponent(token)}" style="color:#8a869c">Don't send me review requests</a>.</p>
</td></tr></table></td></tr></table></body></html>`;
}

// automatic emails (only to guests who ticked "Keep me posted"), with an unsubscribe link
function autoMail(what: string, name: string, biz: string, offer: string, url: string, token: string, kind: string, test: boolean) {
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const off = String(offer || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const btn = kind === "salon" ? "Book now" : kind === "trade" ? "Book a job" : "Book a table";
  const T: Record<string, [string, string, string]> = {
    thank: [`Thank you for visiting ${biz}`, "Thanks for coming in", `Hi ${esc(first)}, it was lovely to welcome you to ${esc(biz)} for the first time. Thank you for choosing us.`],
    miss: [`We miss you at ${biz}`, "It's been a while", `Hi ${esc(first)}, it's been a little while since your last visit to ${esc(biz)}, and we'd love to see you again.`],
    bday: [`Happy birthday from ${biz}`, `Happy birthday, ${first}!`, `Your birthday is coming up, and everyone at ${esc(biz)} would love to help you celebrate.`],
  };
  const t = T[what] || T.thank;
  const unsub = test ? "https://webescapade.com/sites/unsubscribe.html?t=test" : `https://webescapade.com/sites/unsubscribe.html?t=${encodeURIComponent(token)}`;
  const html = `<!doctype html><html><body style="margin:0;background:#f3f2f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f7"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#fff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1d1b2e">
<tr><td style="padding:18px 28px;border-bottom:1px solid #ebe8f2;font:bold 18px Georgia,Times,serif">${esc(biz)}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 10px;font:bold 24px/1.25 Georgia,Times,serif">${esc(t[1])}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3d3a4f">${t[2]}</p>
${off ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#f6f4fb;border-radius:12px;margin:0 0 18px"><tr><td style="padding:16px 18px;font-size:15px;line-height:1.5"><span style="color:#7a7690;font-size:13px">${what === "bday" ? "A little birthday treat" : "Just for you"}</span><br><b>${esc(off)}</b></td></tr></table>` : ""}
<p style="margin:0 0 6px"><a href="${esc(url)}" style="display:inline-block;background:#5b4bd6;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:bold;font-size:15px">${btn}</a></p>
<p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#3d3a4f">Questions? Just reply to this email and it comes straight to us.</p>
<p style="margin:22px 0 0;font-size:12px;line-height:1.6;color:#8a869c">You're getting this because you ticked “Keep me posted” when you booked with ${esc(biz)}. <a href="${unsub}" style="color:#8a869c">Unsubscribe</a>.</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject: t[0], html };
}

function rowsFor(b: any, cfg: any, withContact: boolean): [string, string][] {
  const r: [string, string][] = [["When", when(b, cfg)]];
  if (b.kind === "restaurant") r.push(["Guests", String(b.party || "")]);
  else if (b.kind === "salon") { r.push(["Service", b.job || ""]); r.push(["With", b.staff_name || "Our team"]); }
  else { r.push(["Job", b.job || ""]); if (withContact) r.push(["Address", b.address || ""]); }
  r.push(["Name", b.name || ""]);
  if (withContact) { r.push(["Phone", b.phone || ""]); r.push(["Email", b.email || ""]); }
  if (b.details) r.push([b.kind === "trade" ? "Details" : "Notes", b.details]);
  r.push(["Reference", b.ref || ""]);
  return r;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Use POST" }, 405);
  let b: any; try { b = await req.json(); } catch { return json({ ok: false, error: "Bad request" }, 400); }
  const action = String(b?.action || "");
  try {
    if (action === "book") {
      if (b.company) return json({ ok: true, spam: true }); // honeypot
      const slug = String(b.slug || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 80), el = String(b.el || "").slice(0, 40);
      const p = { date: b.date, time: b.time, win: b.win, party: b.party, job: b.job, staff: b.staff, name: b.name, email: b.email, phone: b.phone, address: b.address, details: b.details, optin: b.optin === true };
      const r = await rpc("builder_bk_create", { p_slug: slug, p_el: el, p });
      if (!r?.ok) return json({ ok: false, error: r?.error || "Booking failed.", full: !!r?.full });
      const bk = r.booking, cfg = r.cfg || {}, biz = r.site_name || "Our business";
      const req_ = bk.status === "requested", salon = bk.kind === "salon";
      const bday = String(b.birthday || "");
      if (bk.id && /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(bday)) {
        await fetch(`${SB}/rest/v1/builder_bookings?id=eq.${encodeURIComponent(bk.id)}`, { method: "PATCH", headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify({ birthday: bday }) }).catch(() => {});
      }
      await send(bk.email, req_ ? `We've received your booking request — ${biz}` : `Your booking is confirmed — ${biz}`,
        mail(req_ ? "Thanks — we've received your request" : "Your booking is confirmed",
          req_ ? `Hi ${esc(bk.name)}, thank you for booking with ${esc(biz)}. We'll confirm your booking by email shortly.` : `Hi ${esc(bk.name)}, we look forward to seeing you. Here are your booking details.`,
          rowsFor(bk, cfg, false), { t: "View or cancel my booking", u: MANAGE + bk.token },
          `Need to change something? Simply reply to this email. Booked through ${esc(biz)}'s website.`, biz),
        r.owner_email, biz);
      const subj = req_ ? `New booking request: ${bk.job || ""} — ${when(bk, cfg)}`
        : salon ? `New booking: ${bk.job || "Appointment"}${bk.staff_name ? ` with ${bk.staff_name}` : ""} — ${when(bk, cfg)}`
        : `New booking: ${bk.party} guest${bk.party == 1 ? "" : "s"} — ${when(bk, cfg)}`;
      await send(r.owner_email, subj,
        mail(req_ ? "New booking request" : "New booking",
          req_ ? "Someone asked to book a job through your website. Open your dashboard to accept or decline — the customer is emailed straight away." : `A new booking just came in through your website. It's confirmed and the ${salon ? "client" : "guest"} has been emailed.`,
          rowsFor(bk, cfg, true), { t: req_ ? "Accept or decline" : "See my bookings", u: DASH },
          "Reply to this email to contact the customer directly. Sent by your Webescapade website.", biz),
        bk.email, "Webescapade bookings");
      return json({ ok: true, status: bk.status, ref: bk.ref, when: when(bk, cfg), staff_name: bk.staff_name || null });
    }

    if (action === "view" || action === "cancel") {
      const r = await rpc("builder_bk_lookup", { p_token: String(b.token || ""), p_cancel: action === "cancel" });
      if (!r?.ok) return json({ ok: false, error: r?.error || "Booking not found." });
      const bk = r.booking, cfg = r.cfg || {}, biz = r.site_name;
      if (action === "cancel") {
        await send(r.owner_email, `Booking cancelled by the customer — ${when(bk, cfg)}`,
          mail("A booking was cancelled", `${esc(bk.name)} cancelled their booking using the link in their confirmation email.`, rowsFor(bk, cfg, true), { t: "See my bookings", u: DASH },
            "Sent by your Webescapade website.", biz), bk.email, "Webescapade bookings");
        await send(bk.email, `Your booking is cancelled — ${biz}`,
          mail("Your booking is cancelled", `Hi ${esc(bk.name)}, your booking with ${esc(biz)} has been cancelled. We hope to see you another time.`, rowsFor(bk, cfg, false), null,
            "Reply to this email if this was a mistake.", biz), r.owner_email, biz);
      }
      return json({ ok: true, site_name: biz, site_slug: r.site_slug, when: when(bk, cfg),
        booking: { ref: bk.ref, kind: bk.kind, status: bk.status, party: bk.party, job: bk.job, name: bk.name, staff_name: bk.staff_name || null } });
    }

    if (action === "decide") {
      const auth = req.headers.get("Authorization") || "";
      if (!auth.startsWith("Bearer ")) return json({ ok: false, error: "Please sign in again." }, 401);
      const r = await rpc("builder_bk_decide", { p_id: String(b.id || ""), p_action: String(b.decision || "") }, auth);
      const bk = r.booking, biz = r.site_name;
      const f = await rpc("builder_bk_lookup", { p_token: bk.token, p_cancel: false });
      const cfg = f?.cfg || {};
      const T: Record<string, [string, string, string]> = {
        confirmed: [`Your booking is confirmed — ${biz}`, "Your booking is confirmed", `Good news, ${esc(bk.name)} — ${esc(biz)} has confirmed your booking. See you then!`],
        declined: [`About your booking request — ${biz}`, "We can't make that time", `Hi ${esc(bk.name)}, unfortunately ${esc(biz)} can't take this booking. Please reply to this email or book another time on our website.`],
        cancelled: [`Your booking has been cancelled — ${biz}`, "Your booking has been cancelled", `Hi ${esc(bk.name)}, ${esc(biz)} had to cancel this booking. Please reply to this email to arrange another time — sorry for the inconvenience.`],
      };
      const t = T[bk.status];
      let emailed = false;
      if (t) emailed = await send(bk.email, t[0], mail(t[1], t[2], rowsFor(bk, cfg, false), bk.status === "confirmed" ? { t: "View or cancel my booking", u: MANAGE + bk.token } : null, "Reply to this email to contact us.", biz), r.owner_email, biz);
      return json({ ok: true, booking: bk, emailed });
    }
    if (action === "review_test") {
      // the website owner, signed in: a sample review email to their own address
      const auth = req.headers.get("Authorization") || "";
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: ANON || SR, Authorization: auth } });
      const user = u.ok ? await u.json() : null;
      if (!user?.email) return json({ ok: false, error: "Please sign in again." }, 401);
      const url = String(b.url || "");
      if (!/^https:\/\/\S+$/.test(url)) return json({ ok: false, error: "Add your Google review link first (it starts with https://)." });
      const biz = String(b.site || "Your business").replace(/\s+/g, " ").trim().slice(0, 80) || "Your business";
      const ok = await send(user.email, `[Test] How was your visit to ${biz}?`, reviewMail("Sam", biz, new Date().toISOString().slice(0, 10), url, String(b.msg || ""), "test"), user.email, biz);
      return json(ok ? { ok: true, to: user.email } : { ok: false, error: "The test didn't send. Please try again." });
    }

    if (action === "auto_test") {
      const auth = req.headers.get("Authorization") || "";
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: ANON || SR, Authorization: auth } });
      const user = u.ok ? await u.json() : null;
      if (!user?.email) return json({ ok: false, error: "Please sign in again." }, 401);
      const what = ["thank", "miss", "bday"].includes(String(b.what)) ? String(b.what) : "thank";
      const biz = String(b.site || "Your business").replace(/\s+/g, " ").trim().slice(0, 80) || "Your business";
      const m = autoMail(what, "Sam", biz, String(b.offer || ""), "https://webescapade.com/builder/", "test", String(b.kind || "restaurant"), true);
      const ok = await send(user.email, "[Test] " + m.subject, m.html, user.email, biz);
      return json(ok ? { ok: true, to: user.email } : { ok: false, error: "The test didn't send. Please try again." });
    }

    if (action === "reviews_run") {
      // every 30 minutes, from the database scheduler, with the x-svc-hook secret
      if ((await rpc("svc_hook_ok", { p_secret: req.headers.get("x-svc-hook") ?? "" })) !== true) return json({ ok: false, error: "forbidden" }, 401);
      const due: any[] = (await rpc("builder_review_due", { p_limit: 40 })) || [];
      const done: string[] = []; let sent = 0;
      for (const d of due) {
        const ok = await send(d.email, `How was your visit to ${d.site_name}?`, reviewMail(d.name, d.site_name, d.bdate, d.url, d.msg || "", d.token), d.owner_email, d.site_name);
        done.push(d.id); if (ok) sent++;
      }
      if (done.length) await rpc("builder_review_mark", { p_ids: done });
      // automatic emails: thank you after a first visit, we miss you, birthday
      const auto: any[] = (await rpc("builder_auto_due", { p_limit: 60 })) || [];
      let autoSent = 0;
      for (const a of auto) {
        const m = autoMail(a.what, a.name, a.site_name, a.offer || "", `https://webescapade.com/sites/?s=${encodeURIComponent(a.slug)}`, a.token, a.kind, false);
        if (await send(a.email, m.subject, m.html, a.owner_email, a.site_name)) autoSent++;
      }
      if (auto.length) await rpc("builder_auto_mark", { p_items: auto });
      return json({ ok: true, due: due.length, sent, auto: auto.length, auto_sent: autoSent });
    }
    return json({ ok: false, error: "Unknown action" }, 400);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error("[builder-booking]", m);
    if (/Not your website|not found|already|not active|Unknown action/i.test(m)) return json({ ok: false, error: m.replace(/^.*?:\s*/, "") }, 400);
    return json({ ok: false, error: "Sorry, something went wrong. Please try again or call us." }, 500);
  }
});
