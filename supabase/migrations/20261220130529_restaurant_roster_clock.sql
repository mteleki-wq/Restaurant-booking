create table public.rd_roster_workspaces (
  owner_id uuid primary key default auth.uid(),
  venue_name text not null check (char_length(btrim(venue_name)) between 1 and 90),
  time_zone text not null default 'Australia/Sydney'
    check (time_zone in ('Australia/Sydney','Australia/Melbourne','Australia/Brisbane','Australia/Adelaide','Australia/Perth','Australia/Hobart','Australia/Darwin')),
  public_holidays date[] not null default '{}' check (cardinality(public_holidays) <= 120),
  kiosk_hash text unique check (kiosk_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now()
);

create table public.rd_roster_staff (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.rd_roster_workspaces(owner_id),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 90),
  job text not null check (char_length(btrim(job)) between 1 and 75),
  area text not null check (area in ('kitchen','floor','both')),
  employment text not null check (employment in ('full-time','part-time','casual')),
  award text not null default '' check (char_length(award) <= 100),
  classification text not null default '' check (char_length(classification) <= 100),
  available_days integer[] not null default '{1,2,3,4,5,6,0}'
    check (available_days <@ array[0,1,2,3,4,5,6] and cardinality(available_days) <= 7),
  weekly_hours numeric(5,2) not null default 38 check (weekly_hours between 1 and 100),
  active boolean not null default true,
  weekday numeric(8,2) check (weekday > 0),
  saturday numeric(8,2) check (saturday > 0),
  sunday numeric(8,2) check (sunday > 0),
  holiday numeric(8,2) check (holiday > 0),
  evening_add numeric(8,2) check (evening_add >= 0),
  early_add numeric(8,2) check (early_add >= 0),
  effective_from date,
  rate_source text not null default 'manual' check (rate_source in ('manual','ma000119')),
  badge_hash text check (badge_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  unique (owner_id,id),
  unique (owner_id,badge_hash)
);

create table public.rd_roster_shifts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.rd_roster_workspaces(owner_id),
  staff_id uuid,
  department text not null check (department in ('kitchen','floor')),
  service text not null check (char_length(btrim(service)) between 1 and 45),
  job text not null check (char_length(btrim(job)) between 1 and 75),
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at and end_at - start_at < interval '25 hours'),
  break_start timestamptz,
  break_minutes integer not null default 0 check (break_minutes between 0 and 180),
  cost_estimate numeric(12,2) check (cost_estimate >= 0),
  cost_note text not null default '' check (char_length(cost_note) <= 250),
  extra_estimate numeric(8,2) not null default 0 check (extra_estimate >= 0),
  created_at timestamptz not null default now(),
  check (
    (break_minutes=0 and break_start is null) or
    (break_minutes>0 and break_start>=start_at and break_start+make_interval(mins=>break_minutes)<=end_at and break_start is not null
     and end_at - start_at > make_interval(mins=>break_minutes))
  ),
  foreign key (owner_id,staff_id) references public.rd_roster_staff(owner_id,id),
  unique (owner_id,id,staff_id),
  exclude using gist (owner_id with =, staff_id with =, tstzrange(start_at,end_at,'[)') with &&)
    where (staff_id is not null)
);
create index rd_roster_shifts_period on public.rd_roster_shifts(owner_id,start_at);

create table public.rd_roster_time_entries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  shift_id uuid not null,
  staff_id uuid not null,
  clock_in timestamptz not null default now(),
  clock_out timestamptz check (clock_out > clock_in),
  source text not null default 'scan' check (source in ('scan','manual')),
  manual_reason text check (char_length(btrim(manual_reason)) between 4 and 240),
  in_request uuid unique,
  out_request uuid unique,
  created_at timestamptz not null default now(),
  foreign key (owner_id,shift_id,staff_id) references public.rd_roster_shifts(owner_id,id,staff_id),
  unique (owner_id,id),
  unique (shift_id),
  check ((source='scan' and manual_reason is null) or
    (source='manual' and manual_reason is not null and clock_out is not null and in_request is null and out_request is null))
);
create index rd_roster_time_entries_period on public.rd_roster_time_entries(owner_id,clock_in);
create unique index rd_roster_one_open_clock on public.rd_roster_time_entries(owner_id,staff_id) where clock_out is null;

create table public.rd_roster_time_corrections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  entry_id uuid not null,
  corrected_in timestamptz not null,
  corrected_out timestamptz not null check (corrected_out > corrected_in),
  unpaid_minutes integer not null check (unpaid_minutes between 0 and 180 and make_interval(mins=>unpaid_minutes)<corrected_out-corrected_in),
  reason text not null check (char_length(btrim(reason)) between 4 and 240),
  created_at timestamptz not null default now(),
  foreign key (owner_id,entry_id) references public.rd_roster_time_entries(owner_id,id)
);
create index rd_roster_time_corrections_entry on public.rd_roster_time_corrections(owner_id,entry_id,created_at desc);

alter table public.rd_roster_workspaces enable row level security;
alter table public.rd_roster_staff enable row level security;
alter table public.rd_roster_shifts enable row level security;
alter table public.rd_roster_time_entries enable row level security;
alter table public.rd_roster_time_corrections enable row level security;

revoke all on public.rd_roster_workspaces, public.rd_roster_staff, public.rd_roster_shifts,
  public.rd_roster_time_entries, public.rd_roster_time_corrections from public, anon, authenticated;
grant select,insert,update on public.rd_roster_workspaces,public.rd_roster_staff to authenticated;
grant select,insert,update,delete on public.rd_roster_shifts to authenticated;
grant select on public.rd_roster_time_entries,public.rd_roster_time_corrections to authenticated;
grant insert (owner_id,shift_id,staff_id,clock_in,clock_out,source,manual_reason) on public.rd_roster_time_entries to authenticated;
grant insert (owner_id,entry_id,corrected_in,corrected_out,unpaid_minutes,reason) on public.rd_roster_time_corrections to authenticated;
grant all on public.rd_roster_workspaces, public.rd_roster_staff, public.rd_roster_shifts,
  public.rd_roster_time_entries, public.rd_roster_time_corrections to service_role;

create policy rd_roster_own_workspace on public.rd_roster_workspaces to authenticated
  using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy rd_roster_own_staff on public.rd_roster_staff to authenticated
  using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy rd_roster_own_shifts on public.rd_roster_shifts to authenticated
  using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy rd_roster_own_entries on public.rd_roster_time_entries for select to authenticated
  using ((select auth.uid())=owner_id);
create policy rd_roster_manual_entries on public.rd_roster_time_entries for insert to authenticated
  with check ((select auth.uid())=owner_id and source='manual' and clock_out is not null);
create policy rd_roster_own_corrections on public.rd_roster_time_corrections for select to authenticated
  using ((select auth.uid())=owner_id);
create policy rd_roster_add_correction on public.rd_roster_time_corrections for insert to authenticated
  with check ((select auth.uid())=owner_id and exists (
    select 1 from public.rd_roster_time_entries e
    where e.id=entry_id and e.clock_out is not null
  ));

create function public.rd_roster_lock_punched_shift()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new is distinct from old and exists (select 1 from public.rd_roster_time_entries e where e.shift_id=old.id) then
    raise exception using errcode='23514', message='This shift has a time record. Use a timesheet correction.';
  end if;
  return new;
end;
$$;
revoke all on function public.rd_roster_lock_punched_shift() from public,anon,authenticated;
create trigger rd_roster_lock_punched_shift before update on public.rd_roster_shifts
  for each row execute function public.rd_roster_lock_punched_shift();

create function public.rd_roster_punch(kiosk_token text, badge_token text, direction text, request_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  employee public.rd_roster_staff%rowtype;
  scheduled public.rd_roster_shifts%rowtype;
  entry public.rd_roster_time_entries%rowtype;
  punched_at timestamptz := statement_timestamp();
begin
  if kiosk_token is null or kiosk_token !~ '^[a-f0-9]{64}$'
     or badge_token is null or badge_token !~ '^[a-f0-9]{48}$'
     or direction is null or direction not in ('in','out') or request_id is null then
    return jsonb_build_object('code','invalid');
  end if;

  select s.* into employee
  from public.rd_roster_workspaces w
  join public.rd_roster_staff s on s.owner_id=w.owner_id
  where w.kiosk_hash=encode(extensions.digest(kiosk_token,'sha256'),'hex')
    and s.badge_hash=encode(extensions.digest(badge_token,'sha256'),'hex')
    and s.active
  for share of w
  for update of s;
  if not found then return jsonb_build_object('code','invalid'); end if;

  select e.* into entry from public.rd_roster_time_entries e
  where e.owner_id=employee.owner_id and e.staff_id=employee.id
    and (case when direction='in' then e.in_request=request_id else e.out_request=request_id end);
  if found then
    return jsonb_build_object('code','recorded','staff',employee.display_name,'at',
      case when direction='in' then entry.clock_in else entry.clock_out end);
  end if;

  select e.* into entry from public.rd_roster_time_entries e
  where e.owner_id=employee.owner_id and e.staff_id=employee.id and e.clock_out is null
  for update;
  if direction='out' then
    if not found then return jsonb_build_object('code','not_clocked_in'); end if;
    update public.rd_roster_time_entries
      set clock_out=greatest(punched_at,entry.clock_in+interval '1 millisecond'),out_request=request_id
      where id=entry.id returning * into entry;
    return jsonb_build_object('code','recorded','staff',employee.display_name,'at',entry.clock_out);
  end if;

  if found then return jsonb_build_object('code','already_clocked_in'); end if;
  select sh.* into scheduled from public.rd_roster_shifts sh
  where sh.owner_id=employee.owner_id and sh.staff_id=employee.id
    and punched_at>=sh.start_at-interval '90 minutes' and punched_at<sh.end_at
    and not exists (select 1 from public.rd_roster_time_entries e where e.shift_id=sh.id)
  order by (punched_at>=sh.start_at) desc, abs(extract(epoch from (punched_at-sh.start_at))), sh.start_at
  limit 1 for update of sh;
  if not found then return jsonb_build_object('code','no_shift'); end if;

  insert into public.rd_roster_time_entries(owner_id,shift_id,staff_id,clock_in,in_request)
  values(employee.owner_id,scheduled.id,employee.id,punched_at,request_id)
  returning * into entry;
  return jsonb_build_object('code','recorded','staff',employee.display_name,'at',entry.clock_in);
end;
$$;
revoke all on function public.rd_roster_punch(text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.rd_roster_punch(text,text,text,uuid) to service_role;
notify pgrst, 'reload schema';
