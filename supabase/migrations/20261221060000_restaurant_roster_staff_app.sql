-- Restaurant roster: staff app (private link), published weeks, staff requests,
-- and a second Fair Work award (MA000009 Hospitality Industry (General) Award).
-- Additive only.

alter table public.rd_roster_staff
  add column if not exists portal_hash text unique check (portal_hash ~ '^[a-f0-9]{64}$'),
  add column if not exists fair_work_award text check (fair_work_award in ('MA000009','MA000119')),
  add column if not exists below_award_ok boolean not null default false;

comment on column public.rd_roster_staff.fair_work_award is
  'Award whose Schedule B rates were imported from Fair Work for this person (null = entered by the manager).';
comment on column public.rd_roster_staff.below_award_ok is
  'Manager confirmed a lower rate is lawful (junior, apprentice, trainee or enterprise agreement).';

create table if not exists public.rd_roster_publications (
  owner_id uuid not null references public.rd_roster_workspaces(owner_id),
  week date not null check (extract(isodow from week)=1),
  published_at timestamptz not null default now(),
  primary key (owner_id,week)
);

create table if not exists public.rd_roster_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.rd_roster_workspaces(owner_id),
  staff_id uuid not null,
  kind text not null check (kind in ('time_off','swap','pickup','availability')),
  shift_id uuid references public.rd_roster_shifts(id) on delete set null,
  start_date date,
  end_date date,
  days integer[] check (days is null or (days <@ array[0,1,2,3,4,5,6] and cardinality(days) <= 7)),
  note text not null default '' check (char_length(note) <= 240),
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  reply text not null default '' check (char_length(reply) <= 240),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  foreign key (owner_id,staff_id) references public.rd_roster_staff(owner_id,id),
  check (kind<>'time_off' or (start_date is not null and end_date is not null and end_date>=start_date)),
  check (kind<>'availability' or days is not null)
);
create index if not exists rd_roster_requests_owner on public.rd_roster_requests(owner_id,status,created_at desc);
create index if not exists rd_roster_requests_staff on public.rd_roster_requests(staff_id,created_at desc);

alter table public.rd_roster_publications enable row level security;
alter table public.rd_roster_requests enable row level security;
revoke all on public.rd_roster_publications, public.rd_roster_requests from public, anon, authenticated;
grant select,insert,delete on public.rd_roster_publications to authenticated;
grant select on public.rd_roster_requests to authenticated;
grant all on public.rd_roster_publications, public.rd_roster_requests to service_role;

create policy rd_roster_own_publications on public.rd_roster_publications to authenticated
  using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy rd_roster_own_requests on public.rd_roster_requests for select to authenticated
  using ((select auth.uid())=owner_id);

-- Week (Monday, venue time) of a timestamp.
create or replace function public.rd_roster_week_of(at timestamptz, zone text)
returns date language sql stable set search_path = '' as $$
  select (date_trunc('week', at at time zone zone))::date
$$;
revoke all on function public.rd_roster_week_of(timestamptz,text) from public,anon;
grant execute on function public.rd_roster_week_of(timestamptz,text) to authenticated, service_role;

-- What a staff member sees through their private link.
create or replace function public.rd_roster_staff_view(portal_token text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  me public.rd_roster_staff%rowtype;
  venue public.rd_roster_workspaces%rowtype;
  window_from timestamptz := now() - interval '12 hours';
  window_to timestamptz := now() + interval '35 days';
begin
  if portal_token is null or portal_token !~ '^[a-f0-9]{48}$' then return jsonb_build_object('code','invalid'); end if;
  select s.* into me from public.rd_roster_staff s
  where s.portal_hash=encode(extensions.digest(portal_token,'sha256'),'hex') and s.active;
  if not found then return jsonb_build_object('code','invalid'); end if;
  select w.* into venue from public.rd_roster_workspaces w where w.owner_id=me.owner_id;
  return jsonb_build_object(
    'code','ok',
    'staff',jsonb_build_object('name',me.display_name,'job',me.job,'area',me.area,'available_days',to_jsonb(me.available_days)),
    'venue',jsonb_build_object('name',venue.venue_name,'time_zone',venue.time_zone,'public_holidays',to_jsonb(venue.public_holidays)),
    'published',coalesce((select jsonb_agg(p.week order by p.week) from public.rd_roster_publications p
      where p.owner_id=me.owner_id and p.week>=current_date-7 and p.week<=current_date+42),'[]'::jsonb),
    'shifts',coalesce((select jsonb_agg(jsonb_build_object('id',sh.id,'start_at',sh.start_at,'end_at',sh.end_at,
        'department',sh.department,'job',sh.job,'service',sh.service,'break_minutes',sh.break_minutes) order by sh.start_at)
      from public.rd_roster_shifts sh
      join public.rd_roster_publications p on p.owner_id=sh.owner_id and p.week=public.rd_roster_week_of(sh.start_at,venue.time_zone)
      where sh.owner_id=me.owner_id and sh.staff_id=me.id and sh.end_at>window_from and sh.start_at<window_to),'[]'::jsonb),
    'open',coalesce((select jsonb_agg(jsonb_build_object('id',sh.id,'start_at',sh.start_at,'end_at',sh.end_at,
        'department',sh.department,'job',sh.job,'service',sh.service,'break_minutes',sh.break_minutes) order by sh.start_at)
      from public.rd_roster_shifts sh
      join public.rd_roster_publications p on p.owner_id=sh.owner_id and p.week=public.rd_roster_week_of(sh.start_at,venue.time_zone)
      where sh.owner_id=me.owner_id and sh.staff_id is null and sh.start_at>now() and sh.start_at<window_to
        and (me.area='both' or sh.department=me.area)
        and not exists (select 1 from public.rd_roster_shifts mine where mine.owner_id=me.owner_id and mine.staff_id=me.id
          and tstzrange(mine.start_at,mine.end_at,'[)') && tstzrange(sh.start_at,sh.end_at,'[)'))),'[]'::jsonb),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'shift_id',r.shift_id,'start_date',r.start_date,
        'end_date',r.end_date,'days',r.days,'note',r.note,'status',r.status,'reply',r.reply,'created_at',r.created_at,
        'shift',(select jsonb_build_object('start_at',x.start_at,'end_at',x.end_at,'job',x.job,'service',x.service)
                 from public.rd_roster_shifts x where x.id=r.shift_id)) order by r.created_at desc)
      from (select * from public.rd_roster_requests q where q.staff_id=me.id and q.owner_id=me.owner_id
            and q.created_at>now()-interval '60 days' order by q.created_at desc limit 40) r),'[]'::jsonb)
  );
end;
$$;
revoke all on function public.rd_roster_staff_view(text) from public,anon,authenticated;
grant execute on function public.rd_roster_staff_view(text) to service_role;

-- A staff member asks for something.
create or replace function public.rd_roster_staff_request(portal_token text, request_kind text, target_shift uuid,
  from_date date, to_date date, wanted_days integer[], message text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  me public.rd_roster_staff%rowtype;
  venue public.rd_roster_workspaces%rowtype;
  target public.rd_roster_shifts%rowtype;
  today date;
  made public.rd_roster_requests%rowtype;
begin
  if portal_token is null or portal_token !~ '^[a-f0-9]{48}$' then return jsonb_build_object('code','invalid'); end if;
  select s.* into me from public.rd_roster_staff s
  where s.portal_hash=encode(extensions.digest(portal_token,'sha256'),'hex') and s.active for update;
  if not found then return jsonb_build_object('code','invalid'); end if;
  select w.* into venue from public.rd_roster_workspaces w where w.owner_id=me.owner_id;
  today := (now() at time zone venue.time_zone)::date;
  message := btrim(coalesce(message,''));
  if char_length(message)>240 then return jsonb_build_object('code','too_long'); end if;
  if (select count(*) from public.rd_roster_requests r where r.staff_id=me.id and r.status='pending')>=15 then
    return jsonb_build_object('code','too_many');
  end if;
  if request_kind in ('swap','pickup') then
    select sh.* into target from public.rd_roster_shifts sh where sh.id=target_shift and sh.owner_id=me.owner_id;
    if not found or target.start_at<=now() or not exists (select 1 from public.rd_roster_publications p
        where p.owner_id=me.owner_id and p.week=public.rd_roster_week_of(target.start_at,venue.time_zone)) then
      return jsonb_build_object('code','shift_unavailable');
    end if;
    if request_kind='swap' and target.staff_id is distinct from me.id then return jsonb_build_object('code','shift_unavailable'); end if;
    if request_kind='pickup' then
      if target.staff_id is not null or not (me.area='both' or target.department=me.area) then
        return jsonb_build_object('code','shift_unavailable');
      end if;
      if exists (select 1 from public.rd_roster_shifts mine where mine.owner_id=me.owner_id and mine.staff_id=me.id
          and tstzrange(mine.start_at,mine.end_at,'[)') && tstzrange(target.start_at,target.end_at,'[)')) then
        return jsonb_build_object('code','overlap');
      end if;
    end if;
    if exists (select 1 from public.rd_roster_requests r where r.staff_id=me.id and r.shift_id=target.id and r.status='pending') then
      return jsonb_build_object('code','already_asked');
    end if;
    insert into public.rd_roster_requests(owner_id,staff_id,kind,shift_id,note)
      values(me.owner_id,me.id,request_kind,target.id,message) returning * into made;
  elsif request_kind='time_off' then
    if from_date is null or to_date is null or from_date<today or to_date<from_date or to_date-from_date>60 or from_date>today+365 then
      return jsonb_build_object('code','bad_dates');
    end if;
    insert into public.rd_roster_requests(owner_id,staff_id,kind,start_date,end_date,note)
      values(me.owner_id,me.id,'time_off',from_date,to_date,message) returning * into made;
  elsif request_kind='availability' then
    if wanted_days is null or not (wanted_days <@ array[0,1,2,3,4,5,6]) or cardinality(wanted_days)>7 then
      return jsonb_build_object('code','bad_days');
    end if;
    update public.rd_roster_requests set status='cancelled',decided_at=now()
      where staff_id=me.id and kind='availability' and status='pending';
    insert into public.rd_roster_requests(owner_id,staff_id,kind,days,note)
      values(me.owner_id,me.id,'availability',(select coalesce(array_agg(distinct d order by d),'{}') from unnest(wanted_days) d),message)
      returning * into made;
  else
    return jsonb_build_object('code','invalid');
  end if;
  return jsonb_build_object('code','ok','id',made.id);
end;
$$;
revoke all on function public.rd_roster_staff_request(text,text,uuid,date,date,integer[],text) from public,anon,authenticated;
grant execute on function public.rd_roster_staff_request(text,text,uuid,date,date,integer[],text) to service_role;

-- A staff member withdraws a pending request.
create or replace function public.rd_roster_staff_cancel(portal_token text, request_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  me public.rd_roster_staff%rowtype;
begin
  if portal_token is null or portal_token !~ '^[a-f0-9]{48}$' or request_id is null then return jsonb_build_object('code','invalid'); end if;
  select s.* into me from public.rd_roster_staff s
  where s.portal_hash=encode(extensions.digest(portal_token,'sha256'),'hex') and s.active;
  if not found then return jsonb_build_object('code','invalid'); end if;
  update public.rd_roster_requests set status='cancelled',decided_at=now()
    where id=request_id and staff_id=me.id and status='pending';
  if not found then return jsonb_build_object('code','not_pending'); end if;
  return jsonb_build_object('code','ok');
end;
$$;
revoke all on function public.rd_roster_staff_cancel(text,uuid) from public,anon,authenticated;
grant execute on function public.rd_roster_staff_cancel(text,uuid) to service_role;

-- The manager approves or declines a request. Approving applies the change.
create or replace function public.rd_roster_decide(request_id uuid, approve boolean, answer text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  req public.rd_roster_requests%rowtype;
  changed integer;
begin
  select r.* into req from public.rd_roster_requests r
  where r.id=request_id and r.owner_id=(select auth.uid()) for update;
  if not found then return jsonb_build_object('code','not_found'); end if;
  if req.status<>'pending' then return jsonb_build_object('code','not_pending'); end if;
  answer := left(btrim(coalesce(answer,'')),240);
  if approve then
    if req.kind='swap' then
      if exists (select 1 from public.rd_roster_time_entries e where e.shift_id=req.shift_id) then
        return jsonb_build_object('code','clocked');
      end if;
      update public.rd_roster_shifts set staff_id=null,cost_estimate=null,cost_note='Open shift'
        where id=req.shift_id and owner_id=req.owner_id and staff_id=req.staff_id and start_at>now();
      get diagnostics changed = row_count;
      if changed=0 then return jsonb_build_object('code','changed'); end if;
    elsif req.kind='pickup' then
      begin
        update public.rd_roster_shifts set staff_id=req.staff_id
          where id=req.shift_id and owner_id=req.owner_id and staff_id is null and start_at>now();
        get diagnostics changed = row_count;
      exception when exclusion_violation then
        return jsonb_build_object('code','overlap');
      end;
      if changed=0 then return jsonb_build_object('code','changed'); end if;
      update public.rd_roster_requests set status='declined',decided_at=now(),reply='Shift given to another team member.'
        where shift_id=req.shift_id and kind='pickup' and status='pending' and id<>req.id;
    elsif req.kind='availability' then
      update public.rd_roster_staff set available_days=req.days where id=req.staff_id and owner_id=req.owner_id;
    end if;
  end if;
  update public.rd_roster_requests set status=case when approve then 'approved' else 'declined' end,
    decided_at=now(),reply=answer where id=req.id;
  return jsonb_build_object('code','ok','kind',req.kind,'shift_id',req.shift_id);
end;
$$;
revoke all on function public.rd_roster_decide(uuid,boolean,text) from public,anon;
grant execute on function public.rd_roster_decide(uuid,boolean,text) to authenticated, service_role;

notify pgrst, 'reload schema';
