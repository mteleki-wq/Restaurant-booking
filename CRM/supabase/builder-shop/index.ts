// Webescapade Site Builder — online shop (Stripe Connect, direct charges + platform fee).
// POST { action, ... }
//   connect  (owner)  { site_id }            -> { url }   Stripe onboarding link for the owner's own Stripe account
//   status   (owner)  { site_id }            -> { connected, charges_enabled, details_submitted }
//   checkout (public) { slug, items:[{id,qty,option,message}], fulfilment, when:{date,time}, note } -> { url }   Stripe Checkout page
//   order    (public) { order_id, token }    -> order details (+ voucher codes, download links once paid)
//   refresh  (owner)  { site_id }            -> { checked, paid }  re-checks unpaid orders with Stripe
// Secrets: STRIPE_SECRET_KEY (your platform key, Connect enabled). Optional: SHOP_FEE_PERCENT (default 1.5),
// BUILDER_URL, VIEWER_URL, RESEND_API_KEY + SHOP_EMAIL_FROM (to email receipts, codes and owner alerts).

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SK = Deno.env.get("STRIPE_SECRET_KEY") || "";
const FEE = Math.max(0, Math.min(10, Number(Deno.env.get("SHOP_FEE_PERCENT") ?? "1.5") || 0));
const BUILDER_URL = Deno.env.get("BUILDER_URL") || "https://webescapade.com/builder/";
const VIEWER_URL = Deno.env.get("VIEWER_URL") || "https://webescapade.com/sites/";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const MAIL_FROM = Deno.env.get("SHOP_EMAIL_FROM") || "Webescapade Shop <onboarding@resend.dev>";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
class Fail extends Error { constructor(m: string, public code = 400) { super(m); } }

async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const t = await res.text();
  if (!res.ok) throw new Error(`db ${res.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const one = async (path: string) => (await db(path))?.[0] ?? null;

// Stripe: form-encode nested objects the way the API expects
function form(obj: any, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
  }
  return out.join("&");
}
async function stripe(path: string, params: any = null, account = "", method = "POST") {
  if (!SK) throw new Fail("Online payments are not set up yet (missing Stripe key).", 503);
  const h: Record<string, string> = { Authorization: `Bearer ${SK}`, "Content-Type": "application/x-www-form-urlencoded" };
  if (account) h["Stripe-Account"] = account;
  const res = await fetch(`https://api.stripe.com/v1/${path}`, { method: params ? method : "GET", headers: h, body: params ? form(params) : undefined });
  const j = await res.json();
  if (!res.ok) { console.error("stripe", path, JSON.stringify(j).slice(0, 400)); throw new Fail(j?.error?.message || "Stripe error", 502); }
  return j;
}

async function ownerOf(req: Request, siteId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(siteId || "")) throw new Fail("Unknown website.");
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
  const user = u.ok ? await u.json() : null;
  if (!user?.id) throw new Fail("Please sign in again.", 401);
  const site = await one(`builder_sites?id=eq.${siteId}&select=id,slug,name,owner,published`);
  if (!site || site.owner !== user.id) throw new Fail("Not your website.", 403);
  const acc = await one(`builder_accounts?user_id=eq.${user.id}&select=shop`);
  return { user, site, shopOn: !!acc?.shop };
}

const rand = (n: number, abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789") => {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(b, (x) => abc[x % abc.length]).join("");
};
// order-ahead: the shop's chosen day/time must be open, within hours and give enough notice (shop's time zone)
function wallNow(tz: string) {
  const f = new Intl.DateTimeFormat("en-AU", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p: any = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
}
function checkWhen(w: any, when: any, notice: number) {
  const date = String(when?.date || ""), time = String(when?.time || "");
  const dm = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date), tm = /^(\d\d):(\d\d)$/.exec(time);
  if (!dm || !tm) throw new Fail("Please choose a day and time.");
  const slot = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]);
  const days = Array.isArray(w.days) && w.days.length ? w.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(new Date(slot).getUTCDay())) throw new Fail("We’re closed that day. Please choose another day.");
  const hm = (t: string, d: string) => { const m = /^(\d{1,2}):(\d\d)$/.exec(t || d)!; return +m[1] * 60 + +m[2]; };
  const mins = +tm[1] * 60 + +tm[2], from = hm(w.from, "09:00"), to = hm(w.to, "17:00");
  if (mins < from || mins > to) throw new Fail("Please choose a time within our opening hours.");
  const now = wallNow(String(w.tz || "Australia/Sydney"));
  if (slot < now + notice * 3600e3 - 5 * 60e3) throw new Fail(notice ? `We need ${notice >= 24 && notice % 24 === 0 ? notice / 24 + (notice === 24 ? " day" : " days") : notice + " hours"} notice for this order. Please choose a later time.` : "That time has passed. Please choose a later time.");
  if (slot > now + 120 * 86400e3) throw new Fail("Please choose a day within the next few months.");
  return { date, time };
}
const hm12 = (t: string) => { const m = /^(\d\d):(\d\d)$/.exec(t || ""); if (!m) return t || ""; let h = +m[1]; const ap = h >= 12 ? "pm" : "am"; h = h % 12 || 12; return h + (m[2] === "00" ? "" : ":" + m[2]) + " " + ap; };
const dayLabel = (d: string) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(d || ""); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }) : ""; };
const whenLine = (o: any) => o.ready_date ? `${o.fulfilment === "local" ? "Delivery" : "Pick up"}: ${dayLabel(o.ready_date)}${o.ready_time ? ", " + hm12(o.ready_time) : ""}` : "";
const PICKUP_URL = "https://webescapade.com/pickup/?t=";
// Scan & Collect: a pick-up order's tracking link, when the shop has it switched on
async function pickupLink(o: any) {
  if (o.fulfilment !== "pickup" || !o.pickup_token || !["paid", "preparing", "ready", "fulfilled"].includes(o.status)) return "";
  const r = await one(`builder_sites?id=eq.${o.site_id}&select=track:published->shop->pickup->>track`);
  return r && String(r.track) === "true" ? PICKUP_URL + o.pickup_token : "";
}
const money = (c: number) => "$" + (c / 100).toFixed(2);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function signedUrl(path: string) {
  const r = await fetch(`${SB}/storage/v1/object/sign/shop-files/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST", headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 604800 }),
  });
  const j = await r.json().catch(() => ({}));
  return j?.signedURL ? `${SB}/storage/v1${j.signedURL}` : "";
}

async function mail(to: string, subject: string, html: string) {
  if (!RESEND || !to) return;
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html }),
    });
  } catch (e) { console.error("mail", e); }
}

// Mark an order paid exactly once: stock, voucher codes, emails
async function finalize(order: any, session: any) {
  const cd = session.customer_details || {};
  const ship = session.collected_information?.shipping_details || session.shipping_details || null;
  const claimed = await db(`builder_orders?id=eq.${order.id}&status=eq.pending`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      status: "paid", paid_at: new Date().toISOString(),
      stripe_payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
      customer: { name: cd.name || ship?.name || "", email: cd.email || "", phone: cd.phone || "", address: ship?.address || cd.address || null },
    }),
  });
  if (!claimed?.length) return; // someone else already confirmed it
  const o = claimed[0];
  for (const it of o.items) {
    if (it.track_stock) await db("rpc/builder_take_stock", { method: "POST", body: JSON.stringify({ p_product: it.id, p_qty: it.qty }) });
  }
  // low-stock / sold-out alerts for the owner: each level is sent once, until the owner restocks
  const alerts: any[] = [];
  for (const id of [...new Set(o.items.filter((x: any) => x.track_stock).map((x: any) => x.id))]) {
    const p = await one(`builder_products?id=eq.${id}&select=id,name,stock,low_stock,stock_alert`);
    if (!p || p.stock == null) continue;
    const level = p.stock <= 0 ? "out" : (p.low_stock != null && p.stock <= p.low_stock ? "low" : "");
    if (!level || p.stock_alert === level || (p.stock_alert === "out" && level === "low")) continue;
    const got = await db(`builder_products?id=eq.${id}${p.stock_alert ? `&stock_alert=eq.${p.stock_alert}` : "&stock_alert=is.null"}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ stock_alert: level }) });
    if (got?.length) alerts.push({ name: p.name, stock: p.stock, level });
  }
  const codes: any[] = [];
  for (const it of o.items.filter((x: any) => x.kind === "voucher")) {
    for (let i = 0; i < it.qty; i++) {
      const code = `GV-${rand(4)}-${rand(4)}`;
      await db("builder_vouchers", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ code, site_id: o.site_id, order_id: o.id, product_name: it.name, amount_cents: it.price_cents }) });
      codes.push({ code, name: it.name, amount: it.price_cents });
    }
  }
  if (RESEND) {
    const site = await one(`builder_sites?id=eq.${o.site_id}&select=name,slug,owner`);
    const link = `${VIEWER_URL}?s=${site.slug}&order=${o.id}&t=${o.token}`;
    const rows = o.items.map((i: any) => `<tr><td>${esc(i.name)}${i.option ? " — " + esc(i.option) : ""} × ${i.qty}${i.message ? `<br><i>“${esc(i.message)}”</i>` : ""}</td><td align="right">${money(i.price_cents * i.qty)}</td></tr>`).join("");
    const wl = whenLine(o), whenHtml = wl ? `<p style="font-size:16px"><b>${esc(wl)}</b></p>` : "", noteHtml = o.note ? `<p><b>Notes:</b> ${esc(o.note)}</p>` : "";
    const extra = (codes.length ? `<p><b>Your gift voucher code${codes.length > 1 ? "s" : ""}:</b><br>${codes.map((c) => `${esc(c.code)} (${money(c.amount)})`).join("<br>")}</p>` : "") +
      (o.items.some((i: any) => i.kind === "digital") ? `<p><b>Your downloads:</b> <a href="${link}">open your order page</a> (links work for 7 days — reopen the page any time for fresh ones).</p>` : "");
    const track = await pickupLink(o);
    const trackHtml = track ? `<div style="margin:16px 0;padding:14px 16px;border-radius:12px;background:#f3f0ff"><b>Follow your order</b><br>We'll show you when it's ready to collect${wl ? " (your pick-up time above stays the same)" : ""}.<br><a href="${track}" style="display:inline-block;margin-top:8px;background:#5b4bd6;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:bold">Track my pick-up</a><br><small style="color:#666">Keep the page open for live updates.</small></div>` : "";
    const email = o.customer?.email;
    await mail(email, `Your order from ${site.name}`, `<div style="font-family:Arial,sans-serif;max-width:560px"><h2>Thank you for your order!</h2>${whenHtml}<table width="100%" cellpadding="6">${rows}<tr><td>Delivery (${esc(o.fulfilment || "n/a")})</td><td align="right">${money(o.shipping_cents)}</td></tr><tr><td><b>Total</b></td><td align="right"><b>${money(o.total_cents)}</b></td></tr></table>${noteHtml}${trackHtml}${extra}<p><a href="${link}">View your order</a></p><p>${esc(site.name)}</p></div>`);
    const ou = await fetch(`${SB}/auth/v1/admin/users/${site.owner}`, { headers: { apikey: SR, Authorization: `Bearer ${SR}` } });
    const owner = ou.ok ? await ou.json() : null;
    if (alerts.length) {
      const out = alerts.filter((a) => a.level === "out"), low = alerts.filter((a) => a.level === "low");
      const li = (a: any) => `<li><b>${esc(a.name)}</b> — ${a.level === "out" ? "sold out" : `only ${a.stock} left`}</li>`;
      await mail(owner?.email, `${out.length ? "Sold out" : "Running low"} on ${site.name}: ${alerts.map((a) => a.name).join(", ")}`.slice(0, 180),
        `<div style="font-family:Arial,sans-serif;max-width:560px"><h2>${out.length ? "Time to restock" : "Stock is running low"}</h2><ul>${[...out, ...low].map(li).join("")}</ul>` +
        `<p>${out.length ? "Sold-out products show <b>Sold out</b> on your website until you add more." : "They still show on your website and can be bought until they run out."}</p>` +
        `<p>To restock: open the Site Builder → Shop tab → <b>Products &amp; stock</b>, and type the new number or press +10.</p><p style="color:#888;font-size:12px">You get this once per product until you restock above its low-stock level.</p></div>`);
    }
    await mail(owner?.email, `New order on ${site.name} — ${money(o.total_cents)}${wl ? " · " + wl : ""}`, `<div style="font-family:Arial,sans-serif"><h2>New paid order</h2>${whenHtml}<p>${esc(o.customer?.name)} · ${esc(o.customer?.email)} · ${esc(o.customer?.phone)}</p><table cellpadding="6">${rows}</table>${noteHtml}<p>Delivery: ${esc(o.fulfilment || "n/a")} · Total ${money(o.total_cents)}</p><p>See it in the Site Builder → Shop → Orders.</p></div>`);
  }
}

async function checkPending(order: any, acct: string) {
  if (order.status !== "pending" || !order.stripe_session) return order;
  const s = await stripe(`checkout/sessions/${order.stripe_session}`, null, acct);
  if (s.payment_status === "paid" || s.payment_status === "no_payment_required") {
    await finalize(order, s);
    return await one(`builder_orders?id=eq.${order.id}&select=*`);
  }
  if (s.status === "expired") {
    await db(`builder_orders?id=eq.${order.id}&status=eq.pending`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) });
    return { ...order, status: "cancelled" };
  }
  return order;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    const action = String(b?.action || "");

    if (action === "connect" || action === "status") {
      const { user, site, shopOn } = await ownerOf(req, b.site_id);
      if (!shopOn) throw new Fail("The Shop add-on is not active on your account yet.", 403);
      let shop = await one(`builder_shops?site_id=eq.${site.id}&select=*`);
      if (action === "status") {
        if (!shop?.stripe_account) return json({ connected: false, charges_enabled: false, details_submitted: false });
        const a = await stripe(`accounts/${shop.stripe_account}`);
        await db(`builder_shops?site_id=eq.${site.id}`, { method: "PATCH", body: JSON.stringify({ charges_enabled: !!a.charges_enabled, details_submitted: !!a.details_submitted, updated_at: new Date().toISOString() }) });
        return json({ connected: true, charges_enabled: !!a.charges_enabled, details_submitted: !!a.details_submitted, account: shop.stripe_account });
      }
      if (!shop?.stripe_account) {
        const a = await stripe("accounts", { type: "standard", country: "AU", email: user.email, business_profile: { name: site.name, url: `${VIEWER_URL}?s=${site.slug}` }, metadata: { site_id: site.id, builder_user: user.id } });
        await db("builder_shops", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ site_id: site.id, stripe_account: a.id }) });
        shop = { stripe_account: a.id };
      }
      const back = `${BUILDER_URL}?shop_return=1#edit=${site.id}`;
      const link = await stripe("account_links", { account: shop.stripe_account, refresh_url: back, return_url: back, type: "account_onboarding" });
      return json({ url: link.url });
    }

    if (action === "refresh") {
      const { site } = await ownerOf(req, b.site_id);
      const shop = await one(`builder_shops?site_id=eq.${site.id}&select=stripe_account`);
      if (!shop?.stripe_account) return json({ checked: 0, paid: 0 });
      const since = new Date(Date.now() - 3 * 86400e3).toISOString();
      const pend = await db(`builder_orders?site_id=eq.${site.id}&status=eq.pending&created_at=gt.${since}&select=*&limit=25`);
      let paid = 0;
      for (const o of pend || []) { const r = await checkPending(o, shop.stripe_account); if (r.status === "paid") paid++; }
      return json({ checked: (pend || []).length, paid });
    }

    if (action === "checkout") {
      const slug = String(b.slug || "").toLowerCase();
      if (!/^[a-z0-9](?:[a-z0-9-]{1,40}[a-z0-9])$/.test(slug)) throw new Fail("Unknown shop.");
      const site = await one(`builder_sites?slug=eq.${slug}&select=id,name,owner,published`);
      if (!site?.published) throw new Fail("This shop is not open yet.", 404);
      const acc = await one(`builder_accounts?user_id=eq.${site.owner}&select=shop`);
      const shop = await one(`builder_shops?site_id=eq.${site.id}&select=*`);
      if (!acc?.shop || !shop?.stripe_account || !shop.charges_enabled) throw new Fail("This shop is not taking orders yet.", 403);
      const want = (Array.isArray(b.items) ? b.items : []).slice(0, 40)
        .map((i: any) => ({ id: String(i?.id || ""), qty: Math.max(1, Math.min(99, Math.floor(Number(i?.qty) || 1))), option: String(i?.option || "").slice(0, 60), message: String(i?.message || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) }))
        .filter((i: any) => /^[0-9a-f-]{36}$/i.test(i.id));
      if (!want.length) throw new Fail("Your cart is empty.");
      const ids = [...new Set(want.map((i: any) => i.id))].join(",");
      const prods = await db(`builder_products?site_id=eq.${site.id}&active=is.true&id=in.(${ids})&select=*`);
      const byId = new Map((prods || []).map((p: any) => [p.id, p]));
      const items: any[] = [];
      for (const w of want) {
        const p: any = byId.get(w.id);
        if (!p) throw new Fail("Something in your cart is no longer available. Please remove it and try again.");
        if (p.options?.length && !p.options.includes(w.option)) w.option = p.options[0];
        if (!p.options?.length) w.option = "";
        const already = items.filter((x) => x.id === p.id).reduce((s, x) => s + x.qty, 0);
        if (p.max_qty && already + w.qty > p.max_qty) throw new Fail(`You can buy up to ${p.max_qty} of “${p.name}” per order.`);
        if (p.stock !== null && p.stock < already + w.qty) throw new Fail(p.stock > 0 ? `Only ${p.stock} of “${p.name}” left.` : `“${p.name}” is sold out.`);
        if (!p.message) w.message = "";
        items.push({ id: p.id, name: p.name, option: w.option, ...(w.message ? { message: w.message } : {}), no_post: !!p.no_post, notice_hours: p.notice_hours, qty: w.qty, price_cents: p.price_cents, kind: p.kind, image: p.image, track_stock: p.stock !== null, file_path: p.file_path, file_name: p.file_name });
      }
      // delivery: settings live in the published website (site.shop)
      const cfg = site.published.shop || {};
      const physical = items.some((i) => i.kind === "physical");
      const subtotal = items.reduce((s, i) => s + i.price_cents * i.qty, 0);
      let fulfilment = "", shipping = 0, needAddress = false, label = "";
      if (physical) {
        const f = String(b.fulfilment || "");
        if (f === "post" && items.some((i) => i.kind === "physical" && i.no_post)) throw new Fail("Some items in your cart can’t be posted. Please choose pick up or local delivery.");
        if (f === "post" && cfg.post?.on) {
          fulfilment = "post"; needAddress = true; label = "Postage";
          const free = Number(cfg.post.freeOver) > 0 && subtotal >= Math.round(Number(cfg.post.freeOver) * 100);
          shipping = free ? 0 : Math.max(0, Math.round(Number(cfg.post.fee || 0) * 100));
          if (free) label = "Free postage";
        } else if (f === "local" && cfg.local?.on) {
          fulfilment = "local"; needAddress = true; label = "Local delivery"; shipping = Math.max(0, Math.round(Number(cfg.local.fee || 0) * 100));
        } else if (f === "pickup" && cfg.pickup?.on) {
          fulfilment = "pickup"; label = "Pick up";
        } else throw new Fail("Please choose how you would like to receive your order.");
      }
      let ready: any = null;
      if (cfg.when?.on && (fulfilment === "pickup" || fulfilment === "local")) {
        const nt = Math.max(Number.isFinite(+cfg.when.notice) ? +cfg.when.notice : 24, ...items.map((i) => Number.isFinite(+i.notice_hours) && i.notice_hours !== null ? +i.notice_hours : 0));
        ready = checkWhen(cfg.when, b.when, nt);
      }
      const note = cfg.notes === false ? "" : String(b.note || "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, 500);
      for (const i of items) { delete i.no_post; delete i.notice_hours; }
      const total = subtotal + shipping;
      if (total < 50) throw new Fail("The minimum order is $0.50.");
      const fee = Math.round(total * FEE / 100);
      const token = rand(24, "abcdefghijkmnpqrstuvwxyz23456789");
      const [order] = await db("builder_orders", {
        method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ site_id: site.id, token, items, fulfilment, subtotal_cents: subtotal, shipping_cents: shipping, total_cents: total, fee_cents: fee, note: note || null, ready_date: ready?.date || null, ready_time: ready?.time || null }),
      });
      const params: any = {
        mode: "payment",
        line_items: items.map((i) => ({
          quantity: i.qty,
          price_data: { currency: "aud", unit_amount: i.price_cents, product_data: { name: (i.name + (i.option ? ` — ${i.option}` : "")).slice(0, 200), ...(i.message ? { description: `Message: “${i.message}”` } : {}), ...(i.image && /^https:\/\//.test(i.image) ? { images: [i.image] } : {}) } },
        })),
        payment_intent_data: { ...(fee > 0 ? { application_fee_amount: fee } : {}), metadata: { order_id: order.id, site_id: site.id } },
        metadata: { order_id: order.id, site_id: site.id },
        phone_number_collection: { enabled: true },
        success_url: `${VIEWER_URL}?s=${slug}&order=${order.id}&t=${token}`,
        cancel_url: `${VIEWER_URL}?s=${slug}&cart=1`,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      if (needAddress) params.shipping_address_collection = { allowed_countries: fulfilment === "local" ? ["AU"] : (Array.isArray(cfg.post?.countries) && cfg.post.countries.length ? cfg.post.countries : ["AU"]) };
      if (physical) params.shipping_options = [{ shipping_rate_data: { type: "fixed_amount", display_name: label, fixed_amount: { amount: shipping, currency: "aud" } } }];
      const sub = [ready ? whenLine({ fulfilment, ready_date: ready.date, ready_time: ready.time }) : "", fulfilment === "pickup" && cfg.pickup?.note ? String(cfg.pickup.note) : ""].filter(Boolean).join(" · ");
      if (sub) params.custom_text = { submit: { message: sub.slice(0, 1000) } };
      if (ready) { params.metadata.ready = `${ready.date} ${ready.time}`; }
      const s = await stripe("checkout/sessions", params, shop.stripe_account);
      await db(`builder_orders?id=eq.${order.id}`, { method: "PATCH", body: JSON.stringify({ stripe_session: s.id }) });
      return json({ url: s.url });
    }

    if (action === "order") {
      const id = String(b.order_id || ""), token = String(b.token || "");
      if (!/^[0-9a-f-]{36}$/i.test(id) || token.length < 20) throw new Fail("Order not found.", 404);
      let o = await one(`builder_orders?id=eq.${id}&select=*`);
      if (!o || o.token !== token) throw new Fail("Order not found.", 404);
      const shop = await one(`builder_shops?site_id=eq.${o.site_id}&select=stripe_account`);
      if (o.status === "pending" && shop?.stripe_account) o = await checkPending(o, shop.stripe_account);
      const paid = ["paid", "preparing", "ready", "fulfilled"].includes(o.status);
      const vouchers = paid ? await db(`builder_vouchers?order_id=eq.${o.id}&select=code,product_name,amount_cents,redeemed_at`) : [];
      const downloads: any[] = [];
      if (paid) for (const i of o.items) if (i.kind === "digital" && i.file_path) downloads.push({ name: i.file_name || i.name, url: await signedUrl(i.file_path) });
      return json({
        status: o.status, created_at: o.created_at, fulfilment: o.fulfilment, ready_date: o.ready_date, ready_time: o.ready_time, note: o.note,
        items: o.items.map((i: any) => ({ name: i.name, option: i.option, message: i.message || "", qty: i.qty, price_cents: i.price_cents, kind: i.kind })),
        subtotal_cents: o.subtotal_cents, shipping_cents: o.shipping_cents, total_cents: o.total_cents,
        customer: paid ? { name: o.customer?.name, email: o.customer?.email } : null, vouchers, downloads, pickup_url: paid ? await pickupLink(o) : "",
      });
    }
    throw new Fail("Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.code);
    console.error(e);
    return json({ error: "Sorry, something went wrong. Please try again." }, 500);
  }
});
