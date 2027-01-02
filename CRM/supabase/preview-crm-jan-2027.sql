-- Snap a venue previews → CRM (1 Jan 2027)
-- 1. preview_events can also record "estimate" (the owner tried the function estimate on their preview)
-- 2. When an owner takes over their preview, their lead moves to Trial
-- 3. When that Site Builder account starts paying, the lead becomes Won

alter table public.preview_events drop constraint if exists preview_events_kind_check;
alter table public.preview_events add constraint preview_events_kind_check check (kind = any (array['view'::text, 'interest'::text, 'estimate'::text]));

-- the venue's lead for a preview website: from its snap, or from the email given on "I'd like this website"
create or replace function public.preview_lead_for(p_slug text) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select prospect_id from public.crm_venue_snaps where site_slug = p_slug and prospect_id is not null limit 1),
    (select p.id from public.crm_prospects p join public.preview_events e on lower(p.email) = lower(e.email)
      where e.site_slug = p_slug and e.kind = 'interest' and e.email is not null order by e.created_at desc limit 1));
$$;
revoke all on function public.preview_lead_for(text) from public, anon, authenticated;

create or replace function public.preview_claim_to_trial() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_pid uuid;
begin
  if old.claimed_at is null and new.claimed_at is not null then
    v_pid := public.preview_lead_for(new.site_slug);
    if v_pid is not null then
      update public.crm_prospects set crm_status = 'Trial', crm_updated_at = now()
       where id = v_pid and coalesce(crm_status, 'New') in ('New', 'Contacted', 'Replied', 'Demo booked');
    end if;
  end if;
  return new;
end $$;
drop trigger if exists preview_claim_to_trial on public.preview_claims;
create trigger preview_claim_to_trial after update of claimed_at on public.preview_claims
  for each row execute function public.preview_claim_to_trial();

create or replace function public.preview_paid_to_won() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; v_pid uuid; v_amt text;
begin
  if new.sub_status = 'active' and (tg_op = 'INSERT' or old.sub_status is distinct from 'active') then
    v_amt := case when new.sub_amount_cents > 0 then ' ($' || to_char(new.sub_amount_cents / 100.0, 'FM999990.00') || '/month)' else '' end;
    for r in select distinct site_slug from public.preview_claims where claimed_by = new.user_id and claimed_at is not null loop
      v_pid := public.preview_lead_for(r.site_slug);
      if v_pid is not null then
        update public.crm_prospects set
          crm_status = 'Won', crm_updated_at = now(),
          crm_notes = coalesce(crm_notes || E'\n', '') || '💰 ' || to_char(now() at time zone 'Australia/Sydney', 'DD Mon YYYY') ||
                      ': became a paying Site Builder customer' || v_amt || ' after taking over their website preview.'
         where id = v_pid and coalesce(crm_status, 'New') <> 'Won';
      end if;
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists preview_paid_to_won on public.builder_accounts;
create trigger preview_paid_to_won after insert or update of sub_status on public.builder_accounts
  for each row execute function public.preview_paid_to_won();
revoke all on function public.preview_claim_to_trial() from public, anon, authenticated;
revoke all on function public.preview_paid_to_won() from public, anon, authenticated;

-- 2 Jan 2027: preview_events can also record "video" (the owner opened the "how your preview works" video from /v/)
alter table public.preview_events drop constraint if exists preview_events_kind_check;
alter table public.preview_events add constraint preview_events_kind_check check (kind = any (array['view'::text, 'interest'::text, 'estimate'::text, 'video'::text]));
