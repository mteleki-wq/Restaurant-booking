// =====================================================================
//  RESTAURANT DELUXE — STRIPE WEBHOOK
//  Supabase Edge Function.  Name it exactly:  stripe-webhook
// =====================================================================
//
//  This is the only thing that may tell the kitchen an order is paid.
//
//  ONE ENDPOINT, MANY RESTAURANTS, EACH WITH THEIR OWN STRIPE ACCOUNT.
//  Every restaurant's Stripe account has its own webhook endpoint, all
//  pointing at this same function but with a different address:
//
//      https://<your-ref>.supabase.co/functions/v1/stripe-webhook?v=<slug>
//
//  The ?v= tells this function which restaurant the request claims to be
//  for, and therefore which secret to check the signature against. That
//  lookup happens BEFORE the signature is verified, which is the only
//  order it can happen in - the payload itself cannot be trusted yet at
//  that point, so the venue can never be read from inside it.
//
//  THE SIGNATURE CHECK IS THE WHOLE POINT
//  Without it, anyone who learns this address could post a fake "paid"
//  message and get free food. Every request is verified against that
//  restaurant's own Stripe signing secret before a single row is
//  touched. An unverified request is refused and nothing happens.
//
//  SET THIS FUNCTION TO ALLOW UNAUTHENTICATED REQUESTS.
//  Stripe cannot send a Supabase token. That is safe precisely because
//  the signature is checked instead - but do not skip that step.
//
//  SECRETS TO SET:
//    (none Stripe-specific - each restaurant's own key and webhook
//    secret are stored per venue and connected from the platform
//    console, not set here)
//  SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided for you.
//
//  IN EACH RESTAURANT'S OWN STRIPE ACCOUNT: Developers -> Webhooks ->
//  add endpoint
//    URL     https://<your-ref>.supabase.co/functions/v1/stripe-webhook?v=<their-slug>
//    Events  checkout.session.completed
//            checkout.session.expired
//            charge.refunded
//  Copy the signing secret it gives you and save it against that venue
//  from the platform console, alongside their secret key.
//
//  Dec 2026: also records SCAN TO PAY THE BILL payments (bill-checkout,
//  metadata.kind = "bill"). Phone orders are handled exactly as before.
// =====================================================================

import Stripe from 'https://esm.sh/stripe@14.21.0?target=deno';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // Which restaurant this is for, read from the URL - never from the
  // payload. See the header note above for why that order matters.
  const venueSlug = new URL(req.url).searchParams.get('v');
  if (!venueSlug) {
    console.error('[stripe-webhook] request had no ?v= venue slug on the URL');
    return new Response('missing venue', { status: 400 });
  }

  const rpc = async (fn: string, args: unknown) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${fn} ${r.status}: ${text}`);
    return text ? JSON.parse(text) : null;
  };

  // This restaurant's own keys. Looked up before the signature is even
  // checked, because the signature check itself needs to know which
  // secret to verify against - there is no way to know that from the
  // payload alone.
  let STRIPE_KEY: string;
  let WEBHOOK_SECRET: string;
  try {
    const keyRes = await rpc('rd_venue_stripe_secret', { p_venue_slug: venueSlug });
    if (!keyRes?.ok) {
      console.error('[stripe-webhook] no Stripe connection on file for', venueSlug, '-', keyRes?.error);
      return new Response('unknown venue', { status: 400 });
    }
    STRIPE_KEY = keyRes.secret_key;
    WEBHOOK_SECRET = keyRes.webhook_secret;
  } catch (e: any) {
    console.error('[stripe-webhook] key lookup threw:', e?.message ?? e);
    return new Response('lookup failed', { status: 500 });
  }

  const stripe = new Stripe(STRIPE_KEY, {
    apiVersion: '2024-06-20',
    httpClient: Stripe.createFetchHttpClient(),
  });

  // ---- verify it really came from THIS restaurant's Stripe account ----
  const signature = req.headers.get('stripe-signature');
  if (!signature) return new Response('unsigned', { status: 400 });

  const raw = await req.text();          // must be the raw body, not parsed
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      raw, signature, WEBHOOK_SECRET, undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch (e: any) {
    // Wrong signature: refuse, and do not say why. Most likely cause if
    // this fires unexpectedly: the webhook_secret on file for this venue
    // does not match the one shown in THEIR Stripe webhook screen.
    console.warn('[stripe-webhook] signature check failed for', venueSlug);
    return new Response('bad signature', { status: 400 });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const s = event.data.object as Stripe.Checkout.Session;

      // Only released when Stripe says the money is actually there.
      if (s.payment_status !== 'paid') {
        return new Response('not paid yet', { status: 200 });
      }

      const tip = parseInt(String(s.metadata?.tip_cents ?? '0'), 10) || 0;
      const ref = typeof s.payment_intent === 'string'
        ? s.payment_intent
        : (s.payment_intent as any)?.id ?? null;

      // SCAN TO PAY THE BILL (bill-checkout): staff showed a QR code for a
      // table's bill or one guest's share. Recorded against the table's bill
      // and the table closes when nothing is left to pay. Phone ORDERS
      // (no kind) carry on exactly as before.
      const res = s.metadata?.kind === 'bill'
        ? await rpc('rd_billpay_complete', {
            p_stripe_session_id: s.id,
            p_payment_intent: ref,
            p_amount_total: s.amount_total ?? 0,
            p_tip_cents: tip,
          })
        : await rpc('rd_confirm_payment', {
            p_session_id: s.id,
            p_amount_cents: s.amount_total ?? 0,
            p_tip_cents: tip,
            p_payment_ref: ref,
          });

      // Stripe already collected the email during Checkout - it is on the
      // session, nothing new to ask for. Attaching it to the PaymentIntent
      // is what makes Stripe send its receipt; a PaymentIntent created
      // without receipt_email never gets one, which is the entire bug.
      //
      // Only on the FIRST successful confirmation, never on a retry: once
      // rd_confirm_payment reports `duplicate`, the PaymentIntent has
      // already had this update applied, so skip it rather than call
      // Stripe again for no reason. This never runs before payment is
      // verified - it sits after rd_confirm_payment, which only returns
      // normally once the signature above has already been checked and
      // the order already marked paid.
      //
      // Uses THIS restaurant's own Stripe client - the PaymentIntent
      // lives in their account, not any account we hold.
      const email = s.customer_details?.email;
      if (!res?.duplicate && email && ref) {
        try {
          await stripe.paymentIntents.update(ref, { receipt_email: email });
        } catch (e) {
          // A missed receipt is not worth failing the webhook over - the
          // order is already paid and in the kitchen. Log and move on.
          console.error('[stripe-webhook] receipt_email update failed:', e);
        }
      }

      // Stripe retries until it gets a 2xx. rd_confirm_payment is safe to
      // call twice, so a retry is harmless and still answers 200.
      return new Response(JSON.stringify(res ?? { ok: true }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }

    if (event.type === 'checkout.session.expired') {
      // The guest walked away. Housekeeping clears the held order; nothing
      // urgent to do here, but record it so the reason is visible.
      const s = event.data.object as Stripe.Checkout.Session;
      if (s.metadata?.kind === 'bill') {
        // the guest left Stripe's page: the QR works again while it is still valid
        await rpc('rd_billpay_expire', { p_stripe_session_id: s.id });
        return new Response('ok', { status: 200 });
      }
      await fetch(`${SUPABASE_URL}/rest/v1/rd_payment_intents?session_id=eq.${s.id}`, {
        method: 'PATCH',
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ status: 'expired' }),
      });
      return new Response('ok', { status: 200 });
    }

    if (event.type === 'charge.refunded') {
      const c = event.data.object as Stripe.Charge;
      const pi = typeof c.payment_intent === 'string' ? c.payment_intent : null;
      if (pi) {
        await fetch(`${SUPABASE_URL}/rest/v1/rd_payment_intents?payment_ref=eq.${pi}`, {
          method: 'PATCH',
          headers: {
            apikey: SERVICE_KEY,
            Authorization: `Bearer ${SERVICE_KEY}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({ status: 'refunded' }),
        });
      }
      return new Response('ok', { status: 200 });
    }

    return new Response('ignored', { status: 200 });
  } catch (e: any) {
    // A 500 makes Stripe retry, which is what we want if the database was
    // briefly unreachable - the order is not lost, it arrives late.
    return new Response(`handler error: ${e?.message ?? e}`, { status: 500 });
  }
});
