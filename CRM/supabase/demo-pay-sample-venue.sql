-- =====================================================================
--  RESTAURANT DELUXE — SAMPLE RESTAURANT WITH SAMPLE PAYMENTS (Dec 2026)
--  Additive. A venue flagged is_demo takes "payments" through a sample
--  checkout page: no Stripe, no money. Every demo function refuses any
--  venue that is not flagged, so real venues are untouched.
-- =====================================================================

alter table public.rd_venues add column if not exists is_demo boolean not null default false;

-- ---------- guest page needs to know it is a sample restaurant ----------
create or replace function public.rd_table_check(p_venue_slug text, p_table_token text)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare v rd_venues%rowtype; t rd_tables%rowtype;
begin
  select * into v from rd_venues where slug = p_venue_slug;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown_venue'); end if;
  select * into t from rd_tables where venue_id = v.id and token = p_table_token and active = true;
  if not found then return jsonb_build_object('ok', false, 'error', 'invalid_table'); end if;
  return jsonb_build_object(
    'ok', true,
    'venue', jsonb_build_object(
       'slug', v.slug, 'name', v.name,
       'currency_symbol', v.currency_symbol,
       'ordering_enabled', (v.ordering_enabled and v.accepting_orders),
       'service_note', v.service_note,
       'closed_message', v.closed_message,
       'payment_mode', v.payment_mode,
       'tips_enabled', v.tips_enabled,
       'is_demo', coalesce(v.is_demo, false),
       'brand', jsonb_build_object(
          'bg', v.brand_bg, 'ink', v.brand_ink,
          'accent', v.brand_accent, 'accent2', v.brand_accent_2,
          'font_head', v.brand_font_head, 'font_body', v.brand_font_body,
          'logo_url', v.logo_url)),
    'table', jsonb_build_object('id', t.id, 'label', t.label, 'is_counter', coalesce(t.is_counter,false)));
end;
$function$;

-- ---------- staff QR codes work at a sample restaurant without Stripe ----------
create or replace function public.rd_billpay_ready(p_venue_id uuid)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
begin
  if not rd_is_staff(p_venue_id) then raise exception 'not_staff' using errcode='P0001'; end if;
  return jsonb_build_object('ready',
     exists (select 1 from rd_venue_stripe where venue_id = p_venue_id
              and coalesce(secret_key,'') <> '' and coalesce(webhook_secret,'') <> '')
     or exists (select 1 from rd_venues where id = p_venue_id and is_demo),
     'demo', exists (select 1 from rd_venues where id = p_venue_id and is_demo));
end $function$;

create or replace function public.rd_billpay_create(p_session_id uuid DEFAULT NULL::uuid, p_amount_cents integer DEFAULT NULL::integer, p_items uuid[] DEFAULT NULL::uuid[], p_table_id uuid DEFAULT NULL::uuid)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare s rd_table_sessions%rowtype; c rd_bill_checkouts%rowtype; v_due int; v_amt int; v_items uuid[];
        v_tok text; v_label text; v_split boolean := false;
begin
  if p_session_id is not null then
    select * into s from rd_table_sessions where id = p_session_id for update;
  elsif p_table_id is not null then
    select * into s from rd_table_sessions where table_id = p_table_id and status = 'open'
     order by opened_at desc limit 1 for update;
  end if;
  if s.id is null then raise exception 'no_open_bill' using errcode='P0001'; end if;
  if not rd_is_staff(s.venue_id) then raise exception 'not_staff' using errcode='P0001'; end if;
  if s.status <> 'open' then raise exception 'session_not_open' using errcode='P0001'; end if;
  if not exists (select 1 from rd_venue_stripe where venue_id = s.venue_id
                  and coalesce(secret_key,'') <> '' and coalesce(webhook_secret,'') <> '')
     and not exists (select 1 from rd_venues where id = s.venue_id and is_demo) then
    raise exception 'payment_not_connected' using errcode='P0001'; end if;
  if exists (select 1 from rd_terminal_charges where session_id = s.id and status in ('starting','pending')) then
    raise exception 'terminal_in_progress' using errcode='P0001'; end if;
  v_due := rd_session_outstanding(s.id);
  if v_due <= 0 then raise exception 'nothing_due' using errcode='P0001'; end if;
  select label into v_label from rd_tables where id = s.table_id;
  if (p_items is not null and array_length(p_items,1) > 0) or p_amount_cents is not null then
    select x.amount, x.items into v_amt, v_items from rd_share_amount(s.id, p_amount_cents, p_items) x;
    if v_items is not null and exists (select 1 from rd_bill_checkouts b where b.session_id = s.id
         and b.status in ('created','pending') and b.expires_at > now() and b.split_items && v_items) then
      raise exception 'item_already_paid' using errcode='P0001'; end if;
    v_split := v_amt < v_due;
  else
    v_amt := v_due;
    select * into c from rd_bill_checkouts where session_id = s.id and not is_split and split_items is null
       and status in ('created','pending') and expires_at > now() + interval '5 minutes'
     order by created_at desc limit 1;
    if found then
      return jsonb_build_object('ok', true, 'token', c.token, 'id', c.id, 'amount_cents', v_due,
        'is_split', false, 'table_label', v_label, 'session_id', s.id, 'reused', true);
    end if;
  end if;
  if v_amt < 50 then raise exception 'amount_too_small' using errcode='P0001'; end if;
  v_tok := replace(gen_random_uuid()::text,'-','') || substr(replace(gen_random_uuid()::text,'-',''),1,8);
  insert into rd_bill_checkouts (venue_id, session_id, token, amount_cents, split_items, is_split, created_by, expires_at)
  values (s.venue_id, s.id, v_tok, case when v_split or v_items is not null then v_amt end, v_items,
          v_split or v_items is not null, auth.uid(), now() + interval '45 minutes')
  returning * into c;
  return jsonb_build_object('ok', true, 'token', c.token, 'id', c.id, 'amount_cents', v_amt,
    'is_split', c.is_split, 'table_label', v_label, 'session_id', s.id, 'reused', false);
end $function$;

-- ---------- the guest's scan-to-pay page needs to know too ----------
create or replace function public.rd_billpay_view(p_token text)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare c rd_bill_checkouts%rowtype; v rd_venues%rowtype; s rd_table_sessions%rowtype; v_label text;
        v_lines jsonb; v_due int; v_amt int; v_state text;
begin
  if p_token is null or length(p_token) < 30 then return jsonb_build_object('ok', false, 'error', 'unknown'); end if;
  select * into c from rd_bill_checkouts where token = p_token;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown'); end if;
  select * into v from rd_venues where id = c.venue_id;
  select * into s from rd_table_sessions where id = c.session_id;
  select label into v_label from rd_tables where id = s.table_id;
  v_due := greatest(rd_session_outstanding(c.session_id), 0);
  v_amt := case when c.is_split then least(c.amount_cents, v_due) else v_due end;
  select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'qty', i.qty, 'cents', i.line_cents)
           order by o.order_number, i.sort), '[]'::jsonb)
    into v_lines
    from rd_order_items i join rd_orders o on o.id = i.order_id
   where o.session_id = c.session_id and o.status not in ('cancelled','awaiting_payment') and o.paid_at is null
     and i.status <> 'cancelled' and i.line_cents > 0
     and (case when c.split_items is not null then i.id = any(c.split_items)
               else not exists (select 1 from rd_payments p where p.session_id = c.session_id and p.split_items @> array[i.id])
          end);
  v_state := case when c.status = 'succeeded' then 'paid'
                  when c.status = 'cancelled' then 'cancelled'
                  when s.status <> 'open' or v_amt <= 0 then 'settled'
                  when c.expires_at < now() and c.status = 'created' then 'expired'
                  else 'due' end;
  return jsonb_build_object('ok', true, 'state', v_state, 'venue', v.name, 'table', v_label,
    'amount_cents', case when c.status = 'succeeded' then c.amount_cents else v_amt end,
    'tip_cents', c.tip_cents, 'is_split', c.is_split, 'lines', v_lines,
    'has_more', c.split_items is null and exists (select 1 from rd_payments p where p.session_id = c.session_id and p.method <> 'tip'),
    'tips_enabled', coalesce(v.tips_enabled,false), 'symbol', coalesce(v.currency_symbol,'$'),
    'is_demo', coalesce(v.is_demo,false),
    'brand', jsonb_build_object('bg', v.brand_bg, 'ink', v.brand_ink, 'accent', v.brand_accent,
                                'accent2', v.brand_accent_2, 'logo', v.logo_url));
end $function$;

-- ---------- sample checkout: order paid on the phone ----------
create or replace function public.rd_demo_start_order(p_venue_slug text, p_table_token text, p_items jsonb,
  p_idempotency_key text default null, p_note text default null, p_tip_cents integer default 0)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v rd_venues%rowtype; r jsonb; v_tip int; v_order uuid; v_total int;
begin
  select * into v from rd_venues where slug = p_venue_slug;
  if not found or not coalesce(v.is_demo,false) then raise exception 'not_demo' using errcode='P0001'; end if;
  v_tip := case when coalesce(v.tips_enabled,false) then greatest(0, least(coalesce(p_tip_cents,0), 100000)) else 0 end;
  r := rd_start_paid_order(p_venue_slug, p_table_token, p_items, p_idempotency_key, p_note);
  v_order := (r->>'order_id')::uuid;
  select total_cents into v_total from rd_orders where id = v_order;
  perform rd_attach_checkout(v_order, 'demo_' || v_order::text, coalesce(v_total,0) + v_tip, 'aud');
  return r || jsonb_build_object('ok', true, 'demo', true, 'total_cents', v_total, 'tip_cents', v_tip);
end $function$;

create or replace function public.rd_demo_order_view(p_order_id uuid)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare o rd_orders%rowtype; v rd_venues%rowtype; pi rd_payment_intents%rowtype; v_label text; v_lines jsonb;
begin
  select * into o from rd_orders where id = p_order_id;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into v from rd_venues where id = o.venue_id;
  if not coalesce(v.is_demo,false) then return jsonb_build_object('ok', false); end if;
  select * into pi from rd_payment_intents where session_id = 'demo_' || o.id::text;
  select label into v_label from rd_tables where id = o.table_id;
  select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'qty', i.qty, 'cents', i.line_cents) order by i.sort), '[]'::jsonb)
    into v_lines from rd_order_items i where i.order_id = o.id;
  return jsonb_build_object('ok', true, 'venue', v.name, 'table', v_label, 'order_number', o.order_number,
    'lines', v_lines, 'total_cents', o.total_cents,
    'tip_cents', greatest(coalesce(pi.amount_cents, o.total_cents) - o.total_cents, 0),
    'paid', o.paid_at is not null, 'symbol', coalesce(v.currency_symbol,'$'));
end $function$;

create or replace function public.rd_demo_pay_order(p_order_id uuid)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare o rd_orders%rowtype; pi rd_payment_intents%rowtype;
begin
  select * into o from rd_orders where id = p_order_id;
  if not found then raise exception 'unknown_order' using errcode='P0001'; end if;
  if not exists (select 1 from rd_venues where id = o.venue_id and is_demo) then
    raise exception 'not_demo' using errcode='P0001'; end if;
  select * into pi from rd_payment_intents where session_id = 'demo_' || o.id::text;
  if not found then raise exception 'unknown_session' using errcode='P0001'; end if;
  return rd_confirm_payment(pi.session_id, pi.amount_cents, greatest(pi.amount_cents - o.total_cents, 0),
                            'Sample checkout (demo, no money taken)');
end $function$;

-- ---------- sample checkout: bill paid by scanning the staff QR ----------
create or replace function public.rd_demo_pay_bill(p_token text, p_tip_cents integer default 0)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare c rd_bill_checkouts%rowtype; b jsonb; v_amt int; v_tip int; v_sid text;
begin
  select * into c from rd_bill_checkouts where token = p_token;
  if not found then raise exception 'unknown' using errcode='P0001'; end if;
  if not exists (select 1 from rd_venues where id = c.venue_id and is_demo) then
    raise exception 'not_demo' using errcode='P0001'; end if;
  b := rd_billpay_begin(p_token);
  v_amt := (b->>'amount_cents')::int;
  v_tip := case when coalesce((b->>'tips_enabled')::boolean,false)
                then least(greatest(coalesce(p_tip_cents,0),0), round(v_amt * 0.3)::int, 100000) else 0 end;
  v_sid := 'demo_' || c.id::text || '_' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  perform rd_billpay_attach(c.id, v_sid, v_tip);
  return rd_billpay_complete(v_sid, 'sample checkout (demo, no money taken)', v_amt + v_tip, v_tip)
         || jsonb_build_object('amount_cents', v_amt, 'tip_cents', v_tip);
end $function$;

revoke all on function public.rd_demo_start_order(text,text,jsonb,text,text,integer) from public;
revoke all on function public.rd_demo_order_view(uuid) from public;
revoke all on function public.rd_demo_pay_order(uuid) from public;
revoke all on function public.rd_demo_pay_bill(text,integer) from public;
grant execute on function public.rd_demo_start_order(text,text,jsonb,text,text,integer) to anon, authenticated;
grant execute on function public.rd_demo_order_view(uuid) to anon, authenticated;
grant execute on function public.rd_demo_pay_order(uuid) to anon, authenticated;
grant execute on function public.rd_demo_pay_bill(text,integer) to anon, authenticated;

-- ---------- Paid another way (cash / own card machine) — Dec 2026 ----------
-- rd_session_due(p_session_id)  staff only: what is still owed (waiter tablet "Paid another way")
-- rd_demo_settle(slug, table_token, 'cash'|'card')  sample restaurant only
-- (applied as migration rd_paid_another_way)
-- rd_staff_open_bills(p_venue_id)  staff only: tables with a bill still to pay (waiter tablet "Bill") — migration rd_staff_open_bills
-- rd_demo_recent_orders(slug)  sample restaurant only: last 6 hours of orders for the sample "Kitchen & orders" tab — migration rd_demo_recent_orders
-- rd_demo_clear(slug) + rd_venues.demo_cleared_at  sample restaurant only: "Clear the demo & start fresh" (sets bills aside, marks tickets served, nothing deleted) — migration rd_demo_clear

-- ---------------------------------------------------------------------------
-- Snap a venue (Dec 2026) — migrations crm_venue_snaps + rd_demo_create_from_menu
--   crm_venue_snaps: venues Marc photographs (CRM/venue-snap.html); service role only.
--     Leads with a published email also go to crm_prospects as New; others stay as a call list.
--   rd_demo_create_from_menu(name, menu jsonb): makes "<name> (demo)" (is_demo, sample payments only)
--     with the menu read from photos, settings/stations/owner copied from steak-house-sample,
--     tables Counter + 1–8. Dishes without a price are skipped. Service role only.
--   Edge function: CRM/supabase/venue-snap/index.ts (actions lookup, save, recent, make_demo).
-- ---------------------------------------------------------------------------
--   crm_venue_snaps.site_slug (migration crm_venue_snaps_site_slug): website preview made from the snap.
--   Edge function CRM/supabase/venue-preview/index.ts (make_site): menu demo + copy of steak-house-showcase
--     filled in for the venue (their photos, AI wording, live menu -> demo, Table 4 QR), noindex, preview banner,
--     owned by the showcase owner, published at webescapade.com/sites/?s=<name>-preview.
--   30 Dec 2026 (migration rd_demo_create_from_menu_where_clause): "delete from _m" -> "delete from _m where true".
--     Requests through the website run with the safe-update rule, which refuses a DELETE without WHERE.
--   crm_tool_users (migration crm_tool_users): extra accounts allowed to use venue-snap / venue-preview.

-- 2026-12-30: preview_events (opens of, and "I'd like this website" taps on, Snap a venue previews).
-- Written only by the preview-public edge function (service role); RLS on, no policies.
-- create table public.preview_events (id uuid pk, created_at, site_slug, kind 'view'|'interest', source, name, phone, email, message);

-- 2026-12-31: preview_claims + builder_claim_preview(p_token) ("Make it yours").
-- Marc makes a one-time link in Snap a venue (venue-preview action claim_link, 30 days). The owner opens
-- webescapade.com/builder/?claim=<token>, signs up or in, and the preview is copied into their account
-- (banner, noindex, settings.preview and the preview footer line removed; not published until they press Publish).

-- 2027-01-01: previews and the CRM. builder_signup_to_crm skips when the session flag wb.claim_prospect is set
-- (builder_claim_preview sets it while copying, then notes the take-over on the venue's original lead instead).
-- preview-public: "I'd like this website" makes a new lead when the venue isn't one (email given) or a call-list
-- snap (phone only); the first open is noted on the lead. venue-preview: "website preview made" note on the lead.
