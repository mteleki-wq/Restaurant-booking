-- =====================================================================
-- RESTAURANT DELUXE: SCAN TO PAY THE BILL (additive only)
-- Staff show a QR code for a table's bill (or one guest's share); the
-- guest scans it and pays on their own phone through the venue's own
-- Stripe account. The amount is always worked out here, never by a page,
-- and the bill is only marked paid when Stripe's signed webhook confirms.
-- =====================================================================

create table if not exists public.rd_bill_checkouts (
  id                uuid primary key default gen_random_uuid(),
  venue_id          uuid not null references public.rd_venues(id) on delete cascade,
  session_id        uuid not null references public.rd_table_sessions(id) on delete cascade,
  token             text not null unique,
  amount_cents      integer,                 -- fixed for a share; worked out at pay time for the full bill
  split_items       uuid[],
  is_split          boolean not null default false,
  tip_cents         integer not null default 0,
  stripe_session_id text unique,
  payment_intent_id text,
  status            text not null default 'created'
                    check (status in ('created','pending','succeeded','expired','cancelled')),
  payment_id        uuid,
  warning           text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  expires_at        timestamptz not null,
  completed_at      timestamptz
);
create index if not exists rd_bill_checkouts_session_idx on public.rd_bill_checkouts(session_id);
alter table public.rd_bill_checkouts enable row level security;
-- no policies: only the functions below touch this table

-- ---------------------------------------------------------------------
-- staff: is phone payment available at this venue? (its own Stripe connected)
create or replace function public.rd_billpay_ready(p_venue_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not rd_is_staff(p_venue_id) then raise exception 'not_staff' using errcode='P0001'; end if;
  return jsonb_build_object('ready', exists (select 1 from rd_venue_stripe
     where venue_id = p_venue_id and coalesce(secret_key,'') <> '' and coalesce(webhook_secret,'') <> ''));
end $$;

-- ---------------------------------------------------------------------
-- staff: make (or reuse) a pay QR for a table's bill, or for one share
create or replace function public.rd_billpay_create(p_session_id uuid default null, p_amount_cents integer default null,
                                                     p_items uuid[] default null, p_table_id uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s rd_table_sessions%rowtype; c rd_bill_checkouts%rowtype; v_due int; v_amt int; v_items uuid[];
        v_tok text; v_label text; v_split boolean := false;
begin
  if p_session_id is not null then
    select * into s from rd_table_sessions where id = p_session_id for update;
  elsif p_table_id is not null then
    select * into s from rd_table_sessions where table_id = p_table_id and status = 'open'
     order by opened_at desc limit 1 for update;
  end if;
  if not found or s.id is null then raise exception 'no_open_bill' using errcode='P0001'; end if;
  if not rd_is_staff(s.venue_id) then raise exception 'not_staff' using errcode='P0001'; end if;
  if s.status <> 'open' then raise exception 'session_not_open' using errcode='P0001'; end if;
  if not exists (select 1 from rd_venue_stripe where venue_id = s.venue_id
                  and coalesce(secret_key,'') <> '' and coalesce(webhook_secret,'') <> '') then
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
    -- the full bill: hand back the QR already showing for this table
    select * into c from rd_bill_checkouts where session_id = s.id and not is_split and split_items is null
       and status in ('created','pending') and expires_at > now() + interval '5 minutes'
     order by created_at desc limit 1;
    if found then
      return jsonb_build_object('ok', true, 'token', c.token, 'id', c.id, 'amount_cents', v_due,
        'is_split', false, 'table_label', v_label, 'session_id', s.id, 'reused', true);
    end if;
  end if;
  if v_amt < 50 then raise exception 'amount_too_small' using errcode='P0001'; end if;   -- Stripe minimum A$0.50

  v_tok := replace(gen_random_uuid()::text,'-','') || substr(replace(gen_random_uuid()::text,'-',''),1,8);
  insert into rd_bill_checkouts (venue_id, session_id, token, amount_cents, split_items, is_split, created_by, expires_at)
  values (s.venue_id, s.id, v_tok, case when v_split or v_items is not null then v_amt end, v_items,
          v_split or v_items is not null, auth.uid(), now() + interval '45 minutes')
  returning * into c;
  return jsonb_build_object('ok', true, 'token', c.token, 'id', c.id, 'amount_cents', v_amt,
    'is_split', c.is_split, 'table_label', v_label, 'session_id', s.id, 'reused', false);
end $$;

-- ---------------------------------------------------------------------
-- staff: follow the pay QRs of a table (latest first)
create or replace function public.rd_billpay_staff_status(p_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'status', b.status, 'amount_cents', b.amount_cents,
           'tip_cents', b.tip_cents, 'warning', b.warning, 'session_id', b.session_id,
           'outstanding_cents', greatest(rd_session_outstanding(b.session_id),0),
           'session_status', (select status from rd_table_sessions where id = b.session_id))), '[]'::jsonb)
    into v from rd_bill_checkouts b where b.id = any(p_ids) and rd_is_staff(b.venue_id);
  return v;
end $$;

-- staff: stop a QR that has not been paid
create or replace function public.rd_billpay_cancel(p_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare c rd_bill_checkouts%rowtype;
begin
  select * into c from rd_bill_checkouts where id = p_id for update;
  if not found then raise exception 'unknown' using errcode='P0001'; end if;
  if not rd_is_staff(c.venue_id) then raise exception 'not_staff' using errcode='P0001'; end if;
  -- a guest already on Stripe's page may still pay; the webhook records it whatever happens here
  update rd_bill_checkouts set status = 'cancelled' where id = c.id and status = 'created';
  return jsonb_build_object('ok', true, 'status', (select status from rd_bill_checkouts where id = c.id));
end $$;

-- ---------------------------------------------------------------------
-- guest (no login): what this QR is for. No personal details, ever.
create or replace function public.rd_billpay_view(p_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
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
    'brand', jsonb_build_object('bg', v.brand_bg, 'ink', v.brand_ink, 'accent', v.brand_accent,
                                'accent2', v.brand_accent_2, 'logo', v.logo_url));
end $$;

-- ---------------------------------------------------------------------
-- server only (bill-checkout function): lock the amount before Stripe
create or replace function public.rd_billpay_begin(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare c rd_bill_checkouts%rowtype; s rd_table_sessions%rowtype; v_due int; v_amt int; v_slug text; v_label text; v_tips boolean;
begin
  select * into c from rd_bill_checkouts where token = p_token for update;
  if not found then raise exception 'unknown' using errcode='P0001'; end if;
  if c.status = 'succeeded' then raise exception 'already_paid' using errcode='P0001'; end if;
  if c.status = 'cancelled' then raise exception 'cancelled' using errcode='P0001'; end if;
  if c.expires_at < now() then raise exception 'expired' using errcode='P0001'; end if;
  select * into s from rd_table_sessions where id = c.session_id for update;
  if s.status <> 'open' then raise exception 'settled' using errcode='P0001'; end if;
  if exists (select 1 from rd_terminal_charges where session_id = s.id and status in ('starting','pending')) then
    raise exception 'terminal_in_progress' using errcode='P0001'; end if;
  v_due := rd_session_outstanding(s.id);
  if c.split_items is not null and exists (select 1 from rd_payments p where p.session_id = s.id and p.split_items && c.split_items) then
    raise exception 'already_paid' using errcode='P0001'; end if;
  v_amt := case when c.is_split then least(c.amount_cents, v_due) else v_due end;
  if v_amt < 50 then raise exception 'nothing_due' using errcode='P0001'; end if;
  select slug, coalesce(tips_enabled,false) into v_slug, v_tips from rd_venues where id = c.venue_id;
  select label into v_label from rd_tables where id = s.table_id;
  update rd_bill_checkouts set amount_cents = v_amt where id = c.id;
  return jsonb_build_object('ok', true, 'id', c.id, 'slug', v_slug, 'amount_cents', v_amt, 'table_label', v_label,
    'is_split', c.is_split, 'tips_enabled', v_tips, 'status', c.status,
    'stripe_session_id', c.stripe_session_id, 'started_at', c.started_at, 'expires_at', c.expires_at);
end $$;

create or replace function public.rd_billpay_attach(p_id uuid, p_stripe_session_id text, p_tip_cents integer)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  update rd_bill_checkouts set stripe_session_id = p_stripe_session_id, tip_cents = greatest(coalesce(p_tip_cents,0),0),
         status = 'pending', started_at = now()
   where id = p_id and status in ('created','pending');
  return jsonb_build_object('ok', found);
end $$;

-- server only (stripe-webhook): Stripe says the money is there
create or replace function public.rd_billpay_complete(p_stripe_session_id text, p_payment_intent text,
                                                       p_amount_total integer, p_tip_cents integer)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare c rd_bill_checkouts%rowtype; s rd_table_sessions%rowtype; v_pay uuid; v_left int; v_warn text; v_tip int;
begin
  select * into c from rd_bill_checkouts where stripe_session_id = p_stripe_session_id for update;
  if not found then raise exception 'unknown_bill_checkout' using errcode='P0001'; end if;
  if c.status = 'succeeded' then return jsonb_build_object('ok', true, 'duplicate', true, 'payment_id', c.payment_id); end if;
  v_tip := greatest(coalesce(p_tip_cents,0),0);
  if v_tip <> c.tip_cents or p_amount_total is distinct from (c.amount_cents + v_tip) then
    raise exception 'amount_mismatch' using errcode='P0001'; end if;

  select * into s from rd_table_sessions where id = c.session_id for update;
  -- the money was taken, so it is always recorded (a manager refunds if it was paid twice)
  if s.status <> 'open' then v_warn := 'already_paid_another_way'; end if;

  insert into rd_payments (venue_id, session_id, amount_cents, method, reference, service_date, split_items)
  values (c.venue_id, c.session_id, c.amount_cents, 'online',
          left('Stripe · scan to pay · ' || coalesce(p_payment_intent,''), 200), s.service_date, c.split_items)
  returning id into v_pay;
  if v_tip > 0 then   -- kept apart so it never lands in the GST figures
    insert into rd_payments (venue_id, session_id, amount_cents, method, reference, service_date)
    values (c.venue_id, c.session_id, v_tip, 'tip', left('Stripe · scan to pay · ' || coalesce(p_payment_intent,''), 200), s.service_date);
  end if;

  v_left := rd_session_outstanding(c.session_id);
  if v_left < 0 then v_warn := coalesce(v_warn, 'overpaid'); end if;
  if s.status = 'open' then
    if v_left <= 0 then
      update rd_table_sessions set status = 'paid', closed_at = now() where id = s.id;
    else
      v_warn := case when c.is_split then 'part_paid' else 'still_owing' end;
    end if;
  end if;
  update rd_bill_checkouts set status = 'succeeded', payment_id = v_pay, payment_intent_id = p_payment_intent,
         warning = v_warn, completed_at = now() where id = c.id;
  return jsonb_build_object('ok', true, 'duplicate', false, 'payment_id', v_pay, 'outstanding_cents', v_left, 'warning', v_warn);
end $$;

create or replace function public.rd_billpay_expire(p_stripe_session_id text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  -- back to "created" while the QR is still valid, so the guest can try again
  update rd_bill_checkouts set status = case when expires_at > now() then 'created' else 'expired' end,
         stripe_session_id = null
   where stripe_session_id = p_stripe_session_id and status = 'pending';
  return jsonb_build_object('ok', found);
end $$;

-- ---------------------------------------------------------------------
revoke all on function public.rd_billpay_ready(uuid) from public, anon;
revoke all on function public.rd_billpay_create(uuid, integer, uuid[], uuid) from public, anon;
revoke all on function public.rd_billpay_staff_status(uuid[]) from public, anon;
revoke all on function public.rd_billpay_cancel(uuid) from public, anon;
revoke all on function public.rd_billpay_view(text) from public;
revoke all on function public.rd_billpay_begin(text) from public, anon, authenticated;
revoke all on function public.rd_billpay_attach(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.rd_billpay_complete(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.rd_billpay_expire(text) from public, anon, authenticated;
grant execute on function public.rd_billpay_ready(uuid) to authenticated;
grant execute on function public.rd_billpay_create(uuid, integer, uuid[], uuid) to authenticated;
grant execute on function public.rd_billpay_staff_status(uuid[]) to authenticated;
grant execute on function public.rd_billpay_cancel(uuid) to authenticated;
grant execute on function public.rd_billpay_view(text) to anon, authenticated;
grant execute on function public.rd_billpay_begin(text) to service_role;
grant execute on function public.rd_billpay_attach(uuid, text, integer) to service_role;
grant execute on function public.rd_billpay_complete(text, text, integer, integer) to service_role;
grant execute on function public.rd_billpay_expire(text) to service_role;
