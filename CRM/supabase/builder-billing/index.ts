// Webescapade Site Builder — Platinum subscriptions (Stripe Billing on Webescapade's own Stripe account).
//
// From the builder (signed-in user's token):
//   { action:"status" }                -> plan, subscription state, price, whether online upgrade is switched on
//   { action:"checkout" }              -> { url } Stripe Checkout page for a monthly Platinum subscription
//   { action:"confirm", session_id }   -> checks the finished Checkout with Stripe and switches Platinum on
//   { action:"portal" }                -> { url } Stripe's own page to change card, see invoices or cancel
// From Marc's Venue CRM (header x-studio-secret = STUDIO_SECRET):
//   { action:"admin_info" }                         -> is online upgrade set up, live or test mode
//   { action:"admin_setup" }                        -> creates the Stripe webhook + customer portal (Marc presses a button)
//   { action:"admin_set", user_id, plan, max_sites, max_photos, plan_lock, deluxe_price, paid_until }
//   { action:"admin_sync", user_id }                -> re-reads the subscription from Stripe
// From Stripe (POST ?hook=1, signed): subscription created / updated / cancelled, payments failed or paid.
//
// Secrets used: STRIPE_SECRET_KEY (already set for the shop), STUDIO_SECRET (already set for the CRM).
// The webhook signing secret is created by Stripe during admin_setup and kept in builder_billing_settings
// (service role only); nobody types it in.

const SB = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const SK = Deno.env.get("STRIPE_SECRET_KEY") || "";
const BUILDER_URL = Deno.env.get("BUILDER_URL") || "https://webescapade.com/builder/";
const HOOK_URL = `${SB}/functions/v1/builder-billing?hook=1`;
const PRICE = { full: 4900, deluxe: 2900 }; // cents a month, before GST
const GST = 0.10;
const EVENTS = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed"];

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-studio-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
class Fail extends Error { constructor(m: string, public code = 400) { super(m); } }
const isId = (v: unknown) => /^[0-9a-f-]{36}$/i.test(String(v || ""));

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const one = async (path: string) => (await db(path))?.[0] ?? null;
const rpc = (fn: string, args: unknown) => db(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });

function form(obj: any, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
  }
  return out.join("&");
}
async function stripe(path: string, params: any = null, method = "POST") {
  if (!SK) throw new Fail("Online payments are not set up yet.", 503);
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method: params ? method : "GET",
    headers: { Authorization: `Bearer ${SK}`, "Content-Type": "application/x-www-form-urlencoded" }, body: params ? form(params) : undefined });
  const j = await r.json();
  if (!r.ok) { console.error("[builder-billing] stripe", path, JSON.stringify(j).slice(0, 400)); throw new Fail(j?.error?.message || "Stripe error", 502); }
  return j;
}

const settings = () => one("builder_billing_settings?id=eq.1&select=*");
const account = (uid: string) => one(`builder_accounts?user_id=eq.${uid}&select=*`);
async function upsertAccount(uid: string, patch: Record<string, unknown>) {
  await db("builder_accounts?on_conflict=user_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: uid, ...patch, updated_at: new Date().toISOString() }) });
}
async function signedIn(req: Request) {
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SR, Authorization: req.headers.get("Authorization") || "" } });
  const u = r.ok ? await r.json() : null;
  if (!u?.id) throw new Fail("Please sign in again.", 401);
  return u;
}
async function deluxePrice(uid: string, acc: any) {
  if (acc?.deluxe_price === true) return true;
  if (acc?.deluxe_price === false) return false;
  return (await rpc("builder_is_deluxe", { p_user: uid })) === true;
}

// Apply a Stripe subscription to the account it belongs to
const ACTIVE = new Set(["active", "trialing", "past_due"]);   // past_due: Stripe is still retrying the card
const ENDED = new Set(["canceled", "unpaid", "incomplete_expired"]);
async function applySub(sub: any, uidHint = "") {
  const uid = sub?.metadata?.builder_user || uidHint;
  if (!isId(uid)) { console.error("[builder-billing] subscription without builder_user", sub?.id); return null; }
  const acc = await account(uid);
  if (acc?.stripe_subscription && acc.stripe_subscription !== sub.id && !ENDED.has(sub.status)) {
    // a newer subscription replaces an older one only if the older one has ended
    if (acc.sub_status && ACTIVE.has(acc.sub_status)) console.warn("[builder-billing] second active subscription for", uid);
  }
  if (acc?.stripe_subscription && acc.stripe_subscription !== sub.id && ENDED.has(sub.status)) return acc; // an old one ending: ignore
  const amount = (sub.items?.data || []).reduce((n: number, it: any) => n + (it.price?.unit_amount || 0) * (it.quantity || 1), 0);
  const end = sub.current_period_end || sub.items?.data?.[0]?.current_period_end;
  const patch: Record<string, unknown> = {
    stripe_customer: typeof sub.customer === "string" ? sub.customer : sub.customer?.id,
    stripe_subscription: sub.id, sub_status: sub.status, sub_amount_cents: amount || null,
    cancel_at_period_end: !!sub.cancel_at_period_end, paid_until: end ? new Date(end * 1000).toISOString() : null,
  };
  if (!acc?.plan_lock) {
    if (ACTIVE.has(sub.status)) { patch.plan = "platinum"; patch.plan_source = "stripe"; }
    else if (ENDED.has(sub.status) && (acc?.plan_source === "stripe" || !acc?.plan_source)) { patch.plan = "standard"; patch.plan_source = "stripe"; }
  }
  await upsertAccount(uid, patch);
  return { ...acc, ...patch };
}

async function syncUser(uid: string) {
  const acc = await account(uid);
  if (!acc?.stripe_subscription) return acc;
  const sub = await stripe(`subscriptions/${acc.stripe_subscription}`);
  return await applySub(sub, uid);
}

// ---------- Stripe signature check (whsec_…; HMAC-SHA256 over "t.payload") ----------
async function verify(payload: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => { const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1)]; }));
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = Number(parts.t || 0);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 600) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}

async function webhook(req: Request) {
  const st = await settings();
  const raw = await req.text();
  if (!st?.webhook_secret || !(await verify(raw, req.headers.get("stripe-signature") || "", st.webhook_secret))) return json({ error: "bad signature" }, 400);
  const ev = JSON.parse(raw);
  const seen = await one(`builder_billing_events?id=eq.${encodeURIComponent(ev.id)}&select=id`);
  if (seen) return json({ ok: true, repeat: true });
  const o = ev.data?.object || {};
  let uid: string | null = null;
  try {
    if (ev.type === "checkout.session.completed" && o.mode === "subscription" && o.subscription) {
      const sub = await stripe(`subscriptions/${o.subscription}`);
      uid = (await applySub(sub, o.client_reference_id || o.metadata?.builder_user))?.user_id || o.client_reference_id || null;
    } else if (ev.type.startsWith("customer.subscription.")) {
      if (o.metadata?.builder_user) uid = (await applySub(o))?.user_id || o.metadata.builder_user;
    } else if ((ev.type === "invoice.paid" || ev.type === "invoice.payment_failed") && (o.subscription || o.parent?.subscription_details?.subscription)) {
      const sid = o.subscription || o.parent.subscription_details.subscription;
      const sub = await stripe(`subscriptions/${sid}`);
      if (sub.metadata?.builder_user) uid = (await applySub(sub))?.user_id || sub.metadata.builder_user;
    }
  } finally {
    await db("builder_billing_events", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({ id: ev.id, type: ev.type, user_id: isId(uid) ? uid : null, info: { object: o.id, status: o.status || null } }) }).catch(() => {});
  }
  return json({ ok: true });
}

function publicState(acc: any, ready: boolean, deluxe: boolean) {
  const base = deluxe ? PRICE.deluxe : PRICE.full;
  return {
    ready, plan: acc?.plan === "platinum" ? "platinum" : "free",
    source: acc?.plan_source || null, status: acc?.sub_status || null, paid_until: acc?.paid_until || null,
    cancel_at_period_end: !!acc?.cancel_at_period_end, can_manage: !!acc?.stripe_customer,
    price_cents: base, gst_cents: Math.round(base * GST), deluxe,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  if (new URL(req.url).searchParams.get("hook") === "1") {
    try { return await webhook(req); } catch (e) { console.error("[builder-billing] hook", e); return json({ error: "failed" }, 500); }
  }
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Body was not valid JSON" }, 400); }
  const action = String(b?.action || "");
  try {
    // ---------------- Marc's CRM ----------------
    const secret = req.headers.get("x-studio-secret");
    if (secret !== null) {
      const expected = Deno.env.get("STUDIO_SECRET");
      if (!expected || secret !== expected) return json({ error: "Wrong studio secret" }, 401);
      if (action === "admin_info") {
        const st = await settings();
        return json({ ok: true, ready: !!st?.ready, live: st?.live ?? null, has_key: !!SK, set_up_at: st?.updated_at || null,
          price: { full: PRICE.full, deluxe: PRICE.deluxe, gst: GST } });
      }
      if (action === "admin_setup") {
        if (!SK) throw new Fail("The Stripe key is missing in Supabase secrets (STRIPE_SECRET_KEY).", 503);
        const st = (await settings()) || {};
        const out: Record<string, unknown> = {};
        let webhookId = st.webhook_id, webhookSecret = st.webhook_secret;
        if (webhookId) {
          try { const w = await stripe(`webhook_endpoints/${webhookId}`); if (w.status !== "enabled") await stripe(`webhook_endpoints/${webhookId}`, { disabled: false }); }
          catch { webhookId = null; webhookSecret = null; }
        }
        if (!webhookId) {
          const w = await stripe("webhook_endpoints", { url: HOOK_URL, enabled_events: EVENTS, description: "Webescapade Site Builder: Platinum subscriptions" });
          webhookId = w.id; webhookSecret = w.secret; out.webhook = "created";
        } else out.webhook = "already there";
        let portal = st.portal_config;
        if (!portal) {
          const p = await stripe("billing_portal/configurations", {
            business_profile: { headline: "Webescapade Site Builder: manage your Platinum plan" },
            default_return_url: BUILDER_URL,
            features: { payment_method_update: { enabled: true }, invoice_history: { enabled: true },
              customer_update: { enabled: true, allowed_updates: ["email", "address", "tax_id"] },
              subscription_cancel: { enabled: true, mode: "at_period_end", cancellation_reason: { enabled: true, options: ["too_expensive", "missing_features", "switched_service", "unused", "other"] } } },
          });
          portal = p.id; out.portal = "created";
        } else out.portal = "already there";
        const live = SK.startsWith("sk_live") || SK.startsWith("rk_live");
        await db("builder_billing_settings?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ id: 1, webhook_id: webhookId, webhook_secret: webhookSecret, portal_config: portal, live, ready: true, updated_at: new Date().toISOString() }) });
        return json({ ok: true, live, ...out });
      }
      if (action === "admin_pause") {
        await db("builder_billing_settings?id=eq.1", { method: "PATCH", body: JSON.stringify({ ready: !!b.ready, updated_at: new Date().toISOString() }) });
        return json({ ok: true, ready: !!b.ready });
      }
      if (action === "admin_set") {
        if (!isId(b.user_id)) throw new Fail("Unknown user");
        const p: Record<string, unknown> = {};
        if (b.plan !== undefined) { if (!["platinum", "standard"].includes(b.plan)) throw new Fail("Plan must be platinum or standard"); p.plan = b.plan; p.plan_source = "manual"; }
        const lim = (v: unknown, max: number) => v === null || v === "" ? null : Math.max(0, Math.min(max, Math.round(Number(v))));
        if (b.max_sites !== undefined) p.max_sites = lim(b.max_sites, 100);
        if (b.max_photos !== undefined) p.max_photos = lim(b.max_photos, 5000);
        if (b.plan_lock !== undefined) p.plan_lock = !!b.plan_lock;
        if (b.deluxe_price !== undefined) p.deluxe_price = b.deluxe_price === null ? null : !!b.deluxe_price;
        if (b.paid_until !== undefined) p.paid_until = b.paid_until ? new Date(b.paid_until).toISOString() : null;
        await upsertAccount(b.user_id, p);
        return json({ ok: true, account: await account(b.user_id) });
      }
      if (action === "admin_sync") {
        if (!isId(b.user_id)) throw new Fail("Unknown user");
        return json({ ok: true, account: await syncUser(b.user_id) });
      }
      return json({ error: "Unknown action" }, 400);
    }

    // ---------------- the builder (signed-in user) ----------------
    const u = await signedIn(req);
    const st = await settings();
    const ready = !!(st?.ready && SK);
    let acc = await account(u.id);
    const deluxe = await deluxePrice(u.id, acc);

    if (action === "status") {
      if (acc?.stripe_subscription && acc.sub_status && ACTIVE.has(acc.sub_status) && acc.paid_until && Date.parse(acc.paid_until) < Date.now() - 3600e3) {
        acc = await syncUser(u.id).catch(() => acc); // the renewal hasn't reached us yet: ask Stripe
      }
      return json({ ok: true, ...publicState(acc, ready, deluxe) });
    }

    if (action === "checkout") {
      if (!ready) throw new Fail("Online upgrade isn't switched on yet. Please email sales@webescapade.com and we'll upgrade you.", 409);
      if (acc?.plan === "platinum" && acc?.sub_status && ACTIVE.has(acc.sub_status)) throw new Fail("You're already on Platinum.", 409);
      let customer = acc?.stripe_customer;
      if (customer) { try { const c = await stripe(`customers/${customer}`); if (c.deleted) customer = null; } catch { customer = null; } }
      if (!customer) {
        const c = await stripe("customers", { email: u.email, name: u.user_metadata?.name || undefined, metadata: { builder_user: u.id } });
        customer = c.id; await upsertAccount(u.id, { stripe_customer: customer });
      }
      const base = deluxe ? PRICE.deluxe : PRICE.full;
      const s = await stripe("checkout/sessions", {
        mode: "subscription", customer, client_reference_id: u.id,
        line_items: [
          { quantity: 1, price_data: { currency: "aud", unit_amount: base, recurring: { interval: "month" },
            product_data: { name: deluxe ? "Site Builder Platinum (Deluxe client price)" : "Site Builder Platinum", description: "Bookings, AI assistant, Business hub, your own web address, up to 3 websites, no Webescapade badge" } } },
          { quantity: 1, price_data: { currency: "aud", unit_amount: Math.round(base * GST), recurring: { interval: "month" }, product_data: { name: "GST (10%)" } } },
        ],
        subscription_data: { metadata: { builder_user: u.id, tier: deluxe ? "deluxe" : "full" } },
        metadata: { builder_user: u.id },
        allow_promotion_codes: true, billing_address_collection: "auto",
        success_url: `${BUILDER_URL}?billing=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${BUILDER_URL}?billing=cancel`,
      });
      return json({ ok: true, url: s.url });
    }

    if (action === "confirm") {
      const sid = String(b.session_id || "");
      if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) throw new Fail("Unknown checkout");
      const s = await stripe(`checkout/sessions/${sid}`);
      if (s.client_reference_id !== u.id) throw new Fail("This checkout belongs to another account.", 403);
      if (s.status !== "complete" || !s.subscription) return json({ ok: true, ...publicState(acc, ready, deluxe), pending: true });
      const sub = await stripe(`subscriptions/${s.subscription}`);
      acc = await applySub(sub, u.id);
      return json({ ok: true, ...publicState(acc, ready, deluxe) });
    }

    if (action === "portal") {
      if (!acc?.stripe_customer) throw new Fail("There's no card or subscription on this account yet.", 409);
      const p = await stripe("billing_portal/sessions", { customer: acc.stripe_customer, return_url: BUILDER_URL, configuration: st?.portal_config || undefined });
      return json({ ok: true, url: p.url });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.code);
    console.error("[builder-billing]", e);
    return json({ error: "Sorry, something went wrong." }, 500);
  }
});
