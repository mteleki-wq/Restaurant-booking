// =====================================================================
//  RESTAURANT DELUXE: BILL CHECKOUT (scan to pay the bill)
//  Supabase Edge Function: bill-checkout   (verify_jwt off: guests have no login)
// =====================================================================
//  Staff show a QR code for a table's bill. The guest's phone opens
//  pay-bill.html, which calls this with only the QR's token (and a tip).
//  The database works out what is owed; nothing from the page can change
//  the amount. The money goes to the restaurant's OWN Stripe account, and
//  the bill is only marked paid by stripe-webhook, after Stripe's signed
//  confirmation (metadata.kind = "bill").
// =====================================================================
import Stripe from 'https://esm.sh/stripe@14.21.0?target=deno';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// pages the guest may be sent back to (never an address from the request itself)
const BACK_OK = [/^https:\/\/(www\.)?webescapade\.com\//, /^https:\/\/restaurant-deluxe\.pages\.dev\//, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//];
const DEFAULT_BACK = 'https://webescapade.com/Resto-order-test/pay-bill.html';

const MESSAGES: Record<string, string> = {
  already_paid: 'This bill has already been paid. Thank you!',
  settled: 'This bill has already been settled. Thank you!',
  cancelled: 'This QR code was cancelled. Please ask the staff for a new one.',
  expired: 'This QR code has expired. Please ask the staff for a new one.',
  nothing_due: 'There is nothing left to pay on this bill.',
  terminal_in_progress: 'A card payment is already running for this table at the counter.',
  unknown: 'This QR code is not valid. Please ask the staff for a new one.',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  const token = String(body?.token ?? '');
  if (!/^[a-f0-9]{30,64}$/.test(token)) return json({ ok: false, error: 'unknown', message: MESSAGES.unknown }, 400);
  let tip = Math.max(0, parseInt(body?.tip_cents ?? 0, 10) || 0);
  const backIn = String(body?.back ?? '');
  const back = BACK_OK.some((r) => r.test(backIn)) ? backIn.split('?')[0].split('#')[0] : DEFAULT_BACK;

  const rpc = async (fn: string, args: unknown) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const text = await r.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
    if (!r.ok) throw { status: r.status, data };
    return data;
  };

  // 1. the database locks in what is owed
  let bill: any;
  try {
    bill = await rpc('rd_billpay_begin', { p_token: token });
  } catch (e: any) {
    const code = String(e?.data?.message || '').split(':')[0].trim();
    return json({ ok: false, error: code || 'failed', message: MESSAGES[code] || 'Could not start the payment. Please ask the staff.' }, 400);
  }
  if (!bill?.ok) return json({ ok: false, error: 'failed' }, 400);
  const amount = Number(bill.amount_cents || 0);
  if (!bill.tips_enabled) tip = 0;
  tip = Math.min(tip, Math.round(amount * 0.3), 100000);   // a tip of at most 30%

  // 2. this restaurant's own Stripe key; no fallback to any other account
  let STRIPE_KEY: string;
  try {
    const k = await rpc('rd_venue_stripe_secret', { p_venue_slug: bill.slug });
    if (!k?.ok) return json({ ok: false, error: 'payment_not_connected', message: 'This restaurant has not connected card payments yet.' }, 400);
    STRIPE_KEY = k.secret_key;
  } catch {
    return json({ ok: false, error: 'payment_not_connected' }, 400);
  }
  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-06-20', httpClient: Stripe.createFetchHttpClient() });

  // a checkout already open for this QR (guest pressed Pay twice): send them back to it
  // if nothing changed, otherwise close it so it can never be paid
  if (bill.status === 'pending' && bill.stripe_session_id) {
    try {
      const old = await stripe.checkout.sessions.retrieve(bill.stripe_session_id);
      if (old.status === 'open') {
        const same = old.amount_total === amount + tip && String(old.metadata?.tip_cents ?? '0') === String(tip);
        if (same && old.url) return json({ ok: true, url: old.url, reused: true });
        await stripe.checkout.sessions.expire(old.id);
      } else if (old.status === 'complete') {
        return json({ ok: false, error: 'already_paid', message: 'This payment is already going through. One moment…' }, 409);
      }
    } catch (e: any) {
      console.warn('[bill-checkout] could not check the earlier session:', e?.message ?? e);
      return json({ ok: false, error: 'busy', message: 'A payment is already being started. Please wait a moment and try again.' }, 409);
    }
  }

  const label = bill.is_split ? 'Your share' : 'Your bill';
  const line_items: any[] = [{
    quantity: 1,
    price_data: { currency: 'aud', unit_amount: amount, product_data: { name: `${label} · Table ${bill.table_label}` } },
  }];
  if (tip > 0) line_items.push({ quantity: 1, price_data: { currency: 'aud', unit_amount: tip, product_data: { name: 'Tip for the team' } } });

  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items,
      success_url: `${back}?p=${token}&done=1`,
      cancel_url: `${back}?p=${token}`,
      metadata: { kind: 'bill', bill_checkout_id: String(bill.id), venue_slug: String(bill.slug), tip_cents: String(tip) },
      payment_intent_data: { description: `${bill.slug} · table ${bill.table_label} · ${bill.is_split ? 'share of the bill' : 'bill'} (scan to pay)` },
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
    });
  } catch (e: any) {
    return json({ ok: false, error: 'stripe_failed', message: 'Card payments are not available right now. Please pay at the counter.' }, 502);
  }

  // 3. remember the Stripe page against this QR (the webhook finds it by this id)
  try {
    await rpc('rd_billpay_attach', { p_id: bill.id, p_stripe_session_id: session.id, p_tip_cents: tip });
  } catch (e) {
    try { await stripe.checkout.sessions.expire(session.id); } catch { /* ignore */ }
    return json({ ok: false, error: 'failed', message: 'Could not start the payment. Please try again.' }, 500);
  }
  return json({ ok: true, url: session.url, amount_cents: amount, tip_cents: tip });
});
